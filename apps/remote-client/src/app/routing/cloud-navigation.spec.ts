import { TestBed } from '@angular/core/testing';
import type { CloudPlatform } from '@pi-kit/remote-platform';
import { WorkspaceView } from '@pi-kit/remote-workspace/data';
import { CloudClient } from './cloud-client.testing';
import { CloudNavigation, type CloudPlace } from './cloud-navigation';

describe('CloudNavigation', () => {
  const { team, otherTeam, computer, thread, accessChanged, cloudAccount, personalAccount, settle } = CloudClient;
  const teamUrl = `/teams/${team}`;
  const computerUrl = `${teamUrl}/computers/${computer}`;
  const lab = { id: otherTeam, name: 'Lab', role: 'owner' as const };
  const places: [url: string, place: CloudPlace][] = [
    ['/fleet', { page: 'fleet', team: '' }],
    [`/sessions?team=${team}`, { page: 'activity', team: '' }],
    [teamUrl, { page: 'workspace', team }],
    [computerUrl, { page: 'workspace', team }],
    [`${computerUrl}/sessions/${thread}`, { page: 'workspace', team }],
    [`${teamUrl}/settings`, { page: 'settings', team }],
    [`${teamUrl}/settings/members`, { page: 'settings', team }],
    [`${teamUrl}/add-computer`, { page: 'workspace', team }],
    [`${computerUrl}/setup/models`, { page: 'workspace', team }],
    ['/workspace', { page: 'workspace', team: '' }],
    [`/workspace/sessions/${thread}`, { page: 'workspace', team: '' }],
    ['/setup/desktop', { page: 'entry', team: '' }],
  ];
  let client: CloudClient;
  let navigation: CloudNavigation;
  let view: WorkspaceView;

  const start = (platform?: Partial<CloudPlatform>): void => {
    client = new CloudClient(platform);
    navigation = TestBed.inject(CloudNavigation);
    view = TestBed.inject(WorkspaceView);
    navigation.start();
  };
  const go = async (act: () => void): Promise<string> => {
    act();
    await settle();
    return client.router.url;
  };

  afterEach(() => client.dispose());

  describe('place', () => {
    it('is nowhere before the first navigation ends', () => {
      start();

      expect(navigation.place()).toEqual({ page: null, team: '' });
    });

    it.each(places)('reports %s as %o', async (url, place) => {
      start();
      client.signIn();

      expect(await client.open(url)).toBe(url);

      expect(navigation.place()).toEqual(place);
    });

    it('reports the sign-in page a visitor is sent to as an entry page', async () => {
      start();

      expect(await client.open(teamUrl)).toBe('/sign-in');

      expect(navigation.place()).toEqual({ page: 'entry', team: '' });
    });

    it('reports the place a guard redirects to', async () => {
      start();
      client.signIn();

      await client.open(`/teams/${otherTeam}/settings`);

      expect(navigation.place()).toEqual({ page: 'fleet', team: '' });
    });

    it('follows every navigation, also when it is started twice', async () => {
      start();
      navigation.start();
      client.signIn();

      await client.open(teamUrl);
      await client.open('/fleet');
      await client.open(`${teamUrl}/settings/usage`);

      expect(navigation.place()).toEqual({ page: 'settings', team });
    });

    it('reports nothing until it is started', async () => {
      client = new CloudClient();
      navigation = TestBed.inject(CloudNavigation);
      client.signIn();

      await client.open(teamUrl);

      expect(navigation.place()).toEqual({ page: null, team: '' });
    });
  });

  describe('notices', () => {
    it('keeps the notice of a guard through its redirect and clears it with the next navigation', async () => {
      start();
      client.signIn();

      expect(await client.open(`/teams/${otherTeam}`)).toBe('/fleet');
      expect(client.notices.message()).toEqual(accessChanged);

      expect(await client.open('/workspace')).toBe('/workspace');
      expect(client.notices.message()).toBeNull();
    });

    it('clears the notice of a redirect with the redirect that follows it', async () => {
      start();
      client.signIn();
      await client.open(`/teams/${otherTeam}`);

      expect(await client.open('/nowhere')).toBe('/fleet');

      expect(client.notices.message()).toBeNull();
    });

    it('clears a notice that was shown on a page when the user moves on', async () => {
      start();
      client.signIn();
      await client.open('/fleet');
      client.notices.show({ key: 'cloud.teams.computers.removed' });

      await client.open(teamUrl);

      expect(client.notices.message()).toBeNull();
    });
  });

  describe('the connection', () => {
    it('goes to the sign-in page when the user signs out', async () => {
      start();
      client.signIn();
      await client.open(teamUrl);

      expect(await go(() => client.access.terminate())).toBe('/sign-in');

      expect(navigation.place()).toEqual({ page: 'entry', team: '' });
      expect(client.teams.selected()).toBe('');
    });

    it('goes to the sign-in page when the session expires', async () => {
      start();
      client.signIn();
      await client.open('/fleet');

      expect(await go(() => client.access.expireSession(client.access.connection()!))).toBe('/sign-in');

      expect(client.access.expired()).toBe(true);
    });

    it('goes to the sign-in page when the time of the session is up', async () => {
      start();
      client.signIn();
      await client.open('/fleet');

      await vi.advanceTimersByTimeAsync(3_600_000);
      await settle();

      expect(client.router.url).toBe('/sign-in');
      expect(client.access.expired()).toBe(true);
    });

    it('goes home when a connection appears', async () => {
      start();
      expect(await client.open('/')).toBe('/sign-in');
      client.serve(cloudAccount());

      const home = await go(() =>
        client.access.activate({
          mode: 'browser',
          origin: CloudClient.cloud,
          session: { expiresAt: Date.now() + 3_600_000 },
        }),
      );

      expect(home).toBe('/fleet');
      expect(navigation.place()).toEqual({ page: 'fleet', team: '' });
    });

    it('goes to the personal workspace when a device is paired', async () => {
      start();
      await client.open('/sign-in');

      expect(await go(() => client.access.activate(CloudClient.paired()))).toBe('/workspace');
    });

    it('stays where it is while the connection stays the same', async () => {
      start();
      client.signIn();
      await client.open(`${teamUrl}/settings`);

      await vi.advanceTimersByTimeAsync(20_000);
      await settle();

      expect(client.router.url).toBe(`${teamUrl}/settings`);
    });
  });

  describe('the team in the address', () => {
    it('leaves a team the account stops listing for the fleet and says that access changed', async () => {
      start();
      client.signIn(cloudAccount({ teams: [...cloudAccount().teams, lab] }));
      await client.open(`${computerUrl}/sessions/${thread}`);
      client.serve(cloudAccount({ teams: [lab], remotes: [] }));

      await vi.advanceTimersByTimeAsync(5000);
      await settle();

      expect(client.router.url).toBe('/fleet');
      expect(client.notices.message()).toEqual(accessChanged);
      expect(client.teams.selected()).toBe('');
      expect(navigation.place()).toEqual({ page: 'fleet', team: '' });
    });

    it('leaves a team this person deleted for the fleet without saying that access changed', async () => {
      start();
      client.signIn(cloudAccount({ teams: [...cloudAccount().teams, lab] }));
      await client.open(`${teamUrl}/settings`);
      const name = client.teams.team()?.name ?? '';
      client.serve(cloudAccount({ teams: [lab], remotes: [] }));

      await client.teams.deleteTeam(name);
      await settle();

      expect(client.sent(`DELETE /api/remote/cloud/teams/${team}`)).toBe(1);
      expect(client.router.url).toBe('/fleet');
      expect(client.notices.message()).toBeNull();
      expect(navigation.place()).toEqual({ page: 'fleet', team: '' });
    });

    it('leaves the last team of the account for the personal workspace and says that access changed', async () => {
      start();
      client.signIn();
      await client.open(`${teamUrl}/settings`);
      client.serve(personalAccount());

      await client.accounts.reload();
      await settle();

      expect(client.router.url).toBe('/workspace');
      expect(client.notices.message()).toEqual(accessChanged);
    });

    it('stays with a team the account still lists', async () => {
      start();
      client.signIn();
      await client.open(teamUrl);
      client.serve(cloudAccount({ teams: [...cloudAccount().teams, lab] }));

      await client.accounts.reload();
      await settle();

      expect(client.router.url).toBe(teamUrl);
      expect(client.notices.message()).toBeNull();
    });

    it('stays with the team while the relay cannot be reached', async () => {
      start();
      client.signIn();
      await client.open(teamUrl);
      client.serve(new TypeError('offline'));

      await client.accounts.reload();
      await settle();

      expect(client.router.url).toBe(teamUrl);
      expect(client.notices.message()).toBeNull();
    });

    it('leaves a page without a team alone when the account changes', async () => {
      start();
      client.signIn();
      await client.open('/workspace');
      client.serve(personalAccount());

      await client.accounts.reload();
      await settle();

      expect(client.router.url).toBe('/workspace');
      expect(client.notices.message()).toBeNull();
    });
  });

  describe('open', () => {
    const signedIn = async (url: string, account = cloudAccount()): Promise<void> => {
      start();
      client.signIn(account);
      await client.open(url);
    };

    it('opens the fleet and the sessions', async () => {
      await signedIn(teamUrl);

      expect(await go(() => navigation.open('fleet'))).toBe('/fleet');
      expect(await go(() => navigation.open('activity'))).toBe('/sessions');
    });

    it('opens the workspace of the selected team, its followed computer and its open session', async () => {
      await signedIn(teamUrl);
      await client.open('/fleet');
      expect(client.teams.selected()).toBe(team);
      view.enter(computer, thread);

      expect(await go(() => navigation.open('workspace'))).toBe(`${computerUrl}/sessions/${thread}`);
    });

    it('opens the followed computer of the selected team when no session is open', async () => {
      await signedIn(teamUrl);
      await client.open('/sessions');
      view.enter(computer, '');

      expect(await go(() => navigation.open('workspace'))).toBe(computerUrl);
    });

    it('opens the selected team when no computer is followed', async () => {
      await signedIn(`${teamUrl}/settings`);
      await client.open('/fleet');

      expect(await go(() => navigation.open('workspace'))).toBe(teamUrl);
    });

    it('opens the team of the address before the selected one', async () => {
      await signedIn(`/teams/${otherTeam}/settings`, cloudAccount({ teams: [...cloudAccount().teams, lab] }));
      await client.teams.open(team).catch(() => undefined);
      expect(client.teams.selected()).toBe(team);

      expect(await go(() => navigation.open('workspace'))).toBe(`/teams/${otherTeam}`);
    });

    it('opens another team without the computer and session followed in the first one', async () => {
      await signedIn(teamUrl, cloudAccount({ teams: [...cloudAccount().teams, lab] }));
      view.enter(computer, thread);
      await client.open(`/teams/${otherTeam}/settings`);

      expect(await go(() => navigation.open('workspace'))).toBe(`/teams/${otherTeam}`);
    });

    it('opens the team without a computer while the personal computer is followed', async () => {
      await signedIn(teamUrl);
      await client.open('/fleet');
      view.enter('personal', thread);

      expect(await go(() => navigation.open('workspace'))).toBe(teamUrl);
    });

    it('opens the first team of the account when neither a team nor a computer is chosen', async () => {
      await signedIn('/fleet', cloudAccount({ teams: [lab, ...cloudAccount().teams] }));

      expect(await go(() => navigation.open('workspace'))).toBe(`/teams/${otherTeam}`);
    });

    it('opens the personal workspace with its open session when a computer is followed without a team', async () => {
      await signedIn('/fleet');
      view.enter('personal', thread);

      expect(await go(() => navigation.open('workspace'))).toBe(`/workspace/sessions/${thread}`);
    });

    it('opens the personal workspace of an account without teams', async () => {
      await signedIn('/workspace', personalAccount());

      expect(await go(() => navigation.open('workspace'))).toBe('/workspace');
      expect(await go(() => navigation.open('settings'))).toBe('/workspace');
    });

    it('opens the settings of the team in the address, or of the selected team', async () => {
      await signedIn(computerUrl);

      expect(await go(() => navigation.open('settings'))).toBe(`${teamUrl}/settings`);
      await client.open('/fleet');
      expect(await go(() => navigation.open('settings'))).toBe(`${teamUrl}/settings`);
    });

    it('opens a team, and the personal workspace in place of no team', async () => {
      await signedIn('/fleet');

      expect(await go(() => navigation.openTeam(team))).toBe(teamUrl);
      expect(client.teams.selected()).toBe(team);

      expect(await go(() => navigation.openTeam(''))).toBe('/workspace');
      expect(client.teams.selected()).toBe('');
    });

    it('opens the setup of a new computer and remembers where it came from', async () => {
      await signedIn(`${teamUrl}/settings/remotes`);

      expect(await go(() => navigation.setUp(team))).toBe(`${teamUrl}/add-computer`);

      expect(client.router.lastSuccessfulNavigation()?.extras.state).toEqual({
        returnTo: `${teamUrl}/settings/remotes`,
      });
    });
  });
});
