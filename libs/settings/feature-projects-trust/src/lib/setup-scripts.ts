import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { SetupScript } from '@pi-kit/protocol';
import { PkIcon, PkIconButton, PkItem, PkTip } from '@pi-kit/design-system';
import { ProjectPageStore } from '@pi-kit/settings/data';
import { scriptLine } from '@pi-kit/settings/util';
import { ProjectDialog } from './project-dialog';

/**
 * The “Setup scripts” group of a project's Worktrees tab (Codex's “local environments”, kept per project): what a new worktree runs in its terminal
 * and which files it copies from the project. A row per script with Make default, Edit and Remove; the first is the default, and a script the project's
 * lockfile suggests is the first entry until the list is saved. Add and Edit open the script dialog, Remove asks in a dialog of its own; the list is saved
 * whole through `PATCH /api/workspaces`, and a failed save keeps the dialog open with its draft.
 */
@Component({
  selector: 'pk-setup-scripts',
  imports: [PkIcon, PkIconButton, PkItem, PkTip, ProjectDialog, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="pk-group"
      [attr.aria-label]="'settings.setupScripts.setupScripts' | transloco"
      data-testid="project-scripts"
    >
      <header>
        <div>
          <h4 [pkTip]="'settings.setupScripts.runInTheNewFolderSTerminal' | transloco">
            {{ 'settings.setupScripts.setupScripts' | transloco }}
          </h4>
        </div>
        <button type="button" class="btn btn-sm btn-ghost" data-testid="add-script" (click)="page.addScript()">
          <pk-icon name="plus" />
          {{ 'settings.setupScripts.addScript' | transloco }}
        </button>
      </header>
      <div role="list">
        @for (script of page.scripts(); track script.id; let first = $first) {
          <div pkItem role="listitem" [attr.data-testid]="'script-' + script.id">
            <pk-icon name="prompt" tile />
            <ng-container nm>
              {{ script.name }}
              @if (first) {
                <span class="chip ok">{{ 'settings.setupScripts.default' | transloco }}</span>
              }
              @if (first && page.worktree()?.setupSuggested) {
                <span
                  class="chip off"
                  data-testid="script-suggested"
                  [pkTip]="'settings.setupScripts.suggestedFromTheProjectSLockfileIt' | transloco"
                  >{{ 'settings.setupScripts.suggested' | transloco }}</span
                >
              }
            </ng-container>
            <ng-container ds>
              @if (line(script).command) {
                <span class="mono" dir="ltr">{{ line(script).command }}</span>
              }
              @if (line(script).copies.length > 0) {
                <span
                  >{{ 'settings.setupScripts.copies' | transloco: { value1: line(script).command ? '· ' : '' } }}
                  @for (file of line(script).copies; track file; let last = $last) {
                    <span class="mono" dir="ltr">{{ file }}</span
                    >{{ last ? '' : ', ' }}
                  }
                </span>
              }
            </ng-container>
            <ng-container act>
              @if (!first) {
                <pk-icon-button
                  icon="star"
                  [label]="
                    ('settings.setupScripts.make' | transloco) +
                    script.name +
                    ('settings.setupScripts.theDefault' | transloco)
                  "
                  [tip]="'settings.setupScripts.makeDefault' | transloco"
                  [testId]="'script-default-' + script.id"
                  (click)="page.makeDefaultScript(script.id)"
                />
              }
              <pk-icon-button
                icon="pencil"
                [label]="('settings.setupScripts.edit16f01' | transloco) + script.name"
                [tip]="'settings.setupScripts.edit' | transloco"
                [testId]="'script-edit-' + script.id"
                (click)="page.editScript(script.id)"
              />
              <pk-icon-button
                icon="trash"
                [label]="('settings.setupScripts.remove1680e' | transloco) + script.name"
                [tip]="'settings.setupScripts.remove' | transloco"
                [testId]="'script-remove-' + script.id"
                (click)="page.askRemoveScript(script.id)"
              />
            </ng-container>
          </div>
        } @empty {
          <div class="empty" data-testid="scripts-empty">
            <span
              >{{ 'settings.setupScripts.noSetupScriptsANewWorktreeStarts' | transloco }}
              <span class="mono" dir="ltr">{{ 'settings.setupScripts.pnpmInstall' | transloco }}</span>
              {{ 'settings.setupScripts.toRunInIt' | transloco }}</span
            >
            <button type="button" class="btn btn-sm btn-primary" (click)="page.addScript()">
              {{ 'settings.setupScripts.addScript' | transloco }}
            </button>
          </div>
        }
      </div>
    </section>

    @if (page.editing(); as draft) {
      <pk-project-dialog
        [title]="
          (draft.id === null ? 'settings.setupScripts.addSetupScript' : 'settings.setupScripts.editSetupScript')
            | transloco
        "
        [description]="'settings.setupScripts.setUpTheEnvironmentForANewWorktree' | transloco"
        testId="script-dialog"
        [busy]="saving()"
        (closed)="page.cancelScript()"
      >
        <form
          id="project-script-form"
          class="pk-form stacked"
          data-testid="script-form"
          (submit)="$event.preventDefault(); save()"
        >
          <label for="script-name">{{ 'settings.setupScripts.name' | transloco }}</label>
          <input
            [disabled]="saving()"
            id="script-name"
            class="input input-sm"
            type="text"
            cdkFocusInitial
            autocomplete="off"
            [placeholder]="'settings.setupScripts.node' | transloco"
            data-testid="script-name"
            [value]="draft.name"
            (input)="page.setDraft({ name: $any($event.target).value })"
          />
          <label for="script-command">{{ 'settings.setupScripts.command' | transloco }}</label>
          <input
            [disabled]="saving()"
            id="script-command"
            class="input input-sm mono"
            dir="ltr"
            type="text"
            spellcheck="false"
            autocomplete="off"
            [placeholder]="'settings.setupScripts.pnpmInstallFrozenLockfile' | transloco"
            data-testid="script-command"
            [value]="draft.command"
            (input)="page.setDraft({ command: $any($event.target).value })"
          />
          <div class="hint">{{ 'settings.setupScripts.typedIntoTheNewFolderSTerminal' | transloco }}</div>
          <label for="script-copy"
            >{{ 'settings.setupScripts.filesToCopy' | transloco }}
            <span class="muted">· {{ 'settings.setupScripts.optional' | transloco }}</span></label
          >
          <textarea
            [disabled]="saving()"
            id="script-copy"
            class="textarea textarea-sm mono"
            dir="ltr"
            rows="3"
            spellcheck="false"
            [placeholder]="'settings.setupScripts.envLocal' | transloco"
            data-testid="script-copy"
            [value]="draft.copy"
            (input)="page.setDraft({ copy: $any($event.target).value })"
          ></textarea>
          <div class="hint">{{ 'settings.setupScripts.onePathPerLineRelativeToThe' | transloco }}</div>
          @if (page.editError(); as problem) {
            <div class="hint err" role="alert" data-testid="script-error">{{ problem }}</div>
          }
        </form>
        <ng-container foot>
          <span class="ms-auto flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              class="btn btn-sm btn-ghost"
              data-testid="script-cancel"
              [disabled]="saving()"
              (click)="page.cancelScript()"
            >
              {{ 'settings.setupScripts.cancel' | transloco }}
            </button>
            <button
              type="submit"
              form="project-script-form"
              class="btn btn-sm btn-primary"
              data-testid="script-save"
              [disabled]="saving()"
            >
              @if (saving()) {
                <span class="loading loading-spinner loading-xs" aria-hidden="true"></span>
              }
              {{
                (saving()
                  ? 'settings.setupScripts.saving'
                  : draft.id === null
                    ? 'settings.setupScripts.addScript'
                    : 'settings.setupScripts.saveChanges'
                ) | transloco
              }}
            </button>
          </span>
        </ng-container>
      </pk-project-dialog>
    }

    @if (removing(); as script) {
      <pk-project-dialog
        [title]="'settings.setupScripts.removeScriptTitle' | transloco: { value1: script.name }"
        [description]="'settings.setupScripts.removeScriptBody' | transloco"
        testId="script-remove-dialog"
        [busy]="busy()"
        (closed)="page.cancelConfirm()"
      >
        <ng-container foot>
          <span class="ms-auto flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              class="btn btn-sm btn-ghost"
              data-testid="script-remove-cancel"
              cdkFocusInitial
              [disabled]="busy()"
              (click)="page.cancelConfirm()"
            >
              {{ 'settings.setupScripts.cancel' | transloco }}
            </button>
            <button
              type="button"
              class="btn btn-sm btn-error"
              data-testid="script-remove-confirm"
              [disabled]="busy()"
              (click)="remove(script.id)"
            >
              @if (busy()) {
                <span class="loading loading-spinner loading-xs" aria-hidden="true"></span>
              }
              {{ 'settings.setupScripts.removeScript' | transloco }}
            </button>
          </span>
        </ng-container>
      </pk-project-dialog>
    }
  `,
})
export class SetupScripts {
  protected readonly i18n = inject(Language);
  protected readonly page = inject(ProjectPageStore);
  protected readonly line = scriptLine;
  protected readonly saving = signal(false);
  protected readonly busy = signal(false);

  /** The script whose removal is being confirmed. */
  protected removing(): SetupScript | undefined {
    const c = this.page.confirming();
    return c?.kind === 'script' ? this.page.scripts().find((s) => s.id === c.id) : undefined;
  }

  protected async save(): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    try {
      await this.page.saveScript();
    } finally {
      this.saving.set(false);
    }
  }

  protected async remove(id: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await this.page.removeScript(id);
    } finally {
      this.busy.set(false);
    }
  }
}
