import { Language } from '@pi-kit/i18n';
import { TranslocoPipe } from '@pi-kit/i18n';
import { Component, computed, effect, inject, signal, untracked, DestroyRef } from '@angular/core';
import { AgentsPanel, AcpAgentsPanel } from '@pi-kit/agents/feature-agents';
import { ArtifactsPanel } from '@pi-kit/artifacts/feature-artifacts';
import { cloudWorkbenchHost, peerThreadPane } from '@pi-kit/api';
import { ChatStore, CommandRegistry } from '@pi-kit/chat/api';
import { ChatPage } from '@pi-kit/chat/feature-chat';
import { Palette } from '@pi-kit/chat/feature-composer';
import { DialogHost } from '@pi-kit/chat/feature-composer/dialogs';
import {
  DialogStore,
  EnvironmentsStore,
  IS_MAC,
  PANEL_WIDTH,
  RedactionStore,
  TailnetLinks,
  ThemeStore,
  ThreadEngines,
  UiStore,
  ViewPrefs,
} from '@pi-kit/data-access';
import {
  PkAnsiText,
  PkChangesPill,
  PkDiffTotals,
  PkEmptyState,
  PkIcon,
  PkLightbox,
  PkPixelField,
} from '@pi-kit/design-system';
import { FilesPanel } from '@pi-kit/files/feature-files';
import { OnboardingLaunch } from '@pi-kit/onboarding/data';
import { OnboardingWindow } from '@pi-kit/onboarding/feature-onboarding';
import { ChangesStore } from '@pi-kit/review/api';
import { ChangesPanel, ReviewToolbar, ReviewTray, ReviewView } from '@pi-kit/review/feature-review';
import { SessionPanel } from '@pi-kit/session-tree/feature-tree';
import { CloudSetup, SettingsDialog } from '@pi-kit/settings/feature-settings';
import { TerminalPanel } from '@pi-kit/terminal/feature-terminal';
import {
  LearnStore,
  MachineDirectory,
  ThreadInboxStore,
  ThreadsStore,
  TrustStore,
  WorktreeStore,
} from '@pi-kit/threads/api';
import { SkillReviewDialog } from '@pi-kit/threads/feature-learn';
import {
  EnvironmentProjectPicker,
  OutcomeMenuHost,
  ThreadSidebar,
  ThreadEngineMenu,
  TrustDialog,
} from '@pi-kit/threads/feature-sidebar';
import { WorktreeDialog } from '@pi-kit/threads/feature-worktree';
import { formatCombo } from '@pi-kit/ui';
import { CloudWorkbenchBar } from './cloud-workbench-bar';
import { ToastHost } from './core/toast-host';
import { PanelSwitcher } from './panel-switcher';
import { ShellStore } from './shell.store';

/**
 * The window: the thread sidebar, the header with the panel switcher, the chat page or the review view, the resizable side panel
 * (tree, files, changes, terminal, agents, artifacts), the status bar, and every dialog and overlay. It renders what `ShellStore`,
 * `UiStore` and `ViewPrefs` say and forwards intent; its own code is the panel resize handle and the theme, onboarding and redaction start-up.
 */
