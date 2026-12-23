import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { ChangeDetectionStrategy, Component, effect, inject, signal, untracked } from '@angular/core';
import type { CarryChanges, RemoveFolder, WorktreeSettings } from '@pi-kit/protocol';
import { PkIcon, PkTip } from '@pi-kit/design-system';
import { ProjectPageStore } from '@pi-kit/settings/data';
import {
  type DefaultsDraft,
  carryOptions,
  carrySummary,
  defaultsDraftOf,
  defaultsPatch,
  removeOptions,
  removeSummary,
  tildePath,
} from '@pi-kit/settings/util';
import { ProjectDialog } from './project-dialog';

/**
 * The “New worktrees” group of a project's Worktrees tab: a two-cell summary of how a worktree thread makes its checkout (the base branch, the prefix
 * and what happens to uncommitted changes; the folder and when it is removed) and the Edit defaults dialog, which edits all of it as one local draft and
 * saves only what changed in one request. A failed save keeps the dialog open with the draft; Cancel, Escape and the backdrop drop the draft.
 */
@Component({
  selector: 'pk-worktree-defaults',
  imports: [PkIcon, PkTip, ProjectDialog, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="pk-group"
      [attr.aria-label]="'settings.projectWorktrees.newWorktrees' | transloco"
      data-testid="project-new-worktrees"
    >
      <header>
        <div>
          <h4>{{ 'settings.projectWorktrees.newWorktrees' | transloco }}</h4>
        </div>
        <button
          type="button"
          class="btn btn-sm btn-outline"
          data-testid="edit-defaults"
          [disabled]="!page.worktree()"
          (click)="edit()"
        >
          <pk-icon name="pencil-small" />
          {{ 'settings.projectWorktrees.editDefaults' | transloco }}
        </button>
      </header>
      @if (page.worktree(); as wt) {
        <div class="pk-wt-summary" data-testid="worktree-summary">
          <div>
            <span class="pk-tile" aria-hidden="true"><pk-icon name="git-branch" /></span>
            <div class="lines">
              <span data-testid="summary-branch"
                >{{ 'settings.projectWorktrees.branchFrom' | transloco }}
                <bdi class="mono">{{ baseName(wt) }}</bdi></span
              >
              <span class="sub" data-testid="summary-branch-rule">
                @if (wt.branchMode === 'named') {
                  {{ 'settings.projectWorktrees.prefix' | transloco }} <bdi class="mono">{{ wt.branchPrefix }}</bdi>
                } @else {
                  {{ 'settings.projectWorktrees.detachedBranchLater' | transloco }}
                }
                · {{ carry(wt.carryChanges) }}
              </span>
            </div>
          </div>
          <div>
            <span class="pk-tile" aria-hidden="true"><pk-icon name="folder" /></span>
            <div class="lines">
              <bdi class="mono" dir="ltr" data-testid="summary-folder" [pkTip]="wt.root ?? wt.defaultRoot">{{
                path(wt.root ?? wt.defaultRoot)
              }}</bdi>
              <span class="sub" data-testid="summary-remove">{{ remove(wt.removeFolder) }}</span>
            </div>
          </div>
        </div>
      }
    </section>

    @if (draft(); as draft) {
      @if (page.worktree(); as wt) {
        <pk-project-dialog
          [title]="'settings.projectWorktrees.worktreeDefaults' | transloco"
          [description]="
            'settings.projectWorktrees.appliesOnlyToNewWorktreesIn'
              | transloco: { value1: page.workspace()?.name ?? '' }
          "
          testId="worktree-defaults-dialog"
          [busy]="saving()"
          (closed)="cancel()"
        >
          <form
            id="worktree-defaults-form"
            class="pk-form"
            data-testid="defaults-form"
            (submit)="$event.preventDefault(); save()"
          >
            <label for="wt-root">{{ 'settings.projectWorktrees.folder' | transloco }}</label>
            <input
              [disabled]="saving()"
              id="wt-root"
              class="input input-sm mono"
              dir="ltr"
              type="text"
              spellcheck="false"
              autocomplete="off"
              cdkFocusInitial
              data-testid="project-root"
              [placeholder]="path(wt.defaultRoot)"
              [value]="draft.root"
              (input)="set({ root: $any($event.target).value })"
            />
            <div class="hint">{{ 'settings.projectWorktrees.eachNewWorktreeGetsItsOwnSubfolder' | transloco }}</div>

            <label for="wt-base">{{ 'settings.projectWorktrees.baseBranch' | transloco }}</label>
            <select
              [disabled]="saving()"
              id="wt-base"
              class="select select-sm mono"
              data-testid="project-base"
              (change)="set({ base: $any($event.target).value })"
            >
              @for (option of page.baseOptions(); track option.value) {
                <option [value]="option.value" [selected]="option.value === draft.base">{{ option.label }}</option>
              }
            </select>

            <label for="wt-branch">{{ 'settings.projectWorktrees.newBranches' | transloco }}</label>
            <select
              [disabled]="saving()"
              id="wt-branch"
              class="select select-sm"
              data-testid="project-branch"
              (change)="set({ branchMode: $any($event.target).value })"
            >
              <option value="named" [selected]="draft.branchMode === 'named'">
                {{ 'settings.projectWorktrees.namedWithAPrefix' | transloco }}
              </option>
              <option value="detached" [selected]="draft.branchMode === 'detached'">
                {{ 'settings.projectWorktrees.detachedCreateABranchLater' | transloco }}
              </option>
            </select>

            @if (draft.branchMode === 'named') {
              <label for="wt-prefix">{{ 'settings.projectWorktrees.branchPrefix' | transloco }}</label>
              <input
                [disabled]="saving()"
                id="wt-prefix"
                class="input input-sm mono"
                dir="ltr"
                type="text"
                spellcheck="false"
                autocomplete="off"
                data-testid="project-prefix"
                [placeholder]="'settings.projectWorktrees.piKit' | transloco"
                [value]="draft.branchPrefix"
                (input)="set({ branchPrefix: $any($event.target).value })"
              />
              <div class="hint">
                {{ 'settings.projectWorktrees.example' | transloco }}
                <bdi class="mono">{{
                  'settings.projectWorktrees.fixLogin' | transloco: { value1: draft.branchPrefix }
                }}</bdi>
              </div>
            }

            <label for="wt-carry">{{ 'settings.projectWorktrees.uncommittedChanges' | transloco }}</label>
            <select
              [disabled]="saving()"
              id="wt-carry"
              class="select select-sm"
              data-testid="project-carry"
              (change)="set({ carryChanges: $any($event.target).value })"
            >
              @for (option of carryOptions; track option.value) {
                <option [value]="option.value" [selected]="draft.carryChanges === option.value">
                  {{ option.label }}
                </option>
              }
            </select>
            <div class="hint">{{ 'settings.projectWorktrees.copyChangesFromTheProjectFolder' | transloco }}</div>

            <label for="wt-remove">{{ 'settings.projectWorktrees.removeWorktree' | transloco }}</label>
            <select
              [disabled]="saving()"
              id="wt-remove"
              class="select select-sm"
              data-testid="project-remove"
              (change)="set({ removeFolder: $any($event.target).value })"
            >
              @for (option of removeOptions; track option.value) {
                <option [value]="option.value" [selected]="draft.removeFolder === option.value">
                  {{ option.label }}
                </option>
              }
            </select>
            <div class="hint">{{ 'settings.projectWorktrees.afterMergeHandoffOrArchive' | transloco }}</div>

            @if (error(); as problem) {
              <div class="hint err" role="alert" data-testid="defaults-error">{{ problem }}</div>
            }
          </form>
          <ng-container foot>
            <span class="ms-auto flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                class="btn btn-sm btn-ghost"
                data-testid="defaults-cancel"
                [disabled]="saving()"
                (click)="cancel()"
              >
                {{ 'settings.projectWorktrees.cancel' | transloco }}
              </button>
              <button
                type="submit"
                form="worktree-defaults-form"
                class="btn btn-sm btn-primary"
                data-testid="defaults-save"
                [disabled]="saving()"
              >
                @if (saving()) {
                  <span class="loading loading-spinner loading-xs" aria-hidden="true"></span>
                }
                {{
                  (saving() ? 'settings.projectWorktrees.saving' : 'settings.projectWorktrees.saveChanges') | transloco
                }}
              </button>
            </span>
          </ng-container>
        </pk-project-dialog>
      }
    }
  `,
})
export class WorktreeDefaults {
  protected readonly i18n = inject(Language);
  protected readonly page = inject(ProjectPageStore);
  protected readonly path = tildePath;
  /** Compare edits with the opening snapshot so a background refresh cannot turn untouched fields into edits. */
  protected readonly draft = signal<(DefaultsDraft & { original: WorktreeSettings }) | undefined>(undefined);
  protected readonly saving = signal(false);
  protected readonly error = signal('');

  constructor() {
    // Another project: a draft of the one before is dropped.
    effect(() => {
      this.page.cwd();
      untracked(() => this.reset());
    });
  }

  protected get carryOptions(): { value: CarryChanges; label: string }[] {
    return carryOptions(this.i18n.t);
  }
  protected get removeOptions(): { value: RemoveFolder; label: string }[] {
    return removeOptions(this.i18n.t);
  }

  protected baseName(wt: WorktreeSettings): string {
    return wt.base ?? this.page.workspace()?.branch ?? this.i18n.t('settings.projects.theCheckedOutBranch');
  }
  protected carry(carry: CarryChanges): string {
    return carrySummary(this.i18n.t, carry);
  }
  protected remove(remove: RemoveFolder): string {
    return removeSummary(this.i18n.t, remove);
  }

  protected edit(): void {
    const wt = this.page.worktree();
    if (!wt) return;
    this.error.set('');
    this.draft.set({ ...defaultsDraftOf(wt), original: wt });
  }

  protected set(part: Partial<DefaultsDraft>): void {
    this.draft.update((draft) => (draft ? { ...draft, ...part } : draft));
    this.error.set('');
  }

  protected cancel(): void {
    if (!this.saving()) this.reset();
  }

  /** One request with the fields that differ; nothing changed closes at once; a failure keeps the draft and says so. */
  protected async save(): Promise<void> {
    const draft = this.draft();
    if (!draft || this.saving()) return;
    const patch = defaultsPatch(draft.original, draft);
    if (Object.keys(patch).length === 0) return this.reset();
    this.saving.set(true);
    this.error.set('');
    try {
      const saved = await this.page.save(patch);
      if (this.draft() !== draft) return;
      if (saved) this.reset();
      else this.error.set(this.i18n.t('settings.projectWorktrees.theChangesWereNotSaved'));
    } finally {
      if (this.draft() === draft) this.saving.set(false);
    }
  }

  private reset(): void {
    this.draft.set(undefined);
    this.saving.set(false);
    this.error.set('');
  }
}
