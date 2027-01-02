import { CloudRoutes } from './cloud-routes';

describe('CloudRoutes', () => {
  const team = 't1';
  const host = 'h1';
  const thread = 's1';

  afterEach(() => window.history.replaceState(null, ''));

  it('addresses the account and the public page about deleting it', () => {
    expect(CloudRoutes.toAccount()).toEqual(['/', 'account']);
    expect(CloudRoutes.toAccountDeletion()).toEqual(['/', 'account', 'delete']);
    expect(CloudRoutes.toAccountDeletion().slice(1).join('/')).toBe(CloudRoutes.accountDeletion);
    expect(CloudRoutes.accountDeletionQuery).toEqual({ delete: 'confirm' });
  });

  it('leaves out a session without its computer, and a computer without its team', () => {
    expect(CloudRoutes.toWorkspace({ team, thread })).toEqual(['/', 'teams', team]);
    expect(CloudRoutes.toWorkspace({ host, thread })).toEqual(['/', 'workspace', 'sessions', thread]);
  });

  it('addresses adding a computer, a setup step and one extension', () => {
    const computer = ['/', 'teams', team, 'computers', host];
    expect(CloudRoutes.toSetup({ team })).toEqual(['/', 'teams', team, 'add-computer']);
    expect(CloudRoutes.toSetup({ team, only: 'skills' })).toEqual(['/', 'teams', team, 'add-computer']);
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
