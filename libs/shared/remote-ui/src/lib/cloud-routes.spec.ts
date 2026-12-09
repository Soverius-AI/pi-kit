import { CloudRoutes } from './cloud-routes';

describe('CloudRoutes', () => {
  const team = 't1';
  const host = 'h1';
  const thread = 's1';

  afterEach(() => window.history.replaceState(null, ''));

  it('addresses Fleet, Sessions and the personal workspace', () => {
    expect(CloudRoutes.toFleet()).toEqual(['/', 'fleet']);
    expect(CloudRoutes.toSessions()).toEqual(['/', 'sessions']);
    expect(CloudRoutes.toWorkspace()).toEqual(['/', 'workspace']);
    expect(CloudRoutes.toWorkspace({ thread })).toEqual(['/', 'workspace', 'sessions', thread]);
  });

  it('addresses the account and the public page about deleting it', () => {
    expect(CloudRoutes.toAccount()).toEqual(['/', 'account']);
    expect(CloudRoutes.toAccountDeletion()).toEqual(['/', 'account', 'delete']);
    expect(CloudRoutes.toAccountDeletion().slice(1).join('/')).toBe(CloudRoutes.accountDeletion);
    expect(CloudRoutes.accountDeletionQuery).toEqual({ delete: 'confirm' });
  });

  it('addresses a team, its computer and a session on that computer', () => {
    expect(CloudRoutes.toWorkspace({ team })).toEqual(['/', 'teams', team]);
    expect(CloudRoutes.toWorkspace({ team, host })).toEqual(['/', 'teams', team, 'computers', host]);
    expect(CloudRoutes.toWorkspace({ team, host, thread })).toEqual([
      '/',
      'teams',
      team,
      'computers',
      host,
      'sessions',
      thread,
    ]);
  });

  it('leaves out a session without its computer, and a computer without its team', () => {
    expect(CloudRoutes.toWorkspace({ team, thread })).toEqual(['/', 'teams', team]);
    expect(CloudRoutes.toWorkspace({ host, thread })).toEqual(['/', 'workspace', 'sessions', thread]);
  });

  it('addresses team settings and their tabs', () => {
    expect(CloudRoutes.toSettings(team)).toEqual(['/', 'teams', team, 'settings']);
    expect(CloudRoutes.toSettings(team, 'members')).toEqual(['/', 'teams', team, 'settings', 'members']);
  });

  it('addresses adding a computer, a setup step and one extension', () => {
    const computer = ['/', 'teams', team, 'computers', host];
    expect(CloudRoutes.toSetup({ team })).toEqual(['/', 'teams', team, 'add-computer']);
    expect(CloudRoutes.toSetup({ team, step: 'models' })).toEqual(['/', 'teams', team, 'add-computer']);
    expect(CloudRoutes.toSetup({ team, host })).toEqual([...computer, 'setup']);
    expect(CloudRoutes.toSetup({ team, host, step: 'models' })).toEqual([...computer, 'setup', 'models']);
    expect(CloudRoutes.toSetup({ team, host, step: 'models', only: 'skills' })).toEqual([
      ...computer,
      'extend',
      'skills',
    ]);
  });

  it('reads what a navigation carried, and only text as text', () => {
    expect(CloudRoutes.state('title')).toBeUndefined();
    expect(CloudRoutes.text('title')).toBe('');
    window.history.replaceState({ title: 'Fix the build', firstSession: true }, '');
    expect(CloudRoutes.text('title')).toBe('Fix the build');
    expect(CloudRoutes.state('firstSession')).toBe(true);
    expect(CloudRoutes.text('firstSession')).toBe('');
    window.history.replaceState('not an object', '');
    expect(CloudRoutes.state('title')).toBeUndefined();
  });
});
