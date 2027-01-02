import { TestBed } from '@angular/core/testing';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import { CloudPlatform, WebCloudPlatform } from '@pi-kit/remote-platform';
import type { RemoteFleetHost } from '@pi-kit/remote-protocol';
import { TeamInvitationStore, type InvitationLanding } from './invitation.store';
import { TeamsRelay } from './teams/teams-relay.testing';

describe('TeamInvitationStore', () => {
  const { team, otherTeam, origin, computer, otherComputer, cloud, host } = TeamsRelay;
  const token = 'i'.repeat(43);
  const key = 'pi-kit.cloud.invitation';
  const wrongLink = { detail: { key: 'cloud.teams.join.wrongLink' } };
  let relay: TeamsRelay;
  let store: InstanceType<typeof TeamInvitationStore>;

  const start = (platform?: Partial<CloudPlatform>): void => {
    relay = new TeamsRelay(platform);
    store = TestBed.inject(TeamInvitationStore);
  };
  const link = (address: string = origin, invite: string = token): string => `${address}/#invite=${invite}`;
  const refusal = (value: string): unknown => {
    try {
      store.review(value);
      return undefined;
    } catch (error) {
      return error;
    }
  };
  const offline = (id: string): RemoteFleetHost => host(id, { connected: false });

  afterEach(() => relay.dispose());

  describe('capture', () => {
    it('remembers the invitation across the visit to the sign-in provider', () => {
      start();
      expect(store.capture(null)).toBeNull();
      expect(store.capture('from=mail&invite=' + token)).toBe(token);
      expect(store.token()).toBe(token);
      expect(sessionStorage.getItem(key)).toBe(token);

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useClass: WebCloudPlatform }] });
      const returned = TestBed.inject(TeamInvitationStore);
      expect(returned.token()).toBeNull();

      expect(returned.capture(null)).toBe(token);

      expect(returned.token()).toBe(token);
    });

    it('rejects malformed invitations from storage and the URL', () => {
      start();
      sessionStorage.setItem(key, 'short');
      expect(store.capture(null)).toBeNull();
      store.capture('invite=' + token);
      expect(store.capture('invite=short')).toBeNull();
      expect(store.token()).toBeNull();
      expect(sessionStorage.getItem(key)).toBeNull();
    });

    it('takes no invitation from an address in the app', () => {
      start(TeamsRelay.phone);

      expect(store.capture('invite=' + token)).toBeNull();

      expect(store.token()).toBeNull();
      expect(sessionStorage.getItem(key)).toBeNull();
    });
  });

  describe('review', () => {
    it.each([
      ['browser', undefined, undefined, token],
      ['mobile', TeamsRelay.phone, { origin, token }, null],
    ])('stores a valid link in the %s session', async (_, platform, mobile, stored) => {
      start(platform);
      expect(refusal(link())).toMatchObject(wrongLink);
      expect(store.token()).toBeNull();
      await relay.signIn(platform ? TeamsRelay.mobile() : undefined);
      store.review(platform ? link() : `  ${link()}\n`);

      expect(store.token()).toBe(token);
      expect(store.mobile()).toEqual(mobile);
      expect(sessionStorage.getItem(key)).toBe(stored);
    });

    it.each([
      ['of another Cloud', link('https://elsewhere.test')],
      ['with an invitation that is none', link(origin, 'short')],
    ])('rejects a link %s', async (_, value) => {
      start();
      await relay.signIn();

      const problem = refusal(value);

      expect(problem).toBeInstanceOf(CloudProblem);
      expect(problem).toMatchObject(wrongLink);
      expect(store.token()).toBeNull();
      expect(sessionStorage.getItem(key)).toBeNull();
    });
  });

  describe('receive and dismiss', () => {
    it('keeps the launch invitation through sign-in to its Cloud and lets go of it', async () => {
      start(TeamsRelay.phone);

      store.receive({ origin, token });
      expect(store.token()).toBe(token);
      expect(store.mobile()).toEqual({ origin, token });

      await relay.signIn(TeamsRelay.mobile());
      expect(store.token()).toBe(token);
      expect(store.mobile()).toEqual({ origin, token });
      store.receive(undefined);
      expect(store.token()).toBeNull();
      expect(store.mobile()).toBeUndefined();
    });

    it.each([
      ['dismissing', () => store.dismiss(), undefined],
      ['joining', () => store.joined(team), { kind: 'computer', team, host: computer }],
    ] as const)('forgets the invitation and keeps the account after %s', async (_, finish, landing) => {
      start();
      relay.account(cloud({ remotes: [] }));
      await relay.signIn();
      relay.account(cloud());
      store.review(link());
      relay.access.requestAccountSwitch();

      expect(await finish()).toEqual(landing);

      expect(store.token()).toBeNull();
      expect(store.mobile()).toBeUndefined();
      expect(sessionStorage.getItem(key)).toBeNull();
      expect(relay.access.switchAccount()).toBe(false);
      expect(store.capture(null)).toBeNull();
    });
  });

  describe('another Cloud and sign-out', () => {
    const elsewhere = 'https://other.example.com';

    it('never offers the invitation of one Cloud to another, and forgets it', async () => {
      start(TeamsRelay.phone);
      store.receive({ origin: elsewhere, token });

      relay.access.activate(TeamsRelay.mobile());

      expect(store.token()).toBeNull();
      expect(store.mobile()).toBeUndefined();

      await TeamsRelay.settle();
      relay.access.terminate();
      await TeamsRelay.settle();

      expect(store.token()).toBeNull();
      expect(store.mobile()).toBeUndefined();
    });

    it.each([
      ['normal sign-out', false, null],
      ['an account switch', true, token],
    ])('keeps the invitation only for an account switch (%s)', async (_, switching, expected) => {
      start();
      await relay.signIn();
      store.capture('invite=' + token);
      if (switching) relay.access.requestAccountSwitch();

      await relay.access.signOut();

      expect(relay.access.connection()).toBeNull();
      expect(store.token()).toBe(expected);
      expect(sessionStorage.getItem(key)).toBe(expected);
    });
  });

  describe('joined', () => {
    const landings: [string, RemoteFleetHost[], InvitationLanding][] = [
      [
        'the one connected computer of several',
        [offline(computer), host(otherComputer)],
        { kind: 'computer', team, host: otherComputer },
      ],
      [
        'the sessions of several connected computers',
        [host(computer), host(otherComputer)],
        { kind: 'sessions', team },
      ],
      [
        'the sessions of several computers that are offline',
        [offline(computer), offline(otherComputer)],
        { kind: 'sessions', team },
      ],
      ['the team when its only computer is offline', [offline(computer)], { kind: 'team', team }],
      [
        'the team when only another team has computers',
        [host(computer, { teamId: otherTeam }), host(otherComputer, { teamId: otherTeam })],
        { kind: 'team', team },
      ],
    ];

    it.each(landings)('lands a browser on %s', async (_, remotes, landing) => {
      start();
      relay.account(cloud({ remotes: [] }));
      await relay.signIn();
      relay.account(cloud({ remotes }));

      await expect(store.joined(team)).resolves.toEqual(landing);

      expect(relay.sent('GET /')).toHaveLength(2);
    });

    it.each([
      ['the sessions when the team has a computer', [host(computer)], { kind: 'sessions', team }],
      ['the sessions when the computers of the team are offline', [offline(computer)], { kind: 'sessions', team }],
      ['the team without computers', [], { kind: 'team', team }],
    ])('lands the app on %s', async (_, remotes, landing) => {
      start(TeamsRelay.phone);
      await relay.signIn(TeamsRelay.mobile());
      relay.account(cloud({ remotes }));

      await expect(store.joined(team)).resolves.toEqual(landing);
    });

    it('lands by the account it has when the relay cannot be reached', async () => {
      start();
      await relay.signIn();
      relay.account(new TypeError('offline'));

      await expect(store.joined(team)).resolves.toEqual({ kind: 'computer', team, host: computer });
    });

    it('lands on the team when there is no account to read', async () => {
      start();
      relay.account(404);
      await relay.signIn();

      await expect(store.joined(team)).resolves.toEqual({ kind: 'team', team });
    });
  });
});
