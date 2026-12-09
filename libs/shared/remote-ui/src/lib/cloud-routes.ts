export type CloudRouteTarget = { team?: string; host?: string; thread?: string };
export type CloudSetupTarget = { team: string; host?: string; step?: string; only?: string };

export class CloudRoutes {
  static readonly signIn = 'sign-in';
  static readonly invitation = 'invitation';
  static readonly fleet = 'fleet';
  static readonly sessions = 'sessions';
  static readonly workspace = 'workspace';
  static readonly teams = 'teams';
  static readonly computers = 'computers';
  static readonly settings = 'settings';
  static readonly addComputer = 'add-computer';
  static readonly setup = 'setup';
  static readonly extend = 'extend';
  static readonly desktopSetup = 'setup/desktop';
  static readonly account = 'account';
  static readonly accountDeletion = 'account/delete';
  static readonly accountDeletionQuery: Readonly<Record<string, string>> = { delete: 'confirm' };
  static readonly settingsTabs: readonly string[] = ['remotes', 'members', 'policy', 'runners', 'general', 'usage'];
  static readonly setupSteps: readonly string[] = ['connect', 'models', 'project', 'start'];
  static readonly extensions: readonly string[] = ['models', 'project', 'skills'];

  static toFleet(): string[] {
    return ['/', this.fleet];
  }

  static toAccount(): string[] {
    return ['/', this.account];
  }

  static toAccountDeletion(): string[] {
    return ['/', this.account, 'delete'];
  }

  static toSessions(): string[] {
    return ['/', this.sessions];
  }

  static toWorkspace({ team, host, thread }: CloudRouteTarget = {}): string[] {
    const base = team ? ['/', this.teams, team] : ['/', this.workspace];
    const computer = team && host ? [this.computers, host] : [];
    return [...base, ...computer, ...(thread && (host || !team) ? [this.sessions, thread] : [])];
  }

  static toSettings(team: string, tab = ''): string[] {
    return ['/', this.teams, team, this.settings, ...(tab ? [tab] : [])];
  }

  static toSetup({ team, host, step, only }: CloudSetupTarget): string[] {
    if (!host) return ['/', this.teams, team, this.addComputer];
    const base = ['/', this.teams, team, this.computers, host];
    return only ? [...base, this.extend, only] : [...base, this.setup, ...(step ? [step] : [])];
  }

  static state(key: string): unknown {
    const state: unknown = window.history.state;
    return state && typeof state === 'object' ? Reflect.get(state, key) : undefined;
  }

  static text(key: string): string {
    const value = this.state(key);
    return typeof value === 'string' ? value : '';
  }
}