import { OpenRoomStore, RoomsStore } from '@pi-kit/rooms/api';
import { RoomView } from '@pi-kit/rooms/feature-room';
@Component({
  selector: 'pk-root',
  imports: [
    RoomView,
    AgentsPanel,
    AcpAgentsPanel,
    ArtifactsPanel,
    ChangesPanel,
    ChatPage,
    CloudWorkbenchBar,
    EnvironmentProjectPicker,
    DialogHost,
    FilesPanel,
    OnboardingWindow,
    OutcomeMenuHost,
    Palette,
    PkAnsiText,
    PkChangesPill,
    PkDiffTotals,
    PanelSwitcher,
    ReviewToolbar,
    ReviewTray,
    ReviewView,
    SessionPanel,
    SettingsDialog,
    CloudSetup,
    SkillReviewDialog,
    TerminalPanel,
    ThreadSidebar,
    ThreadEngineMenu,
    ToastHost,
    PkLightbox,
    TrustDialog,
    WorktreeDialog,
    TranslocoPipe,
    PkEmptyState,
    PkIcon,
    PkPixelField,
  ],
  templateUrl: './app.html',
  host: {
    '(window:pointermove)': 'movePanelResize($event)',
    '(window:pointerup)': 'finishPanelResize($event)',
    '(window:pointercancel)': 'cancelPanelResize()',
    '(window:keydown.escape)': 'cancelPanelResize()',
  },
})
export class App {
  protected readonly i18n = inject(Language);
  private readonly isMac = inject(IS_MAC);
  protected readonly shell = inject(ShellStore);
  protected readonly threadPane =
    peerThreadPane() || (!!cloudWorkbenchHost() && new URLSearchParams(location.search).get('pane') === 'thread');
  private readonly inbox = inject(ThreadInboxStore);
  private readonly environments = inject(EnvironmentsStore);
  protected readonly machines = inject(MachineDirectory);
  protected readonly threads = inject(ThreadsStore);
  protected readonly openRoom = inject(OpenRoomStore);
  private readonly roomDirectory = inject(RoomsStore);
  private readonly roomLink = signal<string | null>(null);
  protected readonly session = inject(ChatStore);
  protected readonly bus = inject(UiStore);
  protected readonly review = inject(ChangesStore);
  protected readonly changes = computed(
    () =>
      this.review.mode() === 'chat' &&
      !!this.threads.selectedId() &&
      !this.threads.selected()?.learning &&
      this.review.files().length > 0,
  );
  protected readonly registry = inject(CommandRegistry);
  protected readonly worktrees = inject(WorktreeStore);
  protected readonly learn = inject(LearnStore);
  protected readonly prefs = inject(ViewPrefs);
  protected readonly panelWidth = PANEL_WIDTH;
  protected readonly panelResizing = signal(false);
  protected readonly nativeBrowser = !!window.piKit?.setBrowserViewport;
  protected readonly iframeMounted = signal(false);
  private panelGrab?: { x: number; width: number; original: number; pointer: number };
  protected readonly dialogs = inject(DialogStore);
  private readonly trust = inject(TrustStore);
  protected readonly browserSuspended = computed(() => !!this.machines.active() || this.overlayOpen());
  protected readonly overlayOpen = computed(
    () =>
      !!(
        this.inbox.opened() ||
        this.environments.picker() ||
        this.bus.settings() ||
        this.bus.palette() ||
        this.bus.onboarding() ||
        this.dialogs.current() ||
        this.trust.prompt() ||
        this.worktrees.open() ||
        (this.learn.open() && this.learn.editing())
      ),
  );
  /** The header's sidebar switch says what a click does and its shortcut as Settings › Keybindings has it. */
  protected readonly sidebarLabel = computed(() =>
    this.i18n.t('shell.app.sidebar', {
      value1: this.prefs.sidebarCollapsed() ? this.i18n.t('shell.app.show') : this.i18n.t('shell.app.hide'),
      value2: formatCombo(this.prefs.combos()['toggle-sidebar'] ?? '', this.isMac),
    }),
  );
  protected readonly engines = inject(ThreadEngines);
  protected readonly newThreadCombo = computed(() => formatCombo(this.prefs.combos()['new-thread'] ?? '', this.isMac));
  protected readonly recent = computed(() =>
    this.threads
      .threads()
      .filter((thread) => !thread.archived)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 4)
      .map((thread) => ({
        id: thread.id,
        label: thread.title || thread.preview || this.i18n.t('shell.app.emptyUntitled'),
        project: this.threads.workspaces().find((workspace) => workspace.cwd === thread.cwd)?.name ?? '',
      })),
  );
  // The theme applies as soon as the shell exists (data-theme on <html>).
  private readonly theme = inject(ThemeStore);
  /** No canvas or pointer listener once a conversation starts, including replay and optimistic sends. */
  protected readonly showPixelField = computed(() => this.theme.theme() === 'pi-omarchy' && this.shell.emptyChat());
  // List refreshes replace summaries; only changing the source may resume a learning workspace.
  private readonly learningSource = computed(() => this.threads.selected()?.learning?.sourceThreadId);

  constructor() {
    const showArtifacts = () => this.bus.setPanel('artifacts');
    if (new URLSearchParams(location.search).get('consolePanel') === 'artifacts') showArtifacts();
    window.addEventListener('pi-kit:show-artifacts', showArtifacts);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('pi-kit:show-artifacts', showArtifacts));
    const readRoomLink = () => this.roomLink.set(new URLSearchParams(location.hash.slice(1)).get('room'));
    readRoomLink();
    window.addEventListener('hashchange', readRoomLink);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('hashchange', readRoomLink));
    effect(() => {
      const id = this.roomLink();
      const entry = id ? this.roomDirectory.entry(id) : undefined;
      if (!entry) return;
      untracked(() => {
        this.threads.select(undefined);
        this.openRoom.open(entry.room);
        const parameters = new URLSearchParams(location.hash.slice(1));
        parameters.delete('room');
        parameters.delete('work');
        history.replaceState(
          null,
          '',
          location.pathname + location.search + (parameters.size ? '#' + parameters.toString() : ''),
        );
        this.roomLink.set(null);
      });
    });
    this.shell.start();
    if (this.threadPane) {
      // Only a thread id can cross this boundary. The connection and its permissions
      // stay fixed for the lifetime of this machine's renderer.
      const select = () => {
        const id = new URLSearchParams(location.hash.slice(1)).get('thread');
        if (id && /^[A-Za-z0-9_-]{1,128}$/.test(id)) this.shell.openThread(id);
      };
      window.addEventListener('hashchange', select);
      inject(DestroyRef).onDestroy(() => window.removeEventListener('hashchange', select));
    }
    this.review.showSummary(true);
    let previewThread: string | undefined;
    effect(() => {
      if (this.nativeBrowser) return;
      const id = this.threads.selectedId() ?? undefined;
      const open = this.bus.panel() === 'artifacts';
      untracked(() => {
        if (id !== previewThread) {
          const hadThread = !!previewThread;
          previewThread = id;
          this.iframeMounted.set(false);
          if (hadThread && open) {
            this.bus.closePanel();
            return;
          }
        }
        if (id && open) this.iframeMounted.set(true);
      });
    });
    effect(() => {
      if (this.threads.selectedId()) untracked(() => this.openRoom.close());
    });
    effect(() => {
      const source = this.learningSource();
      const editing = this.learn.editing();
      if (source && !editing) untracked(() => this.learn.resume(source));
    });
    // A first run, or a pi with no model to talk to: the setup flow opens. Its code is a lazy chunk that loads only then.
    if (!cloudWorkbenchHost()) void inject(OnboardingLaunch).check();
    // The redaction settings (user patterns, folders where the pass is off) for the transcript.
    void inject(RedactionStore).load();
    inject(TailnetLinks).install();
  }

  /** A thread picked in the sidebar: it opens, and on a phone the drawer that held the list closes. */
  protected open(threadId: string, drawer: HTMLInputElement): void {
    if (this.machines.active()) void this.machines.back();
    this.shell.openThread(threadId);
    drawer.checked = false;
  }

  protected startPanelResize(event: PointerEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget as HTMLButtonElement;
    this.panelGrab = {
      x: event.clientX,
      width: window.innerWidth - handle.getBoundingClientRect().right,
      original: this.prefs.panelWidth(),
      pointer: event.pointerId,
    };
    handle.setPointerCapture(event.pointerId);
    handle.focus();
    this.panelResizing.set(true);
  }

  protected movePanelResize(event: PointerEvent): void {
    const grab = this.panelGrab;
    if (!grab || event.pointerId !== grab.pointer) return;
    this.prefs.previewPanelWidth(grab.width + grab.x - event.clientX);
  }

  protected finishPanelResize(event: PointerEvent): void {
    if (!this.panelGrab || event.pointerId !== this.panelGrab.pointer) return;
    this.panelGrab = undefined;
    this.panelResizing.set(false);
    void this.prefs.setPanelWidth(this.prefs.panelWidth());
  }

  protected cancelPanelResize(): void {
    if (!this.panelGrab) return;
    this.prefs.previewPanelWidth(this.panelGrab.original);
    this.panelGrab = undefined;
    this.panelResizing.set(false);
  }

  protected resizePanelKey(event: KeyboardEvent): void {
    const current = this.prefs.panelWidth();
    const next = {
      ArrowLeft: current + PANEL_WIDTH.step,
      ArrowRight: current - PANEL_WIDTH.step,
      Home: PANEL_WIDTH.min,
      End: PANEL_WIDTH.max,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    void this.prefs.setPanelWidth(next);
  }
}
