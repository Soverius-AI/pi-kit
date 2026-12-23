import { Language, TranslocoPipe } from '@pi-kit/i18n';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { EnvironmentsStore } from '@pi-kit/data-access';
import { PkIcon, PkSegmented, PkTabPanel, PkTabs, PkTip, type PkSegmentOption } from '@pi-kit/design-system';
import { ProjectPageStore, SettingsStore } from '@pi-kit/settings/data';
import { resourceSummary, startOptions, tildePath, trustChip, trustSourceText } from '@pi-kit/settings/util';
import { OpenWorktrees } from './open-worktrees';
import { ProjectDialog } from './project-dialog';
import { SessionImports } from './session-imports';
import { SetupScripts } from './setup-scripts';
import { WorktreeDefaults } from './worktree-defaults';

/** Milliseconds the page takes to slide out (doc/docs/design-system.md “Motion”: the detail page, 160ms). */
const SLIDE_OUT_MS = 150;

/**
 * A project's page: it slides in over the list under one “Projects” back link (Back, or Esc, slides it out) with the project's name, path, branch and
 * trust, and three tabs. General: the sidebar switch, where new threads start, local branch switching, the permissions (project resources with their review,
 * background agents) and Forget. Worktrees (a git repository only): the defaults of new worktrees as a summary with an Edit defaults dialog, the setup
 * scripts, the open worktrees. Sessions: the imported copies and the Import sessions dialog. A switch or a segment saves at once; the dialogs save on
 * their own button, only what changed, in one request. The environment the settings belong to stays as a quiet line in the corner.
 */
