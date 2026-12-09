import { TestBed } from '@angular/core/testing';
import { RemoteAccessStore, type RemoteAccessStoreType, type RemoteConnection } from '@pi-kit/remote-access/api';
import type { CloudPlatform } from '@pi-kit/remote-platform';
import type { RemoteCloud } from '@pi-kit/remote-protocol';
import { CloudAccountStore } from '@pi-kit/remote-teams/api';
import { ComputerEnrollmentStore } from '../computer-enrollment';
import { ComputerReadinessStore } from '../computer-readiness';
import { WorkspaceReadingPositions } from '../workspace-reading-positions';
import { WorkspaceBackend } from './workspace-backend.testing';

describe('withWorkspaceSession', () => {
  const { host, online } = WorkspaceBackend;
  const origin = 'https://cloud.test';
  const team = '11111111-1111-4111-8111-111111111111';
  const computer = '22222222-2222-4222-8222-222222222222';
  const token = 'mobile_' + 't'.repeat(43);
  const phone: Partial<CloudPlatform> = { native: true, name: 'ios', clearSession: () => Promise.resolve() };
  const account = (subject: string): RemoteCloud => ({
    teams: [],
    remotes: [],
    subject,
    personal: true,
    canCreateTeam: true,
  });
  const browser = (): RemoteConnection => ({ mode: 'browser', origin, session: { expiresAt: Date.now() + 3_600_000 } });
  const paired = (): RemoteConnection => ({
    mode: 'paired',
    origin,
    session: { token: 'p'.repeat(43), expiresAt: Date.now() + 3_600_000 },
  });
  const mobile = (cloud = origin): RemoteConnection => ({
    mode: 'mobile',
    origin: cloud,
    session: { token, expiresAt: Date.now() + 3_600_000 },
  });
  let backend: WorkspaceBackend;
  let access: RemoteAccessStoreType;

  const start = (platform?: Partial<CloudPlatform>): void => {
    backend = new WorkspaceBackend(platform);
    access = TestBed.inject(RemoteAccessStore);
  };
  const settle = async (): Promise<void> => {
    TestBed.tick();
    await WorkspaceBackend.settle();
    TestBed.tick();
  };
  const signIn = async (connection: RemoteConnection, subject?: string): Promise<RemoteConnection> => {
    if (subject) backend.answer('/api/remote/cloud', () => Response.json(account(subject)));
    access.activate(connection);
    await settle();
    return connection;
  };
  const openThread = async (): Promise<void> => {
    const stream = backend.overviewStream();
    backend.store.openComputer(host);
    stream.send(online);
    await WorkspaceBackend.settle();
    await backend.open('thread-1');
  };
  const write = async (text: string): Promise<void> => {
    await openThread();
    backend.store.updateDraft(text);
  };
  const draft = async (): Promise<string> => {
    await openThread();
    return backend.store.draft();
  };

  afterEach(() => backend.dispose());

  it('follows a computer with the browser session', async () => {
    start();
    await signIn(browser());
    const stream = backend.overviewStream();

    backend.store.openComputer(host);
    stream.send(online);
    await WorkspaceBackend.settle();

    expect(backend.store.host()).toBe(host);
    expect(backend.store.overview()).toEqual(online);
    expect(backend.requests).toEqual([`GET ${host}/overview`]);
    expect(backend.inits[0]).toMatchObject({ credentials: 'same-origin', headers: {} });
  });

  it('follows a computer with the token of the mobile session', async () => {
    start(phone);
    await signIn(mobile());
    const stream = backend.overviewStream();

    backend.store.openComputer(host);
    stream.send(online);
    await WorkspaceBackend.settle();

    expect(backend.store.host()).toBe(host);
    expect(backend.requests).toEqual([`GET ${host}/overview`]);
    expect(backend.inits[0]).toMatchObject({ credentials: 'omit', headers: { Authorization: 'Bearer ' + token } });
  });

  it('keeps one stream while the same computer stays open', async () => {
    start();
    await signIn(browser());
    await openThread();

    backend.store.openComputer(host);
    await WorkspaceBackend.settle();

    expect(backend.store.thread()).toBe('thread-1');
    expect(backend.requests.filter((request) => request === `GET ${host}/overview`)).toHaveLength(1);
  });

  it('leaves the computer when no connection is active', async () => {
    start();
    await backend.follow();
    expect(backend.store.host()).toBe(host);

    backend.store.openComputer(host);

    expect(backend.store.host()).toBe('');
    expect(backend.store.overview()).toBeNull();
    expect(backend.requests).toEqual([`GET ${host}/overview`]);
  });

  it('leaves the computer when none is named', async () => {
    start();
    await signIn(browser());
    await openThread();

    backend.store.openComputer('');

    expect(backend.store.host()).toBe('');
    expect(backend.store.thread()).toBe('');
  });

  it('expires the session a computer no longer accepts', async () => {
    start();
    await signIn(browser());
    backend.overviewStatus(401);

    backend.store.openComputer(host);
    await settle();

    expect(access.connection()).toBeNull();
    expect(access.expired()).toBe(true);
    expect(backend.store.host()).toBe('');
  });

  it('returns the drafts of an expired mobile session to the same account on the same Cloud', async () => {
    start(phone);
    const first = await signIn(mobile(), 'alice');
    await write('held');

    access.expireSession(first);
    await settle();
    expect(backend.store.host()).toBe('');
    expect(backend.store.draft()).toBe('');

    await signIn(mobile(), 'alice');
    expect(await draft()).toBe('held');
  });

  it('holds the drafts until the account of the new mobile session is known', async () => {
    start(phone);
    const first = await signIn(mobile(), 'alice');
    await write('held');
    access.expireSession(first);
    await settle();

    backend.answer('/api/remote/cloud', () => new Response(null, { status: 503 }));
    access.activate(mobile());
    await settle();
    expect(await draft()).toBe('');

    backend.answer('/api/remote/cloud', () => Response.json(account('alice')));
    await TestBed.inject(CloudAccountStore).refresh();
    await settle();
    expect(backend.store.draft()).toBe('held');
  });

  it('gives the drafts of an expired mobile session to no other account', async () => {
    start(phone);
    const first = await signIn(mobile(), 'alice');
    await write('held');
    access.expireSession(first);
    await settle();

    const second = await signIn(mobile(), 'bob');
    expect(await draft()).toBe('');

    access.expireSession(second);
    await settle();
    await signIn(mobile(), 'alice');
    expect(await draft()).toBe('');
  });

  it('gives the drafts of an expired mobile session to no other Cloud', async () => {
    start(phone);
    const first = await signIn(mobile(), 'alice');
    await write('held');
    access.expireSession(first);
    await settle();

    await signIn(mobile('https://other.test'), 'alice');
    expect(await draft()).toBe('');
  });

  it('forgets the drafts of a mobile session that expires before its account is known', async () => {
    start(phone);
    const first = await signIn(mobile());
    await write('lost');

    access.expireSession(first);
    await settle();

    await signIn(mobile(), 'alice');
    expect(await draft()).toBe('');
  });

  it('forgets the drafts of an expired browser session', async () => {
    start();
    const first = await signIn(browser(), 'alice');
    await write('lost');

    access.expireSession(first);
    await settle();

    await signIn(browser(), 'alice');
    expect(await draft()).toBe('');
  });

  it('forgets drafts when the user signs out', async () => {
    start(phone);
    await signIn(mobile(), 'alice');
    await write('lost');

    access.terminate();
    await settle();
    expect(backend.store.host()).toBe('');

    await signIn(mobile(), 'alice');
    expect(await draft()).toBe('');
  });

  it('forgets held drafts when a paired connection takes over', async () => {
    start(phone);
    const first = await signIn(mobile(), 'alice');
    await write('held');
    access.expireSession(first);
    await settle();

    await signIn(paired());
    access.terminate(true);
    await settle();

    await signIn(mobile(), 'alice');
    expect(await draft()).toBe('');
  });

  it.each([
    ['is signed out', () => access.terminate(), false],
    ['expires', () => access.expireSession(access.connection()!), true],
  ])(
    'clears reading positions, the pending enrollment and readiness when the connection %s',
    async (_, end, expired) => {
      start();
      const positions = TestBed.inject(WorkspaceReadingPositions);
      const enrollment = TestBed.inject(ComputerEnrollmentStore);
      const readiness = TestBed.inject(ComputerReadinessStore);
      backend.answer(`/api/remote/cloud/teams/${team}/remotes`, () =>
        Response.json({ id: computer, connectorKey: 'k'.repeat(43) }),
      );
      await signIn(browser());
      positions.save(`${host}/thread-1`, { top: 40, pinned: false });
      readiness.record(host, true);
      await enrollment.start(team, 'Studio', 'connector');
      expect(enrollment.pending()).toMatchObject({ team, host: computer });

      end();
      await settle();

      expect(access.connection()).toBeNull();
      expect(access.expired()).toBe(expired);
      expect(positions.get(`${host}/thread-1`)).toBeUndefined();
      expect(enrollment.pending()).toBeNull();
      expect(readiness.models()).toEqual({});
    },
  );
});
