import { TestBed } from '@angular/core/testing';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import type { RemoteCloud } from '@pi-kit/remote-protocol';
import { CloudAccountStore, MembershipPolicy, type CloudAccountStoreType } from './account.store';
import { TeamsRelay } from './teams/teams-relay.testing';

describe('CloudAccountStore', () => {
  const { team, otherTeam, computer, otherComputer, cloud, host, settle } = TeamsRelay;
  const lab = { id: otherTeam, name: 'Lab', role: 'owner' as const };
  const createFailed = { detail: { key: 'cloud.teams.problems.create' } };
  let relay: TeamsRelay;
  let store: CloudAccountStoreType;

  const loads = (): number => relay.sent('GET /').length;

  beforeEach(() => {
    relay = new TeamsRelay();
    store = TestBed.inject(CloudAccountStore);
  });

  afterEach(() => relay.dispose());

  describe('loading', () => {
    it('loads the account once a browser is signed in', async () => {
      expect(store.account()).toBeNull();
      expect(store.availability()).toBe('unknown');

      await relay.signIn();

      expect(store.account()).toEqual(cloud());
      expect(store.availability()).toBe('ready');
      expect(store.stale()).toBe(false);
      expect(loads()).toBe(1);
      expect(relay.sent('GET /')[0].authorization).toBeNull();
    });

    it('loads nothing while nobody is signed in', async () => {
      await settle();
      await vi.advanceTimersByTimeAsync(4 * MembershipPolicy.refreshMs);
      await store.refresh();

      expect(loads()).toBe(0);
      expect(store.availability()).toBe('unknown');
    });

    it('knows a relay without teams as personal only and stops asking it', async () => {
      relay.account(404);

      await relay.signIn();
      expect(store.availability()).toBe('personal-only');
      expect(store.account()).toBeNull();
      expect(store.stale()).toBe(false);

      await vi.advanceTimersByTimeAsync(4 * MembershipPolicy.refreshMs);
      await store.refresh();
      await store.reload();
      expect(loads()).toBe(1);
    });

    it('expires the session the relay no longer accepts', async () => {
      relay.account(401);
      relay.access.activate(TeamsRelay.browser());

      await store.refresh();

      expect(store.availability()).toBe('expired');
      expect(relay.access.connection()).toBeNull();
      expect(relay.access.expired()).toBe(true);
    });

    it('forgets the account when the relay stops accepting the session while it is polled', async () => {
      await relay.signIn();
      relay.account(401);

      await TeamsRelay.advance(MembershipPolicy.refreshMs);

      expect(relay.access.connection()).toBeNull();
      expect(relay.access.expired()).toBe(true);
      expect(store.account()).toBeNull();
      await vi.advanceTimersByTimeAsync(4 * MembershipPolicy.refreshMs);
      expect(loads()).toBe(2);
    });

    it.each([
      ['cannot be reached', new TypeError('offline')],
      ['fails', 500],
      ['answers something else', { teams: 'none' }],
    ])('is unavailable when the relay %s, and recovers with the next answer', async (_, outcome) => {
      relay.account(outcome);

      await relay.signIn();
      expect(store.availability()).toBe('unavailable');
      expect(store.stale()).toBe(true);
      expect(store.account()).toBeNull();
      expect(relay.access.connection()).not.toBeNull();

      relay.account(cloud());
      await TeamsRelay.advance(MembershipPolicy.refreshMs);
      expect(store.availability()).toBe('ready');
      expect(store.stale()).toBe(false);
      expect(store.account()).toEqual(cloud());
    });

    it('keeps the account it has while the relay cannot be reached', async () => {
      await relay.signIn();
      relay.account(new TypeError('offline'));

      await TeamsRelay.advance(MembershipPolicy.refreshMs);

      expect(store.stale()).toBe(true);
      expect(store.account()).toEqual(cloud());
    });
  });

  describe('polling', () => {
    it('reads the memberships every five seconds', async () => {
      await relay.signIn();
      expect(loads()).toBe(1);

      await vi.advanceTimersByTimeAsync(MembershipPolicy.refreshMs - 1);
      expect(loads()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(loads()).toBe(2);
      await vi.advanceTimersByTimeAsync(2 * MembershipPolicy.refreshMs);
      expect(loads()).toBe(4);
    });

    it('shows what a later poll answers', async () => {
      await relay.signIn();
      const grown = cloud({ teams: [...cloud().teams, lab], remotes: [host(computer), host(otherComputer)] });
      relay.account(grown);

      await TeamsRelay.advance(MembershipPolicy.refreshMs);

      expect(store.account()).toEqual(grown);
    });

    it('reads every second and a half while it waits for a computer', async () => {
      await relay.signIn();
      store.awaitComputer(true);
      TestBed.tick();
      expect(store.awaitingComputer()).toBe(true);

      await vi.advanceTimersByTimeAsync(MembershipPolicy.enrollmentRefreshMs - 1);
      expect(loads()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(loads()).toBe(2);
      await vi.advanceTimersByTimeAsync(2 * MembershipPolicy.enrollmentRefreshMs);
      expect(loads()).toBe(4);

      store.awaitComputer(false);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(MembershipPolicy.refreshMs - 1);
      expect(loads()).toBe(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(loads()).toBe(5);
    });

    it('asks once while an answer is still on its way', async () => {
      const release = relay.hold('GET /');
      relay.access.activate(TeamsRelay.browser());
      TestBed.tick();

      await vi.advanceTimersByTimeAsync(MembershipPolicy.refreshMs);
      void store.refresh();
      expect(loads()).toBe(1);

      release();
      await settle();
      expect(store.account()).toEqual(cloud());
    });

    it('reads nothing for a paired connection', async () => {
      await relay.signIn(TeamsRelay.paired());

      await vi.advanceTimersByTimeAsync(4 * MembershipPolicy.refreshMs);
      await store.refresh();

      expect(loads()).toBe(0);
      expect(store.availability()).toBe('unknown');
      await expect(store.settle()).resolves.toBeNull();
      expect(loads()).toBe(0);
    });

    it('reads the account of a mobile connection with its token', async () => {
      relay.dispose();
      relay = new TeamsRelay(TeamsRelay.phone);
      store = TestBed.inject(CloudAccountStore);

      await relay.signIn(TeamsRelay.mobile());

      expect(store.account()).toEqual(cloud());
      expect(relay.sent('GET /')[0].authorization).toBe('Bearer ' + TeamsRelay.mobileToken);
    });
  });

  describe('settle', () => {
    it('waits for the first load and returns the account', async () => {
      const release = relay.hold('GET /');
      relay.access.activate(TeamsRelay.browser());
      TestBed.tick();
      let settled: RemoteCloud | null | undefined;
      void store.settle().then((account) => {
        settled = account;
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBeUndefined();
      expect(loads()).toBe(1);

      release();
      await settle();
      expect(settled).toEqual(cloud());
    });

    it('loads the account itself when nothing has asked for it yet', async () => {
      relay.access.activate(TeamsRelay.browser());

      await expect(store.settle()).resolves.toEqual(cloud());

      expect(store.availability()).toBe('ready');
      expect(loads()).toBe(1);
    });

    it('returns the account it has without asking again', async () => {
      await relay.signIn();
      relay.account(cloud({ teams: [] }));

      await expect(store.settle()).resolves.toEqual(cloud());

      expect(loads()).toBe(1);
    });

    it('returns nothing when the first load fails', async () => {
      relay.account(500);
      relay.access.activate(TeamsRelay.browser());

      await expect(store.settle()).resolves.toBeNull();
      await expect(store.settle()).resolves.toBeNull();

      expect(store.availability()).toBe('unavailable');
      expect(loads()).toBe(1);
    });

    it('reads the account again on reload, after the read that is on its way', async () => {
      await relay.signIn();
      const release = relay.hold('GET /');
      void store.refresh();
      const grown = cloud({ teams: [...cloud().teams, lab] });
      let reloaded: RemoteCloud | null | undefined;
      void store.reload().then((account) => {
        reloaded = account;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(loads()).toBe(2);

      relay.account(grown);
      release();
      await settle();

      expect(loads()).toBe(3);
      expect(reloaded).toEqual(grown);
    });
  });

  describe('when the connection ends', () => {
    it('forgets the account', async () => {
      await relay.signIn();
      store.awaitComputer(true);

      relay.access.terminate();
      await settle();

      expect(store.account()).toBeNull();
      expect(store.availability()).toBe('unknown');
      expect(store.awaitingComputer()).toBe(false);
      await vi.advanceTimersByTimeAsync(4 * MembershipPolicy.refreshMs);
      expect(loads()).toBe(1);
    });

    it('ignores an answer that arrives afterwards', async () => {
      await relay.signIn();
      const release = relay.hold('GET /');
      void store.refresh();

      relay.access.terminate();
      await settle();
      release();
      await settle();

      expect(store.account()).toBeNull();
      expect(store.availability()).toBe('unknown');
    });

    it('loads the account of the connection that follows', async () => {
      await relay.signIn();
      const next = cloud({ subject: 'bob', teams: [] });
      relay.account(next);

      await relay.signIn();

      expect(store.account()).toEqual(next);
      expect(store.availability()).toBe('ready');
      expect(loads()).toBe(2);
    });

    it('asks a relay it knew as personal only again for the connection that follows', async () => {
      relay.account(404);
      await relay.signIn();
      relay.account(cloud());

      await relay.signIn();

      expect(store.availability()).toBe('ready');
    });
  });

  describe('createTeam', () => {
    it('creates the team, returns its id and lists it before the next read answers', async () => {
      await relay.signIn();
      relay.answer('POST /teams', lab);
      const release = relay.hold('GET /');

      const creating = store.createTeam('Lab');
      expect(store.creating()).toBe(true);
      await expect(creating).resolves.toBe(otherTeam);

      expect(relay.sent('POST /teams')).toEqual([expect.objectContaining({ body: { name: 'Lab' } })]);
      expect(store.account()?.teams).toEqual([...cloud().teams, lab]);
      expect(store.creating()).toBe(false);
      expect(loads()).toBe(2);

      relay.account(cloud({ teams: [...cloud().teams, { ...lab, name: 'Lab 1' }] }));
      release();
      await settle();
      expect(store.account()?.teams).toEqual([...cloud().teams, { ...lab, name: 'Lab 1' }]);
    });

    it.each([
      ['refuses', 403, 'cloud.teams.problems.forbidden'],
      ['reports a conflict', 409, 'cloud.teams.problems.conflict'],
      ['cannot be reached', new TypeError('offline'), 'cloud.teams.problems.create'],
      ['answers something else', { id: 'lab' }, 'cloud.teams.problems.create'],
    ])('rejects with the problem at hand when the relay %s', async (_, outcome, key) => {
      await relay.signIn();
      relay.answer('POST /teams', outcome);

      const problem = await store.createTeam('Lab').catch((error: unknown) => error);

      expect(problem).toBeInstanceOf(CloudProblem);
      expect(problem).toMatchObject({ detail: { key } });
      expect(store.creating()).toBe(false);
      expect(store.account()).toEqual(cloud());
    });

    it('creates one team at a time', async () => {
      await relay.signIn();
      relay.answer('POST /teams', lab);
      const release = relay.hold('POST /teams');
      const first = store.createTeam('Lab');

      await expect(store.createTeam('Lab')).rejects.toMatchObject(createFailed);
      expect(relay.sent('POST /teams')).toHaveLength(1);

      release();
      await expect(first).resolves.toBe(otherTeam);
    });
  });

  describe('forgetting', () => {
    const both = (): RemoteCloud =>
      cloud({
        teams: [...cloud().teams, lab],
        remotes: [host(computer), host(otherComputer), host(computer, { teamId: otherTeam })],
      });

    it('forgets a team with its computers', async () => {
      relay.account(both());
      await relay.signIn();

      store.forgetTeam(team);

      expect(store.account()).toEqual(cloud({ teams: [lab], remotes: [host(computer, { teamId: otherTeam })] }));
    });

    it('forgets one computer of one team', async () => {
      relay.account(both());
      await relay.signIn();

      store.forgetComputer(team, computer);

      expect(store.account()).toEqual({
        ...both(),
        remotes: [host(otherComputer), host(computer, { teamId: otherTeam })],
      });
    });

    it('ignores the answer of a read that started before it forgot', async () => {
      relay.account(both());
      await relay.signIn();
      const release = relay.hold('GET /');
      void store.refresh();

      store.forgetTeam(team);
      release();
      await settle();

      expect(store.account()?.teams).toEqual([lab]);
    });

    it('has nothing to forget without an account', () => {
      store.forgetTeam(team);
      store.forgetComputer(team, computer);

      expect(store.account()).toBeNull();
    });
  });
});
