export class ShellPages {
  static readonly links = [
    { page: 'activity', icon: 'comment', name: 'cloud.common.sessions' },
    { page: 'fleet', icon: 'monitor', name: 'cloud.common.fleet' },
    { page: 'workspace', icon: 'sidebar', name: 'cloud.common.workspace' },
  ] as const;
}

export type ShellPage = (typeof ShellPages.links)[number]['page'] | 'settings' | 'account';
