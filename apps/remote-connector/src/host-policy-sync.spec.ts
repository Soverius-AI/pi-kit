import { describe, expect, it } from 'vitest';
import { HostPolicySync } from './host-policy-sync';
import { Connector } from './testing/connector';
import { FakeBackend } from './testing/fake-backend';

class Policy {
  static readonly host = '6f1c2a4e-8b7d-4c3a-9e5f-0a1b2c3d4e5f';
  static readonly relayPath = `/api/remote/cloud/hosts/${Policy.host}`;
  static readonly readRoute = `GET ${Policy.relayPath}/policy?version=2&skillInstalls=1&localSkills=1&directAccess=1&localModels=1&acp=1`;
  static readonly receiptRoute = `PUT ${Policy.relayPath}/policy-receipt`;
  static readonly applyRoute = 'PUT /api/internal/cloud/host-policy';
  static readonly relayKey = { authorization: `Bearer ${Connector.key}` };
  static readonly current = {
    policy: { roomsDisabled: true, attendantDisabled: false, directAccessLocked: true },
    revision: 7,
    requiredSkills: ['engineering'],
  };
  static readonly receipt = { revision: 7, localSkills: true };

  private readonly stop = new AbortController();
  readonly sync: HostPolicySync;

  private constructor(
    readonly connector: Connector,
    readonly relay: FakeBackend,
  ) {
    this.sync = new HostPolicySync(`http://127.0.0.1:${relay.port}`, Policy.host, Connector.key, connector.client);
  }

  static async start(): Promise<Policy> {
    return new Policy(await Connector.start({ managed: true }), await FakeBackend.start());
  }

  get backend(): FakeBackend {
    return this.connector.backend;
  }

  run(): Promise<void> {
    return this.sync.sync(this.stop.signal);
  }
}

describe('HostPolicySync', () => {
  it('hands the team policy to the backend with the connector key and confirms the applied revision', async () => {
    const policy = await Policy.start();
    policy.relay.reply(Policy.readRoute, FakeBackend.json(Policy.current));
    policy.relay.reply(Policy.receiptRoute, FakeBackend.text('', 204));
    policy.backend.reply(Policy.applyRoute, FakeBackend.json({ changed: true, receipt: Policy.receipt }));
    await policy.run();
    expect(policy.relay.sent(Policy.readRoute)).toEqual([
      { method: 'GET', path: expect.any(String), headers: Policy.relayKey, body: undefined },
    ]);
    expect(policy.backend.sent(Policy.applyRoute)).toEqual([
      {
        method: 'PUT',
        path: '/api/internal/cloud/host-policy',
        headers: { ...Connector.bearer, 'content-type': 'application/json', 'x-pi-kit-connector': Connector.key },
        body: Policy.current,
      },
    ]);
    expect(policy.relay.sent(Policy.receiptRoute)).toEqual([
      {
        method: 'PUT',
        path: `${Policy.relayPath}/policy-receipt`,
        headers: { ...Policy.relayKey, 'content-type': 'application/json' },
        body: Policy.receipt,
      },
    ]);
  });

  it('asks for the local-model and ACP switches and hands it to the backend', async () => {
    const policy = await Policy.start();
    const off = {
      ...Policy.current,
      policy: { roomsDisabled: false, attendantDisabled: false, localModelsDisabled: true, acpAllowed: true },
    };
    policy.relay.reply(Policy.readRoute, FakeBackend.json(off));
    policy.backend.reply(Policy.applyRoute, FakeBackend.json({ changed: true }));
    await policy.run();
    expect(policy.relay.log).toEqual([Policy.readRoute]);
    expect(policy.backend.sent(Policy.applyRoute)[0]?.body).toEqual(off);
  });

  it('hands the backend nothing when the relay answers with a policy that has no revision', async () => {
    const policy = await Policy.start();
    policy.relay.reply(Policy.readRoute, FakeBackend.json({ roomsDisabled: false, attendantDisabled: true }));
    await expect(policy.run()).rejects.toThrow();
    expect(policy.backend.sent(Policy.applyRoute)).toEqual([]);
    expect(policy.relay.sent(Policy.receiptRoute)).toEqual([]);
  });

  it('confirms an unchanged policy once per interval and again as soon as the backend reports a change', async () => {
    const policy = await Policy.start();
    policy.relay.reply(Policy.readRoute, FakeBackend.json(Policy.current));
    policy.relay.reply(Policy.receiptRoute, FakeBackend.text('', 204));
    policy.backend.reply(
      Policy.applyRoute,
      FakeBackend.json({ changed: true, receipt: Policy.receipt }),
      FakeBackend.json({ changed: false, receipt: Policy.receipt }),
      FakeBackend.json({ changed: true, receipt: Policy.receipt }),
    );
    await policy.run();
    await policy.run();
    expect(policy.relay.sent(Policy.receiptRoute)).toHaveLength(1);
    await policy.run();
    expect(policy.relay.sent(Policy.receiptRoute)).toHaveLength(2);
  });

  it('retries the confirmation on the next pass when the relay refused it', async () => {
    const policy = await Policy.start();
    policy.relay.reply(Policy.readRoute, FakeBackend.json(Policy.current));
    policy.relay.reply(Policy.receiptRoute, FakeBackend.text('', 409), FakeBackend.text('', 204));
    policy.backend.reply(Policy.applyRoute, FakeBackend.json({ changed: false, receipt: Policy.receipt }));
    await policy.run();
    await policy.run();
    await policy.run();
    expect(policy.relay.sent(Policy.receiptRoute)).toHaveLength(2);
  });

  it('holds the confirmation while the backend is still installing required skills', async () => {
    const policy = await Policy.start();
    policy.relay.reply(Policy.readRoute, FakeBackend.json(Policy.current));
    policy.backend.reply(Policy.applyRoute, FakeBackend.json({ changed: true }));
    await policy.run();
    expect(policy.relay.sent(Policy.receiptRoute)).toEqual([]);
  });

  it.each([
    ['Cloud is unreachable', FakeBackend.text('', 503), 'Cloud did not return the team policy (503).'],
    ['Cloud sends something else', FakeBackend.json({ policy: 'none' }), undefined],
  ])('leaves the backend alone when %s', async (_, reply, message) => {
    const policy = await Policy.start();
    policy.relay.reply(Policy.readRoute, reply);
    const run = policy.run();
    await (message ? expect(run).rejects.toThrow(message) : expect(run).rejects.toThrow());
    expect(policy.backend.sent(Policy.applyRoute)).toEqual([]);
  });

  it('reports a backend that refuses the policy and sends no confirmation', async () => {
    const policy = await Policy.start();
    policy.relay.reply(Policy.readRoute, FakeBackend.json(Policy.current));
    policy.backend.reply(Policy.applyRoute, FakeBackend.json({ message: 'Cloud returned an older host policy.' }, 409));
    await expect(policy.run()).rejects.toThrow('The host did not accept the team policy (409).');
    expect(policy.relay.sent(Policy.receiptRoute)).toEqual([]);
  });
});
