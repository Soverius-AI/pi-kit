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
    it('remembers the invitation of the address for this tab', () => {
      start();

      expect(store.capture('invite=' + token)).toBe(token);

      expect(store.token()).toBe(token);
      expect(sessionStorage.getItem(key)).toBe(token);
    });

    it('finds the invitation among other parts of the fragment', () => {
      start();

      expect(store.capture('from=mail&invite=' + token)).toBe(token);
    });

    it('reads the remembered invitation back after the visit to the sign-in provider', () => {
      start();
      store.capture('invite=' + token);
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useClass: WebCloudPlatform }] });
      const returned = TestBed.inject(TeamInvitationStore);
      expect(returned.token()).toBeNull();

      expect(returned.capture(null)).toBe(token);

      expect(returned.token()).toBe(token);
    });

    it('has no invitation when none was given or remembered', () => {
      start();

      expect(store.capture(null)).toBeNull();
      expect(store.capture('team=' + team)).toBeNull();

      expect(store.token()).toBeNull();
      expect(sessionStorage.getItem(key)).toBeNull();
    });

    it.each([
      ['is too short', 'short'],
      ['is too long', 'i'.repeat(44)],
      ['has other characters', 'i'.repeat(42) + '!'],
      ['is empty', ''],
    ])('drops an invitation that %s, and the one it remembered', (_, invalid) => {
      start();
      store.capture('invite=' + token);

      expect(store.capture('invite=' + invalid)).toBeNull();

      expect(store.token()).toBeNull();
      expect(sessionStorage.getItem(key)).toBeNull();
    });

    it('ignores what was remembered when it is no invitation', () => {
      start();
      sessionStorage.setItem(key, 'short');

      expect(store.capture(null)).toBeNull();
    });

    it('takes no invitation from an address in the app', () => {
      start(TeamsRelay.phone);

      expect(store.capture('invite=' + token)).toBeNull();

      expect(store.token()).toBeNull();
      expect(sessionStorage.getItem(key)).toBeNull();
    });
  });

  describe('review', () => {
    it('takes the invitation of a link to the Cloud that is signed in', async () => {
      start();
      await relay.signIn();

      store.review(`  ${link()}\n`);

      expect(store.token()).toBe(token);
      expect(store.mobile()).toBeUndefined();
      expect(sessionStorage.getItem(key)).toBe(token);
    });

    it.each([
      ['of another Cloud', link('https://elsewhere.test')],
      ['with an invitation that is none', link(origin, 'short')],
      ['with two invitations', link() + '&invite=' + 'j'.repeat(43)],
      ['to a page of the Cloud', `${origin}/teams#invite=${token}`],
      ['without an invitation', origin + '/'],
      ['that is no address', token],
    ])('rejects a link %s', async (_, value) => {
      start();
      await relay.signIn();

      const problem = refusal(value);

      expect(problem).toBeInstanceOf(CloudProblem);
      expect(problem).toMatchObject(wrongLink);
      expect(store.token()).toBeNull();
      expect(sessionStorage.getItem(key)).toBeNull();
    });

    it('rejects every link while nobody is signed in', () => {
      start();

      expect(refusal(link())).toMatchObject(wrongLink);
      expect(store.token()).toBeNull();
    });

    it('keeps the invitation with its Cloud in the app, and out of the storage of the tab', async () => {
      start(TeamsRelay.phone);
      await relay.signIn(TeamsRelay.mobile());

      store.review(link());

      expect(store.token()).toBe(token);
      expect(store.mobile()).toEqual({ origin, token });
      expect(sessionStorage.getItem(key)).toBeNull();
    });
  });

  describe('receive and dismiss', () => {
    it('takes the invitation the app was opened with, and lets go of it', () => {
      start(TeamsRelay.phone);

      store.receive({ origin, token });
      expect(store.token()).toBe(token);
      expect(store.mobile()).toEqual({ origin, token });

      store.receive(undefined);
      expect(store.token()).toBeNull();
      expect(store.mobile()).toBeUndefined();
    });

    it('forgets the invitation and keeps the account that is signed in', async () => {
      start();
      await relay.signIn();
      store.review(link());
      relay.access.requestAccountSwitch();

      store.dismiss();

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

    it('keeps the invitation of the Cloud that is signed in', async () => {
      start(TeamsRelay.phone);
      store.receive({ origin, token });

      await relay.signIn(TeamsRelay.mobile());

      expect(store.token()).toBe(token);
      expect(store.mobile()).toEqual({ origin, token });
    });

    it('forgets the invitation when the person signs out', async () => {
      start();
      await relay.signIn();
      store.capture('invite=' + token);

      await relay.access.signOut();

      expect(relay.access.connection()).toBeNull();
      expect(store.token()).toBeNull();
      expect(sessionStorage.getItem(key)).toBeNull();
    });

    it('keeps the invitation for the sign-out that switches the account', async () => {
      start();
      await relay.signIn();
      store.capture('invite=' + token);
      relay.access.requestAccountSwitch();

      await relay.access.signOut();

      expect(relay.access.connection()).toBeNull();
      expect(store.token()).toBe(token);
      expect(sessionStorage.getItem(key)).toBe(token);
    });
  });

  describe('joined', () => {
    const landings: [string, RemoteFleetHost[], InvitationLanding][] = [
      ['the only computer when it is connected', [host(computer)], { kind: 'computer', team, host: computer }],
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
      ['the team without computers', [], { kind: 'team', team }],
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

    it('forgets the invitation it joined with and keeps the account', async () => {
      start();
      await relay.signIn();
      store.review(link());
      relay.access.requestAccountSwitch();

      await store.joined(team);

      expect(store.token()).toBeNull();
      expect(sessionStorage.getItem(key)).toBeNull();
      expect(relay.access.switchAccount()).toBe(false);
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
