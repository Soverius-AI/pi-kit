import { TestBed } from '@angular/core/testing';
import { CloudRoutes } from '@pi-kit/remote-ui';
import { CloudNavigation } from './routing/cloud-navigation';
import { appRoutes } from './app.routes';
import { CloudClient } from './routing/cloud-client.testing';

describe('appRoutes', () => {
  const { team, otherTeam, computer, thread, invitation, accessChanged, cloudAccount, personalAccount } = CloudClient;
  const teamUrl = `/teams/${team}`;
  const computerUrl = `${teamUrl}/computers/${computer}`;
  const lab = { id: otherTeam, name: 'Lab', role: 'owner' as const };
  const host = { team, host: computer };
  const destinations: [url: string, page: string, params: Record<string, string>, commands: string[]][] = [
    ['/fleet', 'fleet', {}, CloudRoutes.toFleet()],
    [`/sessions?team=${team}`, 'activity', { team }, CloudRoutes.toSessions()],
    [teamUrl, 'workspace', { team }, CloudRoutes.toWorkspace({ team })],
    [computerUrl, 'workspace', { team, computer }, CloudRoutes.toWorkspace(host)],
    [
      `${computerUrl}/sessions/${thread}`,
      'workspace',
      { team, computer, session: thread },
      CloudRoutes.toWorkspace({ ...host, thread }),
    ],
    [`${teamUrl}/settings`, 'settings', { team }, CloudRoutes.toSettings(team)],
    [`${teamUrl}/settings/members`, 'settings', { team, tab: 'members' }, CloudRoutes.toSettings(team, 'members')],
    [`${teamUrl}/add-computer`, 'workspace', { team }, CloudRoutes.toSetup({ team })],
    [`${computerUrl}/setup`, 'workspace', { team, computer }, CloudRoutes.toSetup(host)],
    [
      `${computerUrl}/setup/models`,
      'workspace',
      { team, computer, step: 'models' },
      CloudRoutes.toSetup({ ...host, step: 'models' }),
    ],
    [
      `${computerUrl}/extend/skills`,
      'workspace',
      { team, computer, only: 'skills' },
      CloudRoutes.toSetup({ ...host, only: 'skills' }),
    ],
    ['/workspace', 'workspace', {}, CloudRoutes.toWorkspace()],
    [`/workspace/sessions/${thread}`, 'workspace', { session: thread }, CloudRoutes.toWorkspace({ thread })],
    ['/account', 'account', {}, CloudRoutes.toAccount()],
  ];
  const wizard = [
    `${teamUrl}/add-computer`,
    `${computerUrl}/setup`,
    `${computerUrl}/setup/models`,
    `${computerUrl}/extend/skills`,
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

    it.each([
      ['denied', 'cloud.access.signIn.denied'],
      ['email-required', 'cloud.access.signIn.emailRequired'],
      ['email-in-use', 'cloud.access.signIn.emailInUse'],
      ['unavailable', 'cloud.access.signIn.unavailable'],
      ['account-deleted', 'cloud.access.signIn.accountDeleted'],
    ])('explains %s on the sign-in page', async (reason, key) => {
      expect(await client.open('/?signIn=' + reason)).toBe('/sign-in');
      expect(client.access.connection()).toBeNull();
      expect(client.access.error()).toEqual({ key });
    });

    it.each(['/sign-in', '/invitation'])('keeps the invitation while routing to %s', async (destination) => {
      if (destination === '/invitation') client.signIn();
      expect(await client.open(`/#invite=${invitation}`)).toBe(destination);
      expect(client.invitations.token()).toBe(invitation);
    });

    it('sends a user who returns from the sign-in provider to the invitation held in the tab', async () => {
      sessionStorage.setItem('pi-kit.cloud.invitation', invitation);
      client.signIn();

      expect(await client.open('/')).toBe('/invitation');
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

    it.each([
      ['one team', cloudAccount(), `/sessions?team=${team}`],
      ['several teams', cloudAccount({ teams: [...cloudAccount().teams, lab] }), '/sessions'],
      ['no teams', personalAccount(), '/workspace'],
    ] as const)('opens the mobile starting page for %s', async (_, account, expected) => {
      client.serve(account);
      expect(await client.open('/')).toBe(expected);
      expect(client.access.connection()?.mode).toBe('mobile');
      expect(client.sent('GET /api/remote/auth/session')).toBe(0);
    });
  });

  describe('the entry pages', () => {
    it.each(['/sign-in', '/invitation'])('opens %s with the held invitation', async (url) => {
      if (url === '/invitation') client.signIn();
      sessionStorage.setItem('pi-kit.cloud.invitation', invitation);
      const page = await client.page(url);
      expect(client.router.url).toBe(url);
      expect(page.page()).toBe('entry');
      expect(client.invitations.token()).toBe(invitation);
    });

    it.each(['/sign-in', '/invitation'])(
      'redirects signed-in users without an invitation from %s to the fleet',
      async (url) => {
        client.signIn();
        expect(await client.open(url)).toBe('/fleet');
      },
    );

    it('shows the desktop setup page without asking who is signed in', async () => {
      const navigation = TestBed.inject(CloudNavigation);
      navigation.start();
      const page = await client.page('/setup/desktop');
      expect(navigation.place()).toEqual({ page: 'entry', team: '' });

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

    it.each(['/account?delete=confirm', '/invitation'])(
      'sends a paired device from %s to its workspace',
      async (url) => {
        client.access.activate(CloudClient.paired());
        if (url === '/invitation') sessionStorage.setItem('pi-kit.cloud.invitation', invitation);
        expect(await client.open(url)).toBe('/workspace');
      },
    );

    it('sends visitors from the invitation to sign-in (held: true)', async () => {
      sessionStorage.setItem('pi-kit.cloud.invitation', invitation);
      expect(await client.open('/invitation')).toBe('/sign-in');
      expect(client.invitations.token()).toBe(invitation);
    });
  });

  describe('the pages of a signed-in owner', () => {
    it.each(destinations)('shows %s as the %s page with %o', async (url, name, params, commands) => {
      client.signIn();
      const navigation = TestBed.inject(CloudNavigation);
      navigation.start();
      const teamPage = url.startsWith(teamUrl);
      const queryParams = name === 'activity' ? { team } : {};
      const target = client.router.serializeUrl(client.router.createUrlTree(commands, { queryParams }));
      expect(target).toBe(url);
      const page = await client.page(target);
      expect(client.router.url).toBe(url);
      expect(page.page()).toBe(name);
      expect(page.params()).toEqual(params);
      expect(navigation.place()).toEqual({ page: name, team: teamPage ? team : '' });
      expect(client.notices.message()).toBeNull();
      if (teamPage) {
        expect(client.teams.selected()).toBe(team);
        expect(client.teams.team()).toEqual(CloudClient.detail());
        expect(client.sent(`GET /api/remote/cloud/teams/${team}`)).toBe(1);
      }
    });

    it('opens no team for the pages without one', async () => {
      client.signIn();

      await client.open('/fleet');
      await client.open('/workspace');
      await client.open(`/sessions?team=${team}`);

      expect(client.teams.selected()).toBe('');
    });
  });

  describe('guards', () => {
    it.each(destinations)('send a visitor of %s to the sign-in page', async (url) => {
      expect(await client.open(url)).toBe('/sign-in');
      expect(client.teams.selected()).toBe('');
      expect(client.notices.message()).toBeNull();
    });

    it.each([`/teams/${otherTeam}`, `/teams/${otherTeam}/settings/members`, `/teams/${otherTeam}/add-computer`])(
      'send %s of a team the account does not list to the fleet and say that access changed',
      async (url) => {
        client.signIn();

        expect(await client.open(url)).toBe('/fleet');
        expect(client.notices.message()).toEqual(accessChanged);
        expect(client.teams.selected()).toBe('');
        expect(client.sent(`GET /api/remote/cloud/teams/${otherTeam}`)).toBe(0);
      },
    );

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

    it.each(['/fleet', '/sessions'])('send %s of an account without teams to the personal workspace', async (url) => {
      client.signIn(personalAccount());

      expect(await client.open(url)).toBe('/workspace');
    });

    // The matcher suite covers malformed paths. Exercise the wildcard redirect in both auth states.
    it.each(['/sign-in', '/fleet'])('redirects an unknown address to %s', async (target) => {
      if (target === '/fleet') client.signIn();
      expect(await client.open('/nowhere')).toBe(target);
    });

    it('leave the workbench of a computer to the relay', async () => {
      client.signIn();

      expect(await client.open(`/workbench/${computer}`)).toBe('/fleet');
      expect(appRoutes.map(({ path }) => path ?? '').filter((path) => path.startsWith('workbench'))).toEqual([]);
      expect(appRoutes.at(-1)).toEqual({ path: '**', redirectTo: '' });
    });
  });
});
