import { TestBed } from '@angular/core/testing';
import { CloudPlatform, WebCloudPlatform } from '@pi-kit/remote-platform';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import type { RemoteFleetHost } from '@pi-kit/remote-protocol';
import { ComputerEnrollment, ComputerEnrollmentStore, type PendingEnrollment } from './computer-enrollment';

describe('ComputerEnrollmentStore', () => {
  const team = '11111111-1111-4111-8111-111111111111';
  const ids = ['33333333-3333-4333-8333-333333333331', '33333333-3333-4333-8333-333333333332'];
  const calls: string[] = [];
  const bodies: unknown[] = [];
  let replies: unknown[] = [];
  const grant = (id: string, expiresAt = Date.now() + 1_800_000) => ({ id, code: 'c'.repeat(43), expiresAt });
  const store = () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useClass: WebCloudPlatform }] });
    return TestBed.inject(ComputerEnrollmentStore);
  };

  const begin = async (...next: unknown[]) => {
    replies = [grant(ids[0]), ...next];
    const enrollment = store();
    await enrollment.start(team, 'Build server', 'docker');
    return enrollment;
  };

  const trace = () => JSON.parse(sessionStorage.getItem(ComputerEnrollment.traceKey) ?? 'null') as unknown;

  beforeEach(() => {
    calls.length = 0;
    bodies.length = 0;
    sessionStorage.clear();
    vi.stubGlobal('fetch', (url: string, options: RequestInit) => {
      calls.push((options.method ?? 'GET') + ' ' + url.slice(url.indexOf('/teams')));
      bodies.push(JSON.parse(String(options.body)));
      const reply = replies.shift();
      if (typeof reply === 'string')
        return Promise.resolve(
          Response.json({ message: 'Refused.', code: reply }, { status: reply.endsWith('used') ? 409 : 404 }),
        );
      return Promise.resolve(
        typeof reply === 'number' ? Response.json({ message: 'Refused.' }, { status: reply }) : Response.json(reply),
      );
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('starts a new enrollment when the mode changes', async () => {
    const enrollment = await begin(grant(ids[1]));

    await enrollment.start(team, 'Build server', 'headless');
    expect(calls).toHaveLength(2);
    expect(bodies[1]).toEqual({ name: 'Build server', mode: 'headless' });
    expect(enrollment.pending()).toMatchObject({ host: ids[1], mode: 'headless', earlier: [] });
  });

  it('starts over for another team without following the ids of the first', async () => {
    const other = '22222222-2222-4222-8222-222222222222';
    const enrollment = await begin(grant(ids[1]));
    await enrollment.start(other, 'Build server', 'docker');
    expect(enrollment.pending()).toMatchObject({ team: other, host: ids[1], earlier: [] });
  });

  describe('after a reload', () => {
    const reload = () => {
      const enrollment = store();
      expect(enrollment.pending()).toBeNull();
      return enrollment;
    };

    it.each([
      ['docker', grant(ids[0])],
      ['connector', { id: ids[0], connectorKey: 'k'.repeat(43) }],
    ] as const)('restores a %s enrollment without storing credentials or enrolling again', async (mode, reply) => {
      replies = [reply];
      const enrollment = store();
      await enrollment.start(team, 'Build server', mode);
      await enrollment.start(team, 'Build server', mode);
      const saved = { team, name: 'Build server', mode, host: ids[0], earlier: [] };
      expect(trace()).toStrictEqual(saved);
      const restored = reload();
      expect(restored.resume(team, ids[0])).toStrictEqual(saved);
      expect(restored.pending()).toStrictEqual(saved);
      expect(calls).toEqual([`POST /teams/${team}/${mode === 'docker' ? 'workspace-enrollments' : 'remotes'}`]);
    });

    it('takes nothing back for another team, another computer or a page without a trace', async () => {
      await begin();
      const other = '22222222-2222-4222-8222-222222222222';
      expect(reload().resume(other, ids[0])).toBeNull();
      expect(reload().resume(team, ids[1])).toBeNull();
      sessionStorage.clear();
      const enrollment = reload();
      expect(enrollment.resume(team, ids[0])).toBeNull();
      expect(enrollment.pending()).toBeNull();
    });

    it('leaves an enrollment that is already on the page alone', async () => {
      await begin(grant(ids[1]));
      const enrollment = reload();
      await enrollment.start(team, 'Other', 'docker');
      expect(enrollment.resume(team, ids[0])).toBeNull();
      expect(enrollment.pending()).toMatchObject({ name: 'Other', host: ids[1] });
    });

    it.each([
      ['renew', grant(ids[0]), ids[0], []],
      ['start', grant(ids[1]), ids[1], [ids[0]]],
      ['start', 'host.setup-code-used', ids[0], []],
    ] as const)('%s after restoring a pending setup with reply %o', async (method, reply, host, earlier) => {
      await begin(reply);
      const enrollment = reload();
      enrollment.resume(team, ids[0]);
      if (method === 'renew') await enrollment.renew();
      else await enrollment.start(team, 'Build server', 'docker');
      expect(bodies[1]).toEqual({ name: 'Build server', renew: ids[0] });
      expect(enrollment.pending()).toMatchObject({ host, earlier });
      expect(enrollment.pending()?.grant).toEqual(typeof reply === 'string' ? undefined : reply);
      expect(enrollment.busy()).toBe(false);
      expect(trace()).toMatchObject({ host, earlier });
    });

    it('drops the trace when the enrollment is dismissed', async () => {
      const enrollment = await begin();
      enrollment.dismiss();
      expect(sessionStorage.getItem(ComputerEnrollment.traceKey)).toBeNull();
      expect(reload().resume(team, ids[0])).toBeNull();
    });

    const saved = { team, name: 'Build server', mode: 'docker', host: ids[0], earlier: [] };
    it.each([
      ['not an object', '"text"'],
      ['not valid JSON', '{'],
      ['a team that is not an id', JSON.stringify({ ...saved, team: 'acme' })],
      ['an unknown mode', JSON.stringify({ ...saved, mode: 'laptop' })],
      ['an invalid earlier id', JSON.stringify({ ...saved, earlier: ['x'] })],
      ['empty name', JSON.stringify({ ...saved, name: '' })],
    ])('ignores a trace that is %s', (_, raw) => {
      sessionStorage.setItem(ComputerEnrollment.traceKey, raw);
      expect(reload().resume(team, ids[0])).toBeNull();
    });
  });

  it('renews the code of the same enrollment once it has expired', async () => {
    replies = [grant(ids[0], Date.now() - 1), grant(ids[1])];
    const enrollment = store();
    await enrollment.start(team, 'Build server', 'docker');
    await enrollment.start(team, 'Build server', 'docker');
    expect(calls).toHaveLength(2);
    expect(bodies[1]).toEqual({ name: 'Build server', renew: ids[0] });
    expect(enrollment.pending()).toMatchObject({ host: ids[1], earlier: [ids[0]] });
  });

  it('asks for a new code for the same computer and keeps its id', async () => {
    const renewed = { ...grant(ids[0]), code: 'd'.repeat(43) };
    const enrollment = await begin(renewed);
    await enrollment.renew();
    expect(bodies).toEqual([
      { name: 'Build server', mode: 'docker' },
      { name: 'Build server', renew: ids[0] },
    ]);
    expect(enrollment.pending()).toMatchObject({ host: ids[0], earlier: [], grant: renewed });
  });

  it('remembers the earlier computer id when the relay answers a renewal with a new one', async () => {
    const enrollment = await begin(grant(ids[1]), grant(ids[1]));
    await enrollment.renew();
    expect(enrollment.pending()).toMatchObject({ host: ids[1], earlier: [ids[0]] });
    await enrollment.renew();
    expect(bodies[2]).toEqual({ name: 'Build server', renew: ids[1] });
    expect(enrollment.pending()).toMatchObject({ host: ids[1], earlier: [ids[0]] });
    expect(store().resume(team, ids[0])).toMatchObject({ host: ids[1], earlier: [ids[0]] });
  });

  it('asks for a plain new code when the relay no longer knows the code to renew', async () => {
    const enrollment = await begin('host.setup-code-unknown', grant(ids[1]));
    await enrollment.renew();
    expect(bodies).toEqual([
      { name: 'Build server', mode: 'docker' },
      { name: 'Build server', renew: ids[0] },
      { name: 'Build server', mode: 'docker' },
    ]);
    expect(enrollment.pending()).toMatchObject({ host: ids[1], earlier: [ids[0]] });
    expect(enrollment.busy()).toBe(false);
  });

  it('sends no renewal for a first code or a manual connector', async () => {
    replies = [
      { id: ids[0], connectorKey: 'k'.repeat(43) },
      { id: ids[1], connectorKey: 'k'.repeat(43) },
    ];
    const enrollment = store();
    await enrollment.start(team, 'Connector', 'connector');
    await enrollment.renew();
    expect(bodies).toEqual([{ name: 'Connector' }, { name: 'Connector' }]);
  });

  it('throws the problem, keeps no error of its own and stays usable', async () => {
    replies = [503, grant(ids[0])];
    const enrollment = store();
    const problem = await enrollment.start(team, 'Build server', 'docker').catch((error: unknown) => error);
    expect(problem).toBeInstanceOf(CloudProblem);
    expect((problem as CloudProblem).detail).toEqual({ key: 'cloud.workspace.setup.connect.tooManyCodes' });
    expect(enrollment.busy()).toBe(false);
    expect(enrollment.pending()).toBeNull();
    await enrollment.start(team, 'Build server', 'docker');
    expect(enrollment.pending()?.host).toBe(ids[0]);
  });

  it('answers a second submit with the request that is already under way', async () => {
    replies = [grant(ids[0])];
    const enrollment = store();
    const first = enrollment.start(team, 'Build server', 'docker');
    expect(enrollment.busy()).toBe(true);
    expect(enrollment.start(team, 'Build server', 'docker')).toBe(first);
    await first;
    expect(enrollment.busy()).toBe(false);
    expect(calls).toHaveLength(1);
  });
});

describe('ComputerEnrollment', () => {
  const team = '11111111-1111-4111-8111-111111111111';
  const pending: PendingEnrollment = { team, name: 'Build server', mode: 'docker', host: 'new', earlier: ['old'] };
  const remote = (id: string, connected: boolean): RemoteFleetHost => ({
    id,
    teamId: team,
    name: 'Build server',
    connected,
    running: 0,
    waiting: [],
  });

  it('follows the computer that connects, also under the id of an earlier code', () => {
    expect(ComputerEnrollment.host(pending, [])).toBe('new');
    expect(ComputerEnrollment.host(pending, [remote('old', true)])).toBe('old');
    expect(ComputerEnrollment.host(pending, [remote('old', false), remote('new', true)])).toBe('new');
    expect(ComputerEnrollment.host(pending, [remote('other', true)])).toBe('new');
  });

  it('waits until one of its computers connects, and never for a computer with another id', () => {
    const coded = { ...pending, grant: { id: 'new', code: 'c'.repeat(43), expiresAt: Date.now() + 1000 } };
    expect(ComputerEnrollment.waiting(coded, [])).toBe(true);
    expect(ComputerEnrollment.waiting(coded, [remote('new', false)])).toBe(true);
    expect(ComputerEnrollment.waiting(coded, [remote('old', true)])).toBe(false);
    expect(ComputerEnrollment.waiting(coded, [remote('other', true)])).toBe(true);
  });

  it('stops waiting for a computer that arrived and is offline when the code is no longer on the page', () => {
    expect(ComputerEnrollment.codeMissing(pending)).toBe(true);
    expect(ComputerEnrollment.waiting(pending, [])).toBe(true);
    expect(ComputerEnrollment.waiting(pending, [remote('other', false)])).toBe(true);
    expect(ComputerEnrollment.waiting(pending, [remote('old', false)])).toBe(false);
    expect(ComputerEnrollment.waiting(pending, [remote('new', true)])).toBe(false);
  });
});
