import { CloudRoutes, type CloudRouteTarget, type CloudSetupTarget } from '@pi-kit/remote-ui';
import { appRoutes } from './app.routes';
import { CloudClient } from './routing/cloud-client.testing';

describe('appRoutes', () => {
  const { team, otherTeam, computer, thread, invitation, accessChanged, cloudAccount, personalAccount } = CloudClient;
  const teamUrl = `/teams/${team}`;
  const computerUrl = `${teamUrl}/computers/${computer}`;
  const lab = { id: otherTeam, name: 'Lab', role: 'owner' as const };
  const destinations: [url: string, page: string, params: Record<string, string>][] = [
    ['/fleet', 'fleet', {}],
    [`/sessions?team=${team}`, 'activity', { team }],
    [teamUrl, 'workspace', { team }],
    [computerUrl, 'workspace', { team, computer }],
    [`${computerUrl}/sessions/${thread}`, 'workspace', { team, computer, session: thread }],
    [`${teamUrl}/settings`, 'settings', { team }],
    [`${teamUrl}/settings/members`, 'settings', { team, tab: 'members' }],
    [`${teamUrl}/add-computer`, 'workspace', { team }],
    [`${computerUrl}/setup`, 'workspace', { team, computer }],
    [`${computerUrl}/setup/models`, 'workspace', { team, computer, step: 'models' }],
    [`${computerUrl}/extend/skills`, 'workspace', { team, computer, only: 'skills' }],
    ['/workspace', 'workspace', {}],
    [`/workspace/sessions/${thread}`, 'workspace', { session: thread }],
    ['/account', 'account', {}],
  ];
  const teamPages = destinations.filter(([url]) => url.startsWith(teamUrl)).map(([url]) => url);
  const wizard = [
    `${teamUrl}/add-computer`,
    `${computerUrl}/setup`,
    `${computerUrl}/setup/models`,
    `${computerUrl}/extend/skills`,
  ];
  const unknown = [
    '/nowhere',
    '/teams',
    `${teamUrl}/settings/billing`,
    `${computerUrl}/setup/where`,
    `${computerUrl}/extend/connect`,
    `${teamUrl}/sessions/${thread}`,
    '/workspace/sessions',
    '/setup',
  ];
  let client: CloudClient;

  beforeEach(() => {
    client = new CloudClient();
  });

  afterEach(() => client.dispose());

  describe('the start page', () => {
    it('sends a visitor who is not signed in to the sign-in page', async () => {
      expect(await client.open('/')).toBe('/sign-in');
      expect(client.access.connection()).toBeNull();
      expect(client.access.error()).toBeNull();
      expect(client.sent('GET /api/remote/auth/session')).toBe(1);
      expect(client.sent('GET /api/remote/cloud')).toBe(0);
    });

    it('sends a signed-in member of a team to the fleet', async () => {
      client.signIn();

      expect(await client.open('/')).toBe('/fleet');
      expect(client.access.connection()?.mode).toBe('browser');
      expect(client.sent('GET /api/remote/auth/session')).toBe(1);
    });

    it.each([
      ['an account without teams', personalAccount()],
      ['a relay without teams', 404],
      ['a relay that cannot say which teams there are', 503],
    ])('sends a signed-in user with %s to the personal workspace', async (_, account) => {
      client.signIn(account);

      expect(await client.open('/')).toBe('/workspace');
    });

    it('explains a denied sign-in on the sign-in page', async () => {
      expect(await client.open('/?signIn=denied')).toBe('/sign-in');
      expect(client.access.error()).toEqual({ key: 'cloud.access.signIn.denied' });
    });

    it('says on the sign-in page that a deleted account cannot sign in while its sign-in account is removed', async () => {
      expect(await client.open('/?signIn=account-deleted')).toBe('/sign-in');
      expect(client.access.error()).toEqual({ key: 'cloud.access.signIn.accountDeleted' });
    });

    it('drops the sign-in result once the user is signed in', async () => {
      client.signIn();

      expect(await client.open('/?signIn=denied')).toBe('/fleet');
      expect(client.access.error()).toBeNull();
    });

    it('holds the invitation of the address while the visitor signs in', async () => {
      expect(await client.open(`/#invite=${invitation}`)).toBe('/sign-in');
      expect(client.invitations.token()).toBe(invitation);
    });

    it('sends a signed-in user with an invitation to it', async () => {
      client.signIn();

      expect(await client.open(`/#invite=${invitation}`)).toBe('/invitation');
      expect(client.invitations.token()).toBe(invitation);
    });

    it('sends a user who returns from the sign-in provider to the invitation held in the tab', async () => {
      sessionStorage.setItem('pi-kit.cloud.invitation', invitation);
      client.signIn();

      expect(await client.open('/')).toBe('/invitation');
    });

    it('takes an invitation that is none as no invitation', async () => {
      client.signIn();

      expect(await client.open('/#invite=short')).toBe('/fleet');
      expect(client.invitations.token()).toBeNull();
    });

    it('sends a user who signed in to delete the account straight to the confirmation, once', async () => {
      sessionStorage.setItem('pi-kit.cloud.account-deletion', '1');
      client.signIn();

      expect(await client.open('/')).toBe('/account?delete=confirm');
      expect(await client.open('/')).toBe('/fleet');
    });

    it('sends a paired device to the personal workspace, whatever it was invited to', async () => {
      client.access.activate(CloudClient.paired());

      expect(await client.open(`/#invite=${invitation}`)).toBe('/workspace');
      expect(client.sent('GET /api/remote/cloud')).toBe(0);
    });
  });

  describe('the start page of the app', () => {
    beforeEach(() => {
      client.dispose();
      client = new CloudClient(CloudClient.phone());
    });

    it('sends a member of one team to the sessions of that team', async () => {
      client.serve(cloudAccount());

      expect(await client.open('/')).toBe(`/sessions?team=${team}`);
      expect(client.access.connection()?.mode).toBe('mobile');
      expect(client.sent('GET /api/remote/auth/session')).toBe(0);
    });

    it('sends a member of several teams to all sessions', async () => {
      client.serve(cloudAccount({ teams: [...cloudAccount().teams, lab] }));

      expect(await client.open('/')).toBe('/sessions');
    });

    it('sends a user without teams to the personal workspace', async () => {
      client.serve(personalAccount());

      expect(await client.open('/')).toBe('/workspace');
    });
  });

  describe('the entry pages', () => {
    it('shows the sign-in page to a visitor and takes up the invitation that was held', async () => {
      sessionStorage.setItem('pi-kit.cloud.invitation', invitation);

      const page = await client.page('/sign-in');

      expect(client.router.url).toBe('/sign-in');
      expect(page.page()).toBe('entry');
      expect(client.invitations.token()).toBe(invitation);
    });

    it('sends a signed-in user from the sign-in page to the fleet', async () => {
      client.signIn();

      expect(await client.open('/sign-in')).toBe('/fleet');
    });

    it('shows the desktop setup page without asking who is signed in', async () => {
      const page = await client.page('/setup/desktop');

      expect(client.router.url).toBe('/setup/desktop');
      expect(page.page()).toBe('entry');
      expect(client.requests).toEqual([]);
    });

    it.each([
      ['a visitor', false],
      ['a signed-in user', true],
    ])('shows the page about deleting an account to %s', async (_who, signedIn) => {
      if (signedIn) client.signIn();

      const page = await client.page('/account/delete');

      expect(client.router.url).toBe('/account/delete');
      expect(page.page()).toBe('entry');
      expect(client.sent('GET /api/remote/auth/session')).toBe(1);
    });

    it('keeps the account page from a paired device, which has no account', async () => {
      client.access.activate(CloudClient.paired());

      expect(await client.open('/account?delete=confirm')).toBe('/workspace');
    });

    it('shows the invitation to a signed-in user who holds one', async () => {
      client.signIn();
      sessionStorage.setItem('pi-kit.cloud.invitation', invitation);

      const page = await client.page('/invitation');

      expect(client.router.url).toBe('/invitation');
      expect(page.page()).toBe('entry');
    });

    it('sends a visitor with an invitation to the sign-in page', async () => {
      sessionStorage.setItem('pi-kit.cloud.invitation', invitation);

      expect(await client.open('/invitation')).toBe('/sign-in');
      expect(client.invitations.token()).toBe(invitation);
    });

    it('sends a user without an invitation from the invitation page to the fleet', async () => {
      client.signIn();

      expect(await client.open('/invitation')).toBe('/fleet');
    });

    it('sends a visitor without an invitation from the invitation page to the sign-in page', async () => {
      expect(await client.open('/invitation')).toBe('/sign-in');
    });

    it('sends a paired device from the invitation page to the personal workspace', async () => {
      client.access.activate(CloudClient.paired());
      sessionStorage.setItem('pi-kit.cloud.invitation', invitation);

      expect(await client.open('/invitation')).toBe('/workspace');
    });
  });

  describe('the pages of a signed-in owner', () => {
    it.each(destinations)('shows %s as the %s page with %o', async (url, name, params) => {
      client.signIn();

      const page = await client.page(url);

      expect(client.router.url).toBe(url);
      expect(page.page()).toBe(name);
      expect(page.params()).toEqual(params);
      expect(client.notices.message()).toBeNull();
    });

    it.each(teamPages)('opens the team of %s', async (url) => {
      client.signIn();

      await client.open(url);

      expect(client.teams.selected()).toBe(team);
      expect(client.teams.team()).toEqual(CloudClient.detail());
      expect(client.sent(`GET /api/remote/cloud/teams/${team}`)).toBe(1);
    });

    it('opens no team for the pages without one', async () => {
      client.signIn();

      await client.open('/fleet');
      await client.open('/workspace');
      await client.open(`/sessions?team=${team}`);

      expect(client.teams.selected()).toBe('');
    });

    it('asks the relay once who is signed in, however many pages are opened', async () => {
      client.signIn();

      await client.open('/fleet');
      await client.open(teamUrl);
      await client.open('/workspace');

      expect(client.sent('GET /api/remote/auth/session')).toBe(1);
    });
  });

  describe('guards', () => {
    it.each(destinations)('send a visitor of %s to the sign-in page', async (url) => {
      expect(await client.open(url)).toBe('/sign-in');
      expect(client.teams.selected()).toBe('');
      expect(client.notices.message()).toBeNull();
    });

    it.each([
      `/teams/${otherTeam}`,
      `/teams/${otherTeam}/computers/${computer}`,
      `/teams/${otherTeam}/computers/${computer}/sessions/${thread}`,
      `/teams/${otherTeam}/settings/members`,
      `/teams/${otherTeam}/add-computer`,
      `/teams/${otherTeam}/computers/${computer}/setup/models`,
    ])('send %s of a team the account does not list to the fleet and say that access changed', async (url) => {
      client.signIn();

      expect(await client.open(url)).toBe('/fleet');
      expect(client.notices.message()).toEqual(accessChanged);
      expect(client.teams.selected()).toBe('');
      expect(client.sent(`GET /api/remote/cloud/teams/${otherTeam}`)).toBe(0);
    });

    it('send a team page of an account without teams to the personal workspace and say that access changed', async () => {
      client.signIn(personalAccount());

      expect(await client.open(teamUrl)).toBe('/workspace');
      expect(client.notices.message()).toEqual(accessChanged);
    });

    it('let a team page through while the relay cannot say which teams there are', async () => {
      client.signIn(new TypeError('offline'));

      expect(await client.open(teamUrl)).toBe(teamUrl);
      expect(client.notices.message()).toBeNull();
      expect(client.teams.selected()).toBe(team);
    });

    it.each(['operator', 'viewer'] as const)(
      'keep the %s of a team out of the setup of its computers',
      async (role) => {
        client.signIn(cloudAccount({ teams: [{ id: team, name: 'Studio', role }] }));

        for (const url of wizard) expect(await client.open(url)).toBe('/fleet');
        expect(client.notices.message()).toBeNull();
      },
    );

    it.each(['operator', 'viewer'] as const)('show the %s of a team its workspace and settings', async (role) => {
      client.signIn(cloudAccount({ teams: [{ id: team, name: 'Studio', role }] }));

      expect(await client.open(computerUrl)).toBe(computerUrl);
      expect(await client.open(`${teamUrl}/settings`)).toBe(`${teamUrl}/settings`);
    });

    it('keep the setup of a computer from an owner of another team only', async () => {
      client.signIn(cloudAccount({ teams: [{ id: team, name: 'Studio', role: 'viewer' }, lab] }));

      expect(await client.open(`${teamUrl}/add-computer`)).toBe('/fleet');
    });

    it.each(['/fleet', '/sessions', `/sessions?team=${team}`])(
      'send %s of an account without teams to the personal workspace',
      async (url) => {
        client.signIn(personalAccount());

        expect(await client.open(url)).toBe('/workspace');
      },
    );

    it.each(unknown)('send a visitor of the unknown address %s to the sign-in page', async (url) => {
      expect(await client.open(url)).toBe('/sign-in');
    });

    it.each(unknown)('send a signed-in user of the unknown address %s home', async (url) => {
      client.signIn();

      expect(await client.open(url)).toBe('/fleet');
    });

    it('leave the workbench of a computer to the relay', async () => {
      client.signIn();

      expect(await client.open(`/workbench/${computer}`)).toBe('/fleet');
      expect(appRoutes.map(({ path }) => path ?? '').filter((path) => path.startsWith('workbench'))).toEqual([]);
      expect(appRoutes.at(-1)).toEqual({ path: '**', redirectTo: '' });
    });
  });

  describe('CloudRoutes', () => {
    const workspaces: [CloudRouteTarget | undefined, string][] = [
      [undefined, '/workspace'],
      [{}, '/workspace'],
      [{ thread }, `/workspace/sessions/${thread}`],
      [{ host: computer }, '/workspace'],
      [{ host: computer, thread }, `/workspace/sessions/${thread}`],
      [{ team }, teamUrl],
      [{ team, thread }, teamUrl],
      [{ team, host: computer }, computerUrl],
      [{ team, host: computer, thread }, `${computerUrl}/sessions/${thread}`],
    ];
    const setups: [CloudSetupTarget, string][] = [
      [{ team }, `${teamUrl}/add-computer`],
      [{ team, step: 'models' }, `${teamUrl}/add-computer`],
      [{ team, only: 'skills' }, `${teamUrl}/add-computer`],
      [{ team, host: computer }, `${computerUrl}/setup`],
      [{ team, host: computer, step: 'models' }, `${computerUrl}/setup/models`],
      [{ team, host: computer, only: 'skills' }, `${computerUrl}/extend/skills`],
      [{ team, host: computer, step: 'models', only: 'skills' }, `${computerUrl}/extend/skills`],
    ];
    const url = (commands: string[]): string => client.router.serializeUrl(client.router.createUrlTree(commands));

    it('builds the commands of the pages without a team', () => {
      expect(CloudRoutes.toFleet()).toEqual(['/', 'fleet']);
      expect(CloudRoutes.toSessions()).toEqual(['/', 'sessions']);
      expect(CloudRoutes.toWorkspace()).toEqual(['/', 'workspace']);
      expect(CloudRoutes.toWorkspace({ thread })).toEqual(['/', 'workspace', 'sessions', thread]);
    });

    it('builds the commands of a team, its computer and its session', () => {
      expect(CloudRoutes.toWorkspace({ team })).toEqual(['/', 'teams', team]);
      expect(CloudRoutes.toWorkspace({ team, host: computer })).toEqual(['/', 'teams', team, 'computers', computer]);
      expect(CloudRoutes.toWorkspace({ team, host: computer, thread })).toEqual([
        '/',
        'teams',
        team,
        'computers',
        computer,
        'sessions',
        thread,
      ]);
    });

    it('builds the commands of the settings and the setup of a computer', () => {
      expect(CloudRoutes.toSettings(team)).toEqual(['/', 'teams', team, 'settings']);
      expect(CloudRoutes.toSettings(team, 'members')).toEqual(['/', 'teams', team, 'settings', 'members']);
      expect(CloudRoutes.toSetup({ team })).toEqual(['/', 'teams', team, 'add-computer']);
      expect(CloudRoutes.toSetup({ team, host: computer })).toEqual([
        '/',
        'teams',
        team,
        'computers',
        computer,
        'setup',
      ]);
      expect(CloudRoutes.toSetup({ team, host: computer, step: 'models' })).toEqual([
        '/',
        'teams',
        team,
        'computers',
        computer,
        'setup',
        'models',
      ]);
      expect(CloudRoutes.toSetup({ team, host: computer, only: 'skills' })).toEqual([
        '/',
        'teams',
        team,
        'computers',
        computer,
        'extend',
        'skills',
      ]);
    });

    it.each(workspaces)('addresses the workspace of %o as %s', (target, address) => {
      expect(url(CloudRoutes.toWorkspace(target))).toBe(address);
    });

    it.each(setups)('addresses the setup of %o as %s', (target, address) => {
      expect(url(CloudRoutes.toSetup(target))).toBe(address);
    });

    it('addresses the fleet, the sessions and the settings', () => {
      expect(url(CloudRoutes.toFleet())).toBe('/fleet');
      expect(url(CloudRoutes.toSessions())).toBe('/sessions');
      expect(url(CloudRoutes.toSettings(team))).toBe(`${teamUrl}/settings`);
      expect(url(CloudRoutes.toSettings(team, 'usage'))).toBe(`${teamUrl}/settings/usage`);
      expect(url(['/', CloudRoutes.signIn])).toBe('/sign-in');
      expect(url(['/', CloudRoutes.invitation])).toBe('/invitation');
      expect(url(['/', ...CloudRoutes.desktopSetup.split('/')])).toBe('/setup/desktop');
    });

    it('addresses the account, its confirmation and the page about deleting it', () => {
      expect(url(CloudRoutes.toAccount())).toBe('/account');
      expect(
        client.router.serializeUrl(
          client.router.createUrlTree(CloudRoutes.toAccount(), { queryParams: CloudRoutes.accountDeletionQuery }),
        ),
      ).toBe('/account?delete=confirm');
      expect(url(CloudRoutes.toAccountDeletion())).toBe('/' + CloudRoutes.accountDeletion);
    });

    it.each(
      [
        ...workspaces.map(([target]) => CloudRoutes.toWorkspace(target)),
        ...setups.map(([target]) => CloudRoutes.toSetup(target)),
        CloudRoutes.toFleet(),
        CloudRoutes.toSessions(),
        CloudRoutes.toSettings(team),
        CloudRoutes.toSettings(team, 'policy'),
      ].map((commands): [string, string[]] => [commands.slice(1).join('/'), commands]),
    )('takes a signed-in owner to /%s', async (address, commands) => {
      client.signIn();

      await client.router.navigate(commands);

      expect(client.router.url).toBe('/' + address);
    });

    it('reads what a navigation left in the history state', () => {
      const state: unknown = window.history.state;
      window.history.replaceState({ returnTo: '/fleet', step: 2 }, '');

      expect(CloudRoutes.text('returnTo')).toBe('/fleet');
      expect(CloudRoutes.state('step')).toBe(2);
      expect(CloudRoutes.text('step')).toBe('');
      expect(CloudRoutes.text('missing')).toBe('');

      window.history.replaceState(null, '');
      expect(CloudRoutes.state('returnTo')).toBeUndefined();
      window.history.replaceState(state, '');
    });
  });
});
