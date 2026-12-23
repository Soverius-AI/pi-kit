import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { PkIcon, PkIconButton, PkItem, PkTip } from '@pi-kit/design-system';
import { ProjectPageStore } from '@pi-kit/settings/data';
import { type OpenWorktreeRow, aheadText, tildePath } from '@pi-kit/settings/util';
import { ProjectDialog } from './project-dialog';

/**
 * The “Open worktrees” group of a project's Worktrees tab: one row per worktree folder the project has now, with the branch, the thread's title, how
 * far ahead of its base it is, the state of its thread and a “…” that opens the Manage worktree dialog: Hand off to local and Merge back (the thread
 * menu's dialogs, opened in place of this one) and Remove worktree, which asks first and offers to force when git refuses. A thread that runs can do none
 * of these. The rows are read when the page opens and again when a dialog closes; nothing is polled.
 */
@Component({
  selector: 'pk-open-worktrees',
  imports: [PkIcon, PkIconButton, PkItem, PkTip, ProjectDialog, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="pk-group"
      [attr.aria-label]="'settings.openWorktrees.openWorktrees' | transloco"
      data-testid="project-open-worktrees"
    >
      <header>
        <div>
          <h4>
            {{ 'settings.openWorktrees.openWorktrees' | transloco }}
            @if (page.rows().length > 0) {
              <span class="muted" data-testid="worktree-count">{{ page.rows().length }}</span>
            }
          </h4>
        </div>
      </header>
      <div role="list">
        @for (row of page.rows(); track row.threadId) {
          <div
            pkItem
            role="listitem"
            [dimmed]="row.archived"
            [attr.data-testid]="'worktree-' + row.threadId"
            [attr.data-branch]="row.branch"
          >
            <pk-icon name="worktree" tile />
            <ng-container nm>
              <bdi [class.mono]="!row.detached" data-testid="worktree-branch">{{ row.branch }}</bdi>
            </ng-container>
            <ng-container ds>
              <span data-testid="worktree-thread">{{ row.title }}</span>
              @if (ahead(row); as text) {
                <span data-testid="worktree-ahead">· {{ text }}</span>
              }
            </ng-container>
            <ng-container act>
              <span class="chip" [class]="row.state.tone" data-testid="worktree-state">{{ row.state.text }}</span>
              <pk-icon-button
                icon="more"
                [label]="'settings.openWorktrees.manage' | transloco: { value1: row.title }"
                [tip]="'settings.openWorktrees.manageWorktree' | transloco"
                [testId]="'manage-' + row.threadId"
                (click)="page.manage(row.threadId)"
              />
            </ng-container>
          </div>
        } @empty {
          <div class="empty" data-testid="worktrees-empty">
            @if (page.worktreesLoading()) {
              <span
                class="loading loading-dots loading-sm text-primary"
                [attr.aria-label]="'settings.openWorktrees.readingTheWorktrees' | transloco"
              ></span>
            } @else {
              <span>{{ 'settings.openWorktrees.noOpenWorktreesAThreadStartedIn' | transloco }}</span>
            }
          </div>
        }
      </div>
    </section>

    @if (managed(); as row) {
      <pk-project-dialog
        [title]="'settings.openWorktrees.manageWorktree' | transloco"
        [description]="row.title + (ahead(row) ? ' · ' + ahead(row) : '')"
        testId="manage-dialog"
        [busy]="removing()"
        (closed)="page.closeManage()"
      >
        <div class="flex min-w-0 flex-col gap-1">
          <bdi class="mono text-sm break-all" [class.muted]="row.detached" data-testid="manage-branch">{{
            row.branch
          }}</bdi>
          <bdi dir="ltr" class="mono t-sm muted break-all" [pkTip]="row.path">{{ short(row.path) }}</bdi>
        </div>
        @if (row.busy) {
          <p class="hint m-0" role="status" data-testid="manage-busy">
            {{ 'settings.openWorktrees.aRunIsGoingInThisThread' | transloco }}
          </p>
        }
        @if (asking(row.threadId); as ask) {
          <div class="box" role="alert" data-testid="remove-confirm">
            <div class="text-sm">
              @if (ask.message) {
                {{ ask.message }}
              } @else {
                {{ 'settings.openWorktrees.removeTheFolder' | transloco }}
                <bdi dir="ltr" class="mono break-all">{{ short(row.path) }}</bdi
                >{{ 'settings.openWorktrees.theThreadCarriesOnInTheProject' | transloco }}
              }
            </div>
            <div class="flex justify-end gap-2">
              <button
                type="button"
                class="btn btn-sm btn-ghost"
                data-testid="remove-cancel"
                [disabled]="removing()"
                (click)="page.cancelConfirm()"
              >
                {{ 'settings.openWorktrees.cancel' | transloco }}
              </button>
              <button
                type="button"
                class="btn btn-sm btn-error"
                data-testid="remove-confirm-yes"
                [disabled]="removing()"
                (click)="remove()"
              >
                @if (removing()) {
                  <span class="loading loading-spinner loading-xs" aria-hidden="true"></span>
                }
                {{
                  (ask.force ? 'settings.openWorktrees.removeAnyway' : 'settings.openWorktrees.removeWorktree')
                    | transloco
                }}
              </button>
            </div>
          </div>
        } @else {
          <div class="pk-dialog-actions" data-testid="manage-actions">
            <button
              type="button"
              cdkFocusInitial
              [attr.data-testid]="'handoff-' + row.threadId"
              [disabled]="row.busy"
              (click)="page.handoff(row.threadId)"
            >
              <pk-icon name="swap" />
              <span class="lines">
                <span>{{ 'settings.openWorktrees.handOffToLocal' | transloco }}</span>
                <span class="sub">{{ 'settings.openWorktrees.continueInTheProjectFolder' | transloco }}</span>
              </span>
              <pk-icon name="chevron-right" class="chev" />
            </button>
            <button
              type="button"
              [attr.data-testid]="'merge-' + row.threadId"
              [disabled]="row.busy"
              (click)="page.mergeBack(row.threadId)"
            >
              <pk-icon name="git-merge" />
              <span class="lines">
                <span>{{ 'settings.openWorktrees.mergeBack' | transloco }}</span>
                <span class="sub">{{
                  'settings.openWorktrees.mergeIntoOrOpenAPullRequest'
                    | transloco: { value1: row.base ?? ('settings.openWorktrees.itsBase' | transloco) }
                }}</span>
              </span>
              <pk-icon name="chevron-right" class="chev" />
            </button>
            <button
              type="button"
              class="danger"
              [attr.data-testid]="'remove-folder-' + row.threadId"
              [disabled]="row.busy"
              (click)="page.askRemove(row.threadId)"
            >
              <pk-icon name="trash" />
              <span class="lines">
                <span>{{ 'settings.openWorktrees.removeWorktree' | transloco }}</span>
                <span class="sub">{{ 'settings.openWorktrees.deleteThisCheckoutAndKeepTheThread' | transloco }}</span>
              </span>
              <pk-icon name="chevron-right" class="chev" />
            </button>
          </div>
        }
        <ng-container foot>
          <button
            type="button"
            class="btn btn-sm ms-auto"
            data-testid="manage-done"
            [disabled]="removing()"
            (click)="page.closeManage()"
          >
            {{ 'settings.openWorktrees.done' | transloco }}
          </button>
        </ng-container>
      </pk-project-dialog>
    }
  `,
})
export class OpenWorktrees {
  protected readonly i18n = inject(Language);
  protected readonly page = inject(ProjectPageStore);
  protected readonly ahead = aheadText.bind(undefined, this.i18n.t);
  protected readonly short = tildePath;
  protected readonly removing = signal(false);
  /** The row whose Manage dialog is open; the dialog goes when the row does. */
  protected readonly managed = computed<OpenWorktreeRow | undefined>(() => {
    const id = this.page.managing();
    return id ? this.page.rows().find((r) => r.threadId === id) : undefined;
  });

  /** The confirmation in the dialog, if this thread's folder is the one being removed. */
  protected asking(threadId: string): { force: boolean; message?: string } | undefined {
    const c = this.page.confirming();
    return c?.kind === 'remove' && c.threadId === threadId ? c : undefined;
  }

  protected async remove(): Promise<void> {
    if (this.removing()) return;
    this.removing.set(true);
    try {
      await this.page.removeFolder();
    } finally {
      this.removing.set(false);
    }
  }
}
