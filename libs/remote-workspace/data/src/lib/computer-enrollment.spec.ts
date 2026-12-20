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

  it('keeps the enrollment for the same team, name and mode instead of enrolling again', async () => {
    replies = [grant(ids[0]), grant(ids[1])];
    const enrollment = store();
    await enrollment.start(team, 'Build server', 'docker');
    await enrollment.start(team, 'Build server', 'docker');
    expect(calls).toEqual([`POST /teams/${team}/workspace-enrollments`]);
    expect(enrollment.pending()?.host).toBe(ids[0]);

    await enrollment.start(team, 'Build server', 'headless');
    expect(calls).toHaveLength(2);
    expect(bodies[1]).toEqual({ name: 'Build server', mode: 'headless' });
    expect(enrollment.pending()).toMatchObject({ host: ids[1], mode: 'headless', earlier: [] });
  });

  it('starts over for another team without following the ids of the first', async () => {
    const other = '22222222-2222-4222-8222-222222222222';
    replies = [grant(ids[0]), grant(ids[1])];
    const enrollment = store();
    await enrollment.start(team, 'Build server', 'docker');
    await enrollment.start(other, 'Build server', 'docker');
    expect(enrollment.pending()).toMatchObject({ team: other, host: ids[1], earlier: [] });
  });

  describe('after a reload', () => {
    const reload = () => {
      const enrollment = store();
      expect(enrollment.pending()).toBeNull();
      return enrollment;
    };

    it('keeps a trace of the enrollment in this tab, without the code, and takes it back by team and computer id', async () => {
      replies = [grant(ids[0])];
      await store().start(team, 'Build server', 'docker');
      expect(trace()).toEqual({ team, name: 'Build server', mode: 'docker', host: ids[0], earlier: [] });
      expect(JSON.stringify(trace())).not.toContain('c'.repeat(43));

      const enrollment = reload();
      expect(enrollment.resume(team, ids[0])).toEqual({
        team,
        name: 'Build server',
        mode: 'docker',
        host: ids[0],
        earlier: [],
      });
      expect(enrollment.pending()).toMatchObject({ host: ids[0] });
      expect(enrollment.pending()?.grant).toBeUndefined();
      expect(calls).toHaveLength(1);
    });

    it('keeps the key of a manual connector out of the trace as well', async () => {
      replies = [{ id: ids[0], connectorKey: 'k'.repeat(43) }];
      await store().start(team, 'Connector', 'connector');
      expect(JSON.stringify(trace())).not.toContain('k'.repeat(43));
      expect(reload().resume(team, ids[0])).toMatchObject({ mode: 'connector', host: ids[0] });
    });

    it('takes nothing back for another team, another computer or a page without a trace', async () => {
      replies = [grant(ids[0])];
      await store().start(team, 'Build server', 'docker');
      const other = '22222222-2222-4222-8222-222222222222';
      expect(reload().resume(other, ids[0])).toBeNull();
      expect(reload().resume(team, ids[1])).toBeNull();
      sessionStorage.clear();
      const enrollment = reload();
      expect(enrollment.resume(team, ids[0])).toBeNull();
      expect(enrollment.pending()).toBeNull();
    });

    it('takes the enrollment back under an earlier computer id too', async () => {
      replies = [grant(ids[0]), grant(ids[1])];
      const first = store();
      await first.start(team, 'Build server', 'docker');
      await first.renew();
      expect(first.pending()).toMatchObject({ host: ids[1], earlier: [ids[0]] });
      expect(reload().resume(team, ids[0])).toMatchObject({ host: ids[1], earlier: [ids[0]] });
    });

    it('leaves an enrollment that is already on the page alone', async () => {
      replies = [grant(ids[0]), grant(ids[1])];
      await store().start(team, 'Build server', 'docker');
      const enrollment = reload();
      await enrollment.start(team, 'Other', 'docker');
      expect(enrollment.resume(team, ids[0])).toBeNull();
      expect(enrollment.pending()).toMatchObject({ name: 'Other', host: ids[1] });
    });

    it('asks for a new code for the same computer id when the person wants one', async () => {
      replies = [grant(ids[0]), grant(ids[0])];
      await store().start(team, 'Build server', 'docker');
      const enrollment = reload();
      enrollment.resume(team, ids[0]);
      await enrollment.renew();
      expect(bodies[1]).toEqual({ name: 'Build server', renew: ids[0] });
      expect(enrollment.pending()).toMatchObject({
        host: ids[0],
        earlier: [],
        grant: { id: ids[0], code: 'c'.repeat(43) },
      });
      expect(trace()).toMatchObject({ host: ids[0] });
    });

    it('renews the same computer id instead of enrolling anew when the same choice is made again', async () => {
      replies = [grant(ids[0]), grant(ids[1])];
      await store().start(team, 'Build server', 'docker');
      const enrollment = reload();
      enrollment.resume(team, ids[0]);
      await enrollment.start(team, 'Build server', 'docker');
      expect(bodies[1]).toEqual({ name: 'Build server', renew: ids[0] });
      expect(enrollment.pending()).toMatchObject({ host: ids[1], earlier: [ids[0]] });
    });

    it('keeps waiting for the computer that already used its code', async () => {
      replies = [grant(ids[0]), 'host.setup-code-used'];
      await store().start(team, 'Build server', 'docker');
      const enrollment = reload();
      enrollment.resume(team, ids[0]);
      await expect(enrollment.start(team, 'Build server', 'docker')).resolves.toBeUndefined();
      expect(enrollment.pending()).toMatchObject({ host: ids[0], earlier: [] });
      expect(enrollment.busy()).toBe(false);
    });

    it('drops the trace when the enrollment is dismissed', async () => {
      replies = [grant(ids[0])];
      const enrollment = store();
      await enrollment.start(team, 'Build server', 'docker');
      enrollment.dismiss();
      expect(sessionStorage.getItem(ComputerEnrollment.traceKey)).toBeNull();
      expect(reload().resume(team, ids[0])).toBeNull();
    });

    it.each([
      ['not an object', '"text"'],
      ['not valid JSON', '{'],
      [
        'a team that is not an id',
        JSON.stringify({ team: 'acme', name: 'B', mode: 'docker', host: ids[0], earlier: [] }),
      ],
      ['an unknown mode', JSON.stringify({ team, name: 'B', mode: 'laptop', host: ids[0], earlier: [] })],
      [
        'an earlier id that is not one',
        JSON.stringify({ team, name: 'B', mode: 'docker', host: ids[0], earlier: ['x'] }),
      ],
      ['no name', JSON.stringify({ team, name: '', mode: 'docker', host: ids[0], earlier: [] })],
    ])('ignores a trace that is %s', (_, raw) => {
      sessionStorage.setItem(ComputerEnrollment.traceKey, raw);
      expect(reload().resume(team, ids[0])).toBeNull();
    });
  });

  it('keeps a manual connector enrollment too, so going back adds no second computer', async () => {
    replies = [{ id: ids[0], connectorKey: 'k'.repeat(43) }];
    const enrollment = store();
    await enrollment.start(team, 'Connector', 'connector');
    await enrollment.start(team, 'Connector', 'connector');
    expect(calls).toEqual([`POST /teams/${team}/remotes`]);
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
    replies = [grant(ids[0]), renewed];
    const enrollment = store();
    await enrollment.start(team, 'Build server', 'docker');
    await enrollment.renew();
    expect(bodies).toEqual([
      { name: 'Build server', mode: 'docker' },
      { name: 'Build server', renew: ids[0] },
    ]);
    expect(enrollment.pending()).toMatchObject({ host: ids[0], earlier: [], grant: renewed });
  });

  it('remembers the earlier computer id when the relay answers a renewal with a new one', async () => {
    replies = [grant(ids[0]), grant(ids[1]), grant(ids[1])];
    const enrollment = store();
    await enrollment.start(team, 'Build server', 'docker');
    await enrollment.renew();
    expect(enrollment.pending()).toMatchObject({ host: ids[1], earlier: [ids[0]] });
    await enrollment.renew();
    expect(bodies[2]).toEqual({ name: 'Build server', renew: ids[1] });
    expect(enrollment.pending()).toMatchObject({ host: ids[1], earlier: [ids[0]] });
  });

  it('asks for a plain new code when the relay no longer knows the code to renew', async () => {
    replies = [grant(ids[0]), 'host.setup-code-unknown', grant(ids[1])];
    const enrollment = store();
    await enrollment.start(team, 'Build server', 'docker');
    await enrollment.renew();
    expect(bodies).toEqual([
      { name: 'Build server', mode: 'docker' },
      { name: 'Build server', renew: ids[0] },
      { name: 'Build server', mode: 'docker' },
    ]);
    expect(enrollment.pending()).toMatchObject({ host: ids[1], earlier: [ids[0]] });
    expect(enrollment.busy()).toBe(false);
  });

  it('keeps the enrollment and reports nothing when the computer already used the code', async () => {
    replies = [grant(ids[0]), 'host.setup-code-used'];
    const enrollment = store();
    await enrollment.start(team, 'Build server', 'docker');
    await expect(enrollment.renew()).resolves.toBeUndefined();
    expect(bodies).toHaveLength(2);
    expect(enrollment.pending()).toMatchObject({ host: ids[0], earlier: [] });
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
    expect(Object.keys(enrollment)).not.toContain('error');
    await enrollment.start(team, 'Build server', 'docker');
    expect(enrollment.pending()?.host).toBe(ids[0]);
  });

  it('answers a second submit with the request that is already under way', async () => {
    replies = [grant(ids[0])];
    const enrollment = store();
    await Promise.all([
      enrollment.start(team, 'Build server', 'docker'),
      enrollment.start(team, 'Build server', 'docker'),
    ]);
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

  it('keeps only the ids, name, mode and team in a trace', () => {
    const traced = ComputerEnrollment.trace({
      ...pending,
      grant: { id: 'new', code: 'c'.repeat(43), expiresAt: 1 },
      connector: { id: 'new', connectorKey: 'k'.repeat(43) },
    });
    expect(traced).toEqual({ team, name: 'Build server', mode: 'docker', host: 'new', earlier: ['old'] });
    expect(Object.keys(traced)).not.toContain('grant');
    expect(Object.keys(traced)).not.toContain('connector');
  });
});
