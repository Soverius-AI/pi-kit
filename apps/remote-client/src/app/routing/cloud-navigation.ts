import { Injectable, Injector, effect, inject, signal, untracked } from '@angular/core';
import {
  NavigationCancel,
  NavigationCancellationCode,
  NavigationEnd,
  NavigationError,
  NavigationStart,
  RouteConfigLoadEnd,
  RouteConfigLoadStart,
  Router,
} from '@angular/router';
import { RemoteAccessStore, type RemoteConnection } from '@pi-kit/remote-access/data';
import { CloudAccountStore, TeamStore } from '@pi-kit/remote-teams/data';
import { CloudNotices, CloudRoutes } from '@pi-kit/remote-ui';
import { WorkspaceView } from '@pi-kit/remote-workspace/data';
import type { ShellPage } from '../shell-pages';

export type CloudPlace = { page: ShellPage | 'entry' | null; team: string };

@Injectable({ providedIn: 'root' })
export class CloudNavigation {
  private static readonly pages: readonly CloudPlace['page'][] = [
    'fleet',
    'activity',
    'workspace',
    'settings',
    'account',
    'entry',
  ];
  private static readonly loadingDelayMs = 150;
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);
  private readonly access = inject(RemoteAccessStore);
  private readonly accounts = inject(CloudAccountStore);
  private readonly teams = inject(TeamStore);
  private readonly view = inject(WorkspaceView);
  private readonly notices = inject(CloudNotices);
  private readonly current = signal<CloudPlace>({ page: null, team: '' });
  readonly place = this.current.asReadonly();
  private readonly pending = signal('');
  readonly loading = this.pending.asReadonly();
  private loadFailed = '';
  private loadTimer?: ReturnType<typeof setTimeout>;
  private redirected = false;
  private started = false;
  private following = false;

  start(): void {
    if (this.started) return;
    this.started = true;
    this.router.events.subscribe((event) => {
      if (event instanceof RouteConfigLoadStart) {
        this.announceLoad(event.route.data?.['loading'], event.route.data?.['loadFailed']);
      } else if (event instanceof RouteConfigLoadEnd || event instanceof NavigationError) {
        this.settleLoad(event instanceof NavigationError);
      } else if (event instanceof NavigationStart) {
        if (!this.redirected) this.notices.clear();
        this.redirected = false;
      } else if (event instanceof NavigationCancel) {
        this.redirected = event.code === NavigationCancellationCode.Redirect;
      } else if (event instanceof NavigationEnd) {
        if (!this.following) this.followSession();
        let route = this.router.routerState.snapshot.root;
        while (route.firstChild) route = route.firstChild;
        const page: unknown = route.data['page'];
        this.current.set({
          page: CloudNavigation.pages.find((known) => known === page) ?? null,
          team: route.paramMap.get('team') ?? '',
        });
      }
    });
    effect(
      () => {
        const team = this.current().team;
        const account = this.accounts.account();
        if (!team || !account || account.teams.some(({ id }) => id === team)) return;
        untracked(() => {
          const deleted = this.accounts.deletedTeams().includes(team);
          void this.router
            .navigate(account.teams.length ? CloudRoutes.toFleet() : CloudRoutes.toWorkspace())
            .then(() => {
              if (!deleted) this.notices.show({ key: 'cloud.workspace.shell.accessChanged' });
            });
        });
      },
      { injector: this.injector },
    );
  }

  open(page: ShellPage): void {
    void this.router.navigate(this.commands(page));
  }

  openTeam(team: string): void {
    if (!team) this.teams.close();
    void this.router.navigate(CloudRoutes.toWorkspace({ team }));
  }

  setUp(team: string): void {
    void this.router.navigate(CloudRoutes.toSetup({ team }), { state: { returnTo: this.router.url } });
  }

  private commands(page: ShellPage): string[] {
    const team = this.current().team || this.teams.selected();
    if (page === 'fleet') return CloudRoutes.toFleet();
    if (page === 'activity') return CloudRoutes.toSessions();
    if (page === 'settings') return team ? CloudRoutes.toSettings(team) : CloudRoutes.toWorkspace();
    if (page === 'account') return CloudRoutes.toAccount();
    const account = this.accounts.account();
    const host = this.view.computer();
    const thread = this.view.session() || undefined;
    if (team) {
      const listed = account?.remotes.some(({ id, teamId }) => id === host && teamId === team);
      return CloudRoutes.toWorkspace(listed ? { team, host, thread } : { team });
    }
    const first = account?.teams[0];
    return host || !first ? CloudRoutes.toWorkspace({ thread }) : CloudRoutes.toWorkspace({ team: first.id });
  }

  private announceLoad(loading: unknown, failed: unknown): void {
    clearTimeout(this.loadTimer);
    this.loadFailed = typeof failed === 'string' ? failed : '';
    if (typeof loading === 'string')
      this.loadTimer = setTimeout(() => this.pending.set(loading), CloudNavigation.loadingDelayMs);
  }

  private settleLoad(failed: boolean): void {
    clearTimeout(this.loadTimer);
    this.pending.set('');
    if (failed && this.loadFailed) this.notices.show({ key: this.loadFailed });
    this.loadFailed = '';
  }

  private followSession(): void {
    this.following = true;
    let known: RemoteConnection | null = this.access.connection();
    effect(
      () => {
        const connection = this.access.connection();
        if (connection === known) return;
        known = connection;
        untracked(() => void this.router.navigateByUrl(connection ? '/' : '/' + CloudRoutes.signIn));
      },
      { injector: this.injector },
    );
  }
}
