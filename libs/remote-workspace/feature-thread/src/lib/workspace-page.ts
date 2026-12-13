import { NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { PkIcon, PkNotice, PkViewportMenu } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { RemoteAccessStore } from '@pi-kit/remote-access/api';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import type { RemoteThread, RemoteWorkspaceReceipt } from '@pi-kit/remote-protocol';
import { CloudAccountStore, TeamStore } from '@pi-kit/remote-teams/api';
import {
  CloudCompactLayout,
  CloudConfirmation,
  CloudDialog,
  CloudHeaderPartTemplate,
  CloudNotices,
  CloudRoutes,
  CloudShortcut,
  CloudTextPipe,
  type CloudRouteTarget,
} from '@pi-kit/remote-ui';
import {
  RemoteWorkspaceStore,
  WorkbenchReopen,
  WorkspaceView,
  type ComputerExtension,
} from '@pi-kit/remote-workspace/data';
import { WorkspaceCheckout } from '@pi-kit/remote-workspace/feature-setup';
import { CloudPlatform } from '@pi-kit/remote-platform';
import { CloudSessionsPane } from './cloud-sessions-pane';
import { CloudWorkbench } from './cloud-workbench';
import { NewWorkspaceSession } from './new-workspace-session';
import { WorkspaceApproval } from './workspace-approval';
import { WorkspaceComposer } from './workspace-composer';
import { WorkspaceTranscript } from './workspace-transcript';

type ArchiveTarget = { thread: RemoteThread; archived: boolean };

@Component({
  selector: 'pk-workspace-page',
  host: { style: 'display: contents' },
  templateUrl: './workspace-page.html',
  styleUrl: './workspace-page.css',
  imports: [
    NgTemplateOutlet,
    CloudConfirmation,
    CloudDialog,
    CloudHeaderPartTemplate,
    CloudSessionsPane,
    CloudTextPipe,
    CloudWorkbench,
    NewWorkspaceSession,
    PkIcon,
    PkNotice,
    PkViewportMenu,
    TranslocoPipe,
    WorkspaceApproval,
    WorkspaceCheckout,
    WorkspaceComposer,
    WorkspaceTranscript,
  ],
})
export class WorkspacePage {
  private readonly router = inject(Router);
  private readonly language = inject(Language);
  private readonly notices = inject(CloudNotices);
  private readonly access = inject(RemoteAccessStore);
  protected readonly accounts = inject(CloudAccountStore);
  protected readonly teams = inject(TeamStore);
  protected readonly workspace = inject(RemoteWorkspaceStore);
  protected readonly reopen = inject(WorkbenchReopen);
  protected readonly native = inject(CloudPlatform).native;
  protected readonly compact = inject(CloudCompactLayout).compact;

  readonly team = input<string>();
  readonly computer = input<string>();
  readonly session = input<string>();

  protected readonly scopedTeam = computed(() => {
    const team = this.teams.team();
    return team && team.id === this.team() ? team : null;
  });
  protected readonly host = computed(() => {
    if (this.team()) return this.scopedTeam()?.remotes.length ? (this.computer() ?? '') : '';
    const personal =
      this.access.connection()?.mode === 'paired' ||
      this.accounts.availability() === 'personal-only' ||
      !!this.accounts.account()?.personal;
    return personal ? 'personal' : '';
  });
  protected readonly thread = this.workspace.thread;
  protected readonly transcript = this.workspace.transcript;
  protected readonly commandPending = this.workspace.commandPending;
  protected readonly threadError = computed(() => this.workspace.commandError() || this.workspace.transcriptError());
  protected readonly mobileOrigin = computed(() => {
    const connection = this.access.connection();
    return connection?.mode === 'mobile' ? connection.origin : '';
  });
  protected readonly workbench = computed(() => {
    const overview = this.workspace.overview();
    return this.access.connection()?.mode !== 'paired' && overview?.state === 'online' && !!overview.canOpenWorkbench;
  });

  protected readonly view = inject(WorkspaceView);
  protected readonly focused = this.view.focused;
  protected readonly focusKeys = CloudShortcut.focus.label();
  protected readonly threadQuery = this.view.sessionQuery;
  protected readonly newSession = signal(false);
  protected readonly remoteActions = signal(false);
  protected readonly newSessionProject = signal('');
  protected readonly checkoutOpen = signal<'clone' | 'add' | null>(null);
  protected readonly showArchived = this.view.showArchived;
  protected readonly archiveTarget = signal<ArchiveTarget | null>(null);
  protected readonly archiveProblem = signal<CloudMessage | null>(null);
  protected readonly archiveBusy = signal(false);
  private readonly threadTitleHint = signal<{ id: string; title: string } | null>(null);
  private readonly workspaceComposer = viewChild<WorkspaceComposer>('workspaceComposer');
  private verifying = '';

  protected readonly readOnlyReason = computed(() => {
    if (this.scopedTeam()?.role === 'viewer') return this.language.t('cloud.workspace.transcript.readOnly.viewer');
    const overview = this.workspace.overview();
    if (overview?.state === 'online' && overview.canControl === false)
      return this.language.t('cloud.workspace.transcript.readOnly.computer');
    return '';
  });
  /** Freehand and ACP threads stay readable, stoppable and archivable; approvals still work, prompts do not. */
  protected readonly localEngineReason = computed(() => {
    const engine = this.workspace.localEngine();
    if (!engine) return '';
    return this.language.t(
      engine === 'acp'
        ? 'cloud.workspace.transcript.localEngine.acp'
        : 'cloud.workspace.transcript.localEngine.freehand',
    );
  });
  protected readonly workspaceSetup = computed(() => {
    const overview = this.workspace.overview();
    return overview?.state === 'online' ? overview.workspace : undefined;
  });
  protected readonly workspaceProjects = computed(() => this.workspaceSetup()?.projects);
  protected readonly canArchiveSessions = computed(() => {
    const overview = this.workspace.overview();
    return overview?.state === 'online' && !!overview.archivedThreads && !this.readOnlyReason();
  });
  protected readonly canCloneRepository = computed(
    () =>
      this.scopedTeam()?.role === 'owner' &&
      this.workspaceSetup()?.cloneProjects !== undefined &&
      !this.readOnlyReason(),
  );
  protected readonly canAddProject = computed(
    () => !!this.workspaceSetup()?.canAddProjects && this.canCloneRepository(),
  );
  protected readonly canConfigureWorkspace = computed(
    () => this.scopedTeam()?.role === 'owner' && !!this.workspaceSetup()?.canConfigure && !this.readOnlyReason(),
  );
  protected readonly canStartSession = computed(() => {
    const role = this.scopedTeam()?.role;
    return !!this.workspaceProjects()?.length && (role === 'owner' || role === 'operator') && !this.readOnlyReason();
  });
  protected readonly removableRemote = computed(() => {
    const team = this.scopedTeam();
    if (team?.role !== 'owner') return null;
    const remote = team.remotes.find(({ id }) => id === this.host());
    return remote ? { teamId: team.id, id: remote.id, name: remote.name } : null;
  });
  protected readonly activeRemoteName = computed(
    () =>
      this.scopedTeam()?.remotes.find(({ id }) => id === this.host())?.name ??
      this.language.t('cloud.common.personalComputer'),
  );
  protected readonly threadTitle = computed(() => {
    const overview = this.workspace.overview();
    const id = this.thread();
    const live =
      overview?.state === 'online'
        ? [...overview.threads, ...(overview.archivedThreads ?? [])].find((thread) => thread.id === id)?.title
        : undefined;
    const hint = this.threadTitleHint();
    return live ?? (hint?.id === id ? hint.title : '');
  });
  protected readonly sessionEmptyMessage = computed(() => {
    if (this.canStartSession()) return this.language.t('cloud.workspace.sessions.empty.start');
    const projects = this.workspaceProjects();
    if (!projects) return this.language.t('cloud.workspace.sessions.empty.local');
    if (projects.length) return this.language.t('cloud.workspace.sessions.empty.remoteControl');
    if (this.canCloneRepository() && this.workspaceSetup()?.cloneProjects?.length)
      return this.language.t('cloud.workspace.sessions.empty.clone');
    if (this.canAddProject()) return this.language.t('cloud.workspace.sessions.empty.addProject');
    return this.language.t('cloud.workspace.sessions.empty.askOwner');
  });
  protected readonly original = computed(() => {
    const origin = this.workspace.transcript()?.transferOrigin;
    const team = this.scopedTeam();
    if (!origin || !team || !team.remotes.some(({ id }) => id === origin.host)) return null;
    return { team: team.id, host: origin.host, thread: origin.thread };
  });

  constructor() {
    effect(() => this.view.offerFocus(this.host(), this.compact()));
    inject(DestroyRef).onDestroy(() => this.view.offerFocus('', false));
    effect(() => {
      const team = this.team();
      const computer = this.computer();
      const session = this.session() ?? '';
      const detail = this.scopedTeam();
      const host = this.host();
      const watch = !this.workbench();
      untracked(() => this.follow(team, computer, session, detail?.remotes ?? null, host, watch));
    });
    effect(() => {
      const overview = this.workspace.overview();
      if (overview?.state !== 'online' || overview.threads.length !== 1 || this.session()) return;
      if (CloudRoutes.state('firstSession') !== true || this.workspace.host() !== this.host()) return;
      const [only] = overview.threads;
      untracked(() => this.go({ thread: only.id }, { replaceUrl: true }));
    });
  }

  private follow(
    team: string | undefined,
    computer: string | undefined,
    session: string,
    remotes: readonly { id: string }[] | null,
    host: string,
    watch: boolean,
  ): void {
    if (team && !remotes) return;
    if (team && remotes && !computer) {
      if (remotes.length) this.go({ host: remotes[0].id }, { replaceUrl: true, state: window.history.state });
      else {
        this.workspace.disconnect();
        this.view.enter('', '');
      }
      return;
    }
    if (team && computer && remotes && !remotes.some(({ id }) => id === computer)) {
      void this.verify(team, computer);
      return;
    }
    if (this.workspace.host() !== host) this.leaveComputer();
    this.view.enter(host, session);
    this.workspace.openComputer(host);
    if (this.workspace.thread() !== session) {
      const title = CloudRoutes.text('title');
      this.threadTitleHint.set(session && title ? { id: session, title } : null);
    }
    this.workspace.selectThread(session, watch);
  }

  private async verify(team: string, computer: string): Promise<void> {
    const key = team + '/' + computer;
    if (this.verifying === key) return;
    this.verifying = key;
    const followed = this.workspace.host() === computer;
    try {
      if (!followed) await this.teams.refresh();
    } finally {
      this.verifying = '';
    }
    if (this.team() !== team || this.computer() !== computer) return;
    if (this.scopedTeam()?.remotes.some(({ id }) => id === computer)) return;
    if (followed) {
      void this.router.navigate(CloudRoutes.toWorkspace({ team }), { replaceUrl: true });
      return;
    }
    await this.router.navigate(CloudRoutes.toFleet(), { replaceUrl: true });
    this.notices.show({ key: 'cloud.workspace.shell.computerGone' });
  }

  private leaveComputer(): void {
    this.newSession.set(false);
    this.checkoutOpen.set(null);
    this.archiveTarget.set(null);
    this.remoteActions.set(false);
  }

  private go(target: CloudRouteTarget, extras: { replaceUrl?: boolean; state?: Record<string, unknown> } = {}): void {
    void this.router.navigate(
      CloudRoutes.toWorkspace({ team: this.team(), host: this.team() ? this.host() : undefined, ...target }),
      extras,
    );
  }

  protected open(target: CloudRouteTarget): void {
    void this.router.navigate(CloudRoutes.toWorkspace(target));
  }

  protected switchHost(event: Event): void {
    if (event.target instanceof HTMLSelectElement) this.go({ host: event.target.value });
  }

  protected pickThread(id: string, title?: string): void {
    this.go({ thread: id }, title ? { state: { title } } : {});
  }

  protected sessionCreated(receipt: RemoteWorkspaceReceipt): void {
    this.newSession.set(false);
    this.showArchived.set(false);
    this.threadQuery.set('');
    this.pickThread(receipt.thread, receipt.title);
  }

  protected openAddProject(): void {
    this.newSession.set(false);
    this.checkoutOpen.set('add');
  }

  protected openNewSession(project = ''): void {
    this.checkoutOpen.set(null);
    this.newSessionProject.set(project);
    this.newSession.set(true);
  }

  protected startRemoteSetup(): void {
    const team = this.scopedTeam();
    if (team?.role === 'owner') this.setUp(team.id);
  }

  protected extendComputer(only: ComputerExtension): void {
    const team = this.scopedTeam();
    if (team && this.host()) this.setUp(team.id, this.host(), only);
  }

  private setUp(team: string, host?: string, only?: ComputerExtension): void {
    this.remoteActions.set(false);
    this.newSession.set(false);
    void this.router.navigate(CloudRoutes.toSetup({ team, host, only }), { state: { returnTo: this.router.url } });
  }

  protected requestArchive(target: ArchiveTarget): void {
    if (this.archiveBusy()) return;
    this.archiveProblem.set(null);
    this.archiveTarget.set(target);
  }

  protected async changeArchive(target: ArchiveTarget): Promise<void> {
    if (this.archiveBusy()) return;
    this.archiveBusy.set(true);
    this.archiveProblem.set(null);
    try {
      await this.workspace.archiveSession(target.thread.id, target.archived);
      if (this.archiveTarget() === target) this.archiveTarget.set(null);
      if (target.archived && this.session() === target.thread.id)
        await this.router
          .navigate(CloudRoutes.toWorkspace({ team: this.team(), host: this.team() ? this.host() : undefined }), {
            replaceUrl: true,
          })
          .catch(() => false);
      this.notices.show({
        key: target.archived ? 'cloud.workspace.sessions.archived' : 'cloud.workspace.sessions.restored',
        params: { title: target.thread.title },
      });
    } catch (error) {
      if (this.archiveTarget() === target)
        this.archiveProblem.set(CloudProblem.of(error, 'cloud.workspace.problems.hostUnconfirmed'));
    } finally {
      this.archiveBusy.set(false);
    }
  }

  protected workspaceComposerReady(): void {
    this.workspaceComposer()?.focus();
  }

  protected stop(): void {
    if (!this.readOnlyReason()) void this.workspace.stop();
  }

  protected answer(response: { confirmed: boolean } | { value: string }): void {
    if (!this.readOnlyReason()) void this.workspace.answer(response);
  }

  protected requestRemoval(): void {
    const removable = this.removableRemote();
    this.remoteActions.set(false);
    if (removable) this.teams.requestRemoval(removable);
  }
}
