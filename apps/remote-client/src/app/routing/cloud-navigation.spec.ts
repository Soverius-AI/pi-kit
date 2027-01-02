import { TestBed } from '@angular/core/testing';
import type { CloudPlatform } from '@pi-kit/remote-platform';
import { WorkspaceView } from '@pi-kit/remote-workspace/data';
import { CloudClient } from './cloud-client.testing';
import { CloudNavigation } from './cloud-navigation';

describe('CloudNavigation', () => {
  const { team, otherTeam, computer, thread, accessChanged, cloudAccount, personalAccount, settle } = CloudClient;
  const teamUrl = `/teams/${team}`;
  const computerUrl = `${teamUrl}/computers/${computer}`;
  const lab = { id: otherTeam, name: 'Lab', role: 'owner' as const };
  let client: CloudClient;
  let navigation: CloudNavigation;
  let view: WorkspaceView;

  const start = (platform?: Partial<CloudPlatform>): void => {
    client = new CloudClient(platform);
    navigation = TestBed.inject(CloudNavigation);
    view = TestBed.inject(WorkspaceView);
    navigation.start();
  };
  const signedIn = async (url: string, account = cloudAccount()) => {
    start();
    client.signIn(account);
    await client.open(url);
  };
  const bothTeams = () => cloudAccount({ teams: [...cloudAccount().teams, lab] });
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

    it.each([
      [teamUrl, false, '/sign-in', 'entry'],
      [`/teams/${otherTeam}/settings`, true, '/fleet', 'fleet'],
    ] as const)('reports the place after %s redirects', async (url, member, destination, page) => {
      start();
      if (member) client.signIn();
      expect(await client.open(url)).toBe(destination);
      expect(navigation.place()).toEqual({ page, team: '' });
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
  });

  describe('notices', () => {
    it.each([
      ['/workspace', '/workspace'],
      ['/nowhere', '/fleet'],
    ])('keeps the guard notice until navigating to %s', async (url, destination) => {
      await signedIn(`/teams/${otherTeam}`);
      expect(client.router.url).toBe('/fleet');
      expect(client.notices.message()).toEqual(accessChanged);
      expect(await client.open(url)).toBe(destination);
      expect(client.notices.message()).toBeNull();
    });
  });

  describe('the connection', () => {
    it('goes to the sign-in page when the user signs out', async () => {
      await signedIn(teamUrl);

      expect(await go(() => client.access.terminate())).toBe('/sign-in');

      expect(navigation.place()).toEqual({ page: 'entry', team: '' });
      expect(client.teams.selected()).toBe('');
    });

    it.each([['the session expires', () => client.access.expireSession(client.access.connection()!)]] as const)(
      'goes to sign-in when %s',
      async (_, expire) => {
        await signedIn('/fleet');
        await expire();
        await settle();
        expect(client.router.url).toBe('/sign-in');
        expect(client.access.expired()).toBe(true);
      },
    );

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
      await signedIn(`${teamUrl}/settings`);

      await vi.advanceTimersByTimeAsync(20_000);
      await settle();

      expect(client.router.url).toBe(`${teamUrl}/settings`);
    });
  });

  describe('the team in the address', () => {
    it('leaves a team the account stops listing for the fleet and says that access changed', async () => {
      await signedIn(`${computerUrl}/sessions/${thread}`, bothTeams());
      client.serve(cloudAccount({ teams: [lab], remotes: [] }));

      await vi.advanceTimersByTimeAsync(5000);
      await settle();

      expect(client.router.url).toBe('/fleet');
      expect(client.notices.message()).toEqual(accessChanged);
      expect(client.teams.selected()).toBe('');
      expect(navigation.place()).toEqual({ page: 'fleet', team: '' });
    });

    it('leaves a team this person deleted for the fleet without saying that access changed', async () => {
      await signedIn(`${teamUrl}/settings`, bothTeams());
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
      await signedIn(`${teamUrl}/settings`);
      client.serve(personalAccount());

      await client.accounts.reload();
      await settle();

      expect(client.router.url).toBe('/workspace');
      expect(client.notices.message()).toEqual(accessChanged);
    });

    it.each([
      { name: 'team still listed', url: teamUrl, account: bothTeams() },
      { name: 'relay offline', url: teamUrl, account: new TypeError('offline') },
      { name: 'personal page', url: '/workspace', account: personalAccount() },
    ])('keeps the page without a notice on reload ($name)', async ({ url, account }) => {
      await signedIn(url);
      client.serve(account);
      await client.accounts.reload();
      await settle();
      expect(client.router.url).toBe(url);
      expect(client.notices.message()).toBeNull();
    });
  });

  describe('open', () => {
    it('opens the fleet and the sessions', async () => {
      await signedIn(teamUrl);

      expect(await go(() => navigation.open('fleet'))).toBe('/fleet');
      expect(await go(() => navigation.open('activity'))).toBe('/sessions');
    });

    it.each([
      ['open session', teamUrl, '/fleet', computer, thread, `${computerUrl}/sessions/${thread}`],
      ['followed computer', teamUrl, '/sessions', computer, '', computerUrl],
      ['no computer', `${teamUrl}/settings`, '/fleet', '', '', teamUrl],
      ['personal computer', teamUrl, '/fleet', 'personal', thread, teamUrl],
    ])('opens the selected workspace with %s', async (_, selected, from, host, session, expected) => {
      await signedIn(selected);
      await client.open(from);
      expect(client.teams.selected()).toBe(team);
      if (host) view.enter(host, session);
      expect(await go(() => navigation.open('workspace'))).toBe(expected);
    });

    it('opens the team of the address before the selected one', async () => {
      await signedIn(`/teams/${otherTeam}/settings`, bothTeams());
      await client.teams.open(team).catch(() => undefined);
      expect(client.teams.selected()).toBe(team);

      expect(await go(() => navigation.open('workspace'))).toBe(`/teams/${otherTeam}`);
    });

    it('opens another team without the computer and session followed in the first one', async () => {
      await signedIn(teamUrl, bothTeams());
      view.enter(computer, thread);
      await client.open(`/teams/${otherTeam}/settings`);

      expect(await go(() => navigation.open('workspace'))).toBe(`/teams/${otherTeam}`);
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