@Component({
  selector: 'pk-project-page',
  imports: [
    OpenWorktrees,
    PkIcon,
    PkSegmented,
    PkTabPanel,
    PkTabs,
    PkTip,
    ProjectDialog,
    SessionImports,
    SetupScripts,
    TranslocoPipe,
    WorktreeDefaults,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (page.workspace(); as workspace) {
      <div class="pk-detail" [class.leaving]="leaving()" data-testid="project-page">
        <div class="pk-project-top">
          <button type="button" class="pk-back" data-testid="project-back" (click)="back()">
            <pk-icon name="chevron-left" />
            {{ 'settings.projectPage.projects' | transloco }}
          </button>
          @if (environments.hasPeers() || environments.context.remote) {
            <span
              class="pk-project-env"
              data-testid="project-environment"
              [attr.aria-label]="'settings.projectPage.environment' | transloco"
              [pkTip]="environments.ownerKind() | transloco"
            >
              <span class="pk-env-dot" [attr.data-status]="environments.status()" aria-hidden="true"></span>
              <span class="name">{{ environmentName() }}</span>
            </span>
          }
        </div>
        <div class="pk-project-heading">
          <h3 #heading tabindex="-1">
            <bdi>{{ workspace.name }}</bdi>
          </h3>
          <div class="meta">
            <bdi class="path" dir="ltr" [pkTip]="workspace.cwd">{{ path(workspace.cwd) }}</bdi>
            @if (workspace.branch) {
              <span class="chip off" data-testid="project-branch-chip" [pkTip]="workspace.branch"
                ><pk-icon name="git-branch" /><bdi>{{ workspace.branch }}</bdi></span
              >
            }
            @if (chip(); as c) {
              <span class="chip" [class]="c.tone" data-testid="project-trust-chip">{{ c.text }}</span>
            }
          </div>
        </div>

        <pk-tabs variant="line" [label]="'settings.projectPage.projectSettings' | transloco" [(value)]="tab">
          <pk-tab-panel value="general" [label]="'settings.projectPage.general' | transloco">
            <div class="pk-project-tab" data-testid="project-general">
              <section
                class="pk-group"
                [attr.aria-label]="'settings.projectPage.project' | transloco"
                data-testid="project-settings"
              >
                <header>
                  <div>
                    <h4 [pkTip]="'settings.projectPage.storedInPiKitSOwnDatabase' | transloco">
                      {{ 'settings.projectPage.project' | transloco }}
                    </h4>
                  </div>
                </header>
                <div class="pk-project-rows">
                  <div class="row">
                    <div class="min-w-0">
                      <div class="lbl" id="lbl-project-shown">
                        {{ 'settings.projectPage.showInSidebar' | transloco }}
                      </div>
                      @if (workspace.hidden) {
                        <div class="hint">
                          {{ 'settings.projectPage.aHiddenProjectStaysKnownTheSidebar' | transloco }}
                        </div>
                      }
                    </div>
                    <div class="ctl ctl-w">
                      <input
                        type="checkbox"
                        class="toggle toggle-primary"
                        aria-labelledby="lbl-project-shown"
                        data-testid="project-shown"
                        [checked]="!workspace.hidden"
                        (change)="page.setShown($any($event.target).checked)"
                      />
                    </div>
                  </div>
                  @if (workspace.worktree; as wt) {
                    @if (wt.git) {
                      <div class="row">
                        <div class="min-w-0">
                          <div
                            class="lbl"
                            id="lbl-project-start"
                            [pkTip]="'settings.projectPage.localWorksInTheFolderOnIts' | transloco"
                          >
                            {{ 'settings.projectPage.startNewThreads' | transloco }}
                          </div>
                        </div>
                        <div class="ctl ctl-w">
                          <pk-segmented
                            labelledBy="lbl-project-start"
                            data-testid="project-start"
                            size="sm"
                            [options]="startSegments"
                            [value]="wt.start"
                            (valueChange)="saveStart($event)"
                          />
                        </div>
                      </div>
                      <div class="row">
                        <div class="min-w-0">
                          <div class="lbl" id="lbl-project-switch">
                            {{ 'settings.projectPage.allowLocalBranchSwitching' | transloco }}
                          </div>
                          <div class="hint">{{ 'settings.projectPage.onlyWhenTheWorkingTreeIsClean' | transloco }}</div>
                        </div>
                        <div class="ctl ctl-w">
                          <input
                            type="checkbox"
                            class="toggle toggle-primary"
                            aria-labelledby="lbl-project-switch"
                            data-testid="project-switch"
                            [checked]="wt.allowBranchSwitch"
                            (change)="page.save({ allowBranchSwitch: $any($event.target).checked })"
                          />
                        </div>
                      </div>
                    } @else {
                      <div class="row" data-testid="project-not-git">
                        <div class="hint">{{ 'settings.projectPage.thisFolderIsNotAGitRepository' | transloco }}</div>
                      </div>
                    }
                  }
                </div>
              </section>

              <section
                class="pk-group"
                [attr.aria-label]="'settings.projectPage.permissions' | transloco"
                data-testid="project-trust"
              >
                <header>
                  <div>
                    <h4>{{ 'settings.projectPage.permissions' | transloco }}</h4>
                  </div>
                </header>
                <div class="pk-project-rows">
                  <div class="row">
                    <div class="min-w-0">
                      <div
                        class="lbl"
                        id="lbl-project-trust"
                        [pkTip]="'settings.projectPage.decisionsAreSavedInPiSTrust' | transloco"
                      >
                        {{ 'settings.projectPage.runProjectResources' | transloco }}
                      </div>
                      <div class="hint" data-testid="project-trust-hint">{{ trustHint() }}</div>
                    </div>
                    <div class="ctl ctl-w">
                      @if (page.trust()?.hasResources) {
                        <button
                          type="button"
                          class="btn btn-sm btn-outline"
                          data-testid="project-review"
                          (click)="store.reviewFolder(workspace.cwd)"
                        >
                          {{ 'settings.projectPage.review' | transloco }}
                        </button>
                      }
                      <input
                        type="checkbox"
                        class="toggle toggle-primary"
                        aria-labelledby="lbl-project-trust"
                        data-testid="project-trusted"
                        [disabled]="!page.trust()?.hasResources"
                        [checked]="page.trust()?.status === 'trusted'"
                        (change)="changeTrust($event, workspace.cwd)"
                      />
                    </div>
                  </div>
                  <div class="row">
                    <div class="min-w-0">
                      <div class="lbl" id="lbl-project-agents">
                        {{ 'settings.projectPage.backgroundAgents' | transloco }}
                      </div>
                      <div class="hint">{{ 'settings.projectPage.backgroundAgentsHint' | transloco }}</div>
                    </div>
                    <div class="ctl ctl-w">
                      <input
                        type="checkbox"
                        class="toggle toggle-primary"
                        aria-labelledby="lbl-project-agents"
                        data-testid="project-agents"
                        [checked]="workspace.agents"
                        (change)="page.setAgents($any($event.target).checked)"
                      />
                    </div>
                  </div>
                </div>
              </section>

              <div>
                <button
                  type="button"
                  class="btn btn-sm btn-ghost text-error"
                  data-testid="forget-project"
                  (click)="page.askForget()"
                >
                  {{ 'settings.projectPage.forgetThisProject' | transloco }}
                </button>
              </div>
            </div>
          </pk-tab-panel>

          @if (workspace.worktree?.git) {
            <pk-tab-panel value="worktrees" [label]="'settings.projectPage.worktrees' | transloco">
              <div class="pk-project-tab" data-testid="project-worktrees">
                <pk-worktree-defaults />
                <pk-setup-scripts />
                <pk-open-worktrees />
              </div>
            </pk-tab-panel>
          }

          <pk-tab-panel value="sessions" [label]="'settings.projectPage.sessions' | transloco">
            <div class="pk-project-tab" data-testid="project-sessions">
              <pk-session-imports [cwd]="workspace.cwd" [active]="tab() === 'sessions'" />
            </div>
          </pk-tab-panel>
        </pk-tabs>

        @if (page.confirming()?.kind === 'forget') {
          <pk-project-dialog
            [title]="'settings.projectPage.forgetTitle' | transloco: { value1: workspace.name }"
            [description]="'settings.projectPage.removesItFromTheSidebarAndThis' | transloco"
            testId="forget-dialog"
            [busy]="forgetting()"
            (closed)="page.cancelConfirm()"
          >
            <ng-container foot>
              <span class="ms-auto flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  class="btn btn-sm btn-ghost"
                  data-testid="forget-cancel"
                  cdkFocusInitial
                  [disabled]="forgetting()"
                  (click)="page.cancelConfirm()"
                >
                  {{ 'settings.projectPage.cancel' | transloco }}
                </button>
                <button
                  type="button"
                  class="btn btn-sm btn-error"
                  data-testid="forget-confirm"
                  [disabled]="forgetting()"
                  (click)="forget()"
                >
                  @if (forgetting()) {
                    <span class="loading loading-spinner loading-xs" aria-hidden="true"></span>
                  }
                  {{ (forgetting() ? 'settings.projectPage.forgetting' : 'settings.projectPage.forget') | transloco }}
                </button>
              </span>
            </ng-container>
          </pk-project-dialog>
        }
      </div>
    } @else {
      <div class="pk-detail" data-testid="project-page-gone">
        <div class="pk-project-top">
          <button type="button" class="pk-back" data-testid="project-back" (click)="back()">
            <pk-icon name="chevron-left" />
            {{ 'settings.projectPage.projects' | transloco }}
          </button>
        </div>
        <p class="muted">{{ 'settings.projectPage.thisProjectIsNotInTheList' | transloco }}</p>
      </div>
    }
  `,
})
export class ProjectPage {
  protected readonly i18n = inject(Language);
  protected readonly store = inject(SettingsStore);
  protected readonly page = inject(ProjectPageStore);
  protected readonly environments = inject(EnvironmentsStore);
  protected readonly tab = signal('general');
  protected readonly leaving = signal(false);
  protected readonly forgetting = signal(false);
  protected readonly path = tildePath;
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  constructor() {
    // The page opens with the focus on its title, so a screen reader starts there and Esc and Tab behave from it.
    afterNextRender(() => this.heading()?.nativeElement.focus({ preventScroll: true }));
    // A project opens on General unless the import notification requested Sessions.
    effect(() => {
      this.page.cwd();
      const initialTab = this.store.initialProjectTab();
      untracked(() => {
        this.tab.set(initialTab);
        this.forgetting.set(false);
      });
    });
  }

  protected environmentName(): string {
    return this.environments.ownerName() ?? this.i18n.t('environments.projects.unknown');
  }

  protected get startSegments(): PkSegmentOption[] {
    return startOptions(this.i18n.t).map((option) => ({ ...option, testId: `project-start-${option.value}` }));
  }

  protected saveStart(value: string | undefined): void {
    const option = startOptions(this.i18n.t).find((item) => item.value === value);
    if (option) void this.page.save({ start: option.value });
  }

  protected chip(): { text: string; tone: string } | undefined {
    return trustChip(this.i18n.t, this.page.trust());
  }

  protected changeTrust(event: Event, cwd: string): void {
    const toggle = event.target as HTMLInputElement;
    if (!toggle.checked) {
      void this.page.setTrusted(false);
      return;
    }
    // Keep the switch off until the user has reviewed and approved this folder.
    toggle.checked = false;
    void this.store.reviewFolder(cwd);
  }

  /** The line under “Run project resources”: what the folder holds, whether it loads, and where the answer came from. */
  protected trustHint(): string {
    const state = this.page.trust();
    if (!state) return this.i18n.t('settings.projectPage.readingWhatThisFolderHolds');
    if (!state.hasResources) return this.i18n.t('settings.projectPage.noProjectResourcesSoThereIsNothing');
    const key =
      state.status === 'trusted'
        ? 'settings.projectPage.resourcesEnabled'
        : state.status === 'untrusted'
          ? 'settings.projectPage.resourcesNotLoaded'
          : 'settings.projectPage.resourcesWaiting';
    const summary = this.i18n.t(key, { value1: resourceSummary(this.i18n.t, state) });
    return state.source === 'none' || state.source === 'saved'
      ? summary
      : summary + ' · ' + trustSourceText(this.i18n.t, state.source);
  }

  protected async forget(): Promise<void> {
    if (this.forgetting()) return;
    this.forgetting.set(true);
    try {
      await this.page.forget();
    } finally {
      this.forgetting.set(false);
    }
  }

  /** Back: the page slides out (160ms) and the list returns; without motion at once. */
  protected back(): void {
    const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return this.store.closeProject();
    this.leaving.set(true);
    setTimeout(() => this.store.closeProject(), SLIDE_OUT_MS);
  }
}
