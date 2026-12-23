import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { ApiClient, errorMessage, sessionCompact, unwrap } from '@pi-kit/api';
import { UiStore } from '@pi-kit/data-access';
import { PkIcon, PkItem, PkScrollArea } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import type { ExternalSession } from '@pi-kit/protocol';
import { importCounts } from '@pi-kit/settings/util';
import { ThreadsStore } from '@pi-kit/threads/api';
import { ProjectDialog } from './project-dialog';

/**
 * The Sessions tab of a project's page: “Local sessions” (Claude Code and Codex sessions of this folder, found on demand: nothing is scanned when the
 * page opens) with the Import sessions dialog, and the imported copies with Open copy. The dialog lists what is new or changed since its import with a
 * checkbox each, Select all, Check again and Compact after import; an import finishes before the optional compaction, so a model failure never loses a
 * copy and only leaves Retry compaction on the copy's row. A late answer for a project that was left is dropped.
 */
@Component({
  selector: 'pk-session-imports',
  imports: [DatePipe, PkIcon, PkItem, PkScrollArea, ProjectDialog, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="pk-group"
      data-testid="session-imports"
      [attr.aria-label]="'settings.sessionImports.localSessions' | transloco"
    >
      <header>
        <div>
          <h4>{{ 'settings.sessionImports.localSessions' | transloco }}</h4>
        </div>
      </header>
      <div class="pk-project-rows">
        <div class="row">
          <div class="min-w-0">
            <div class="lbl">{{ 'settings.sessionImports.sources' | transloco }}</div>
            <div class="hint" data-testid="imports-summary">{{ summary() }}</div>
            @if (error(); as text) {
              <div class="hint text-error" role="alert" data-testid="imports-error">{{ text }}</div>
            }
            @if (unavailable(); as sources) {
              <div class="hint">{{ 'settings.sessionImports.unavailable' | transloco: { sources } }}</div>
            }
            @if (skipped(); as count) {
              <div class="hint">{{ 'settings.sessionImports.skipped' | transloco: { count } }}</div>
            }
          </div>
          <div class="ctl ctl-w">
            <button
              type="button"
              class="btn btn-sm btn-outline"
              data-testid="import-sessions"
              [disabled]="busy()"
              (click)="openDialog()"
            >
              {{ 'settings.sessionImports.importSessions' | transloco }}
            </button>
          </div>
        </div>
      </div>
    </section>

    <section
      class="pk-group"
      data-testid="imported-copies"
      [attr.aria-label]="'settings.sessionImports.importedCopies' | transloco"
    >
      <header>
        <div>
          <h4>
            {{ 'settings.sessionImports.importedCopies' | transloco }}
            @if (copies().length > 0) {
              <span class="muted" data-testid="copies-count">{{ copies().length }}</span>
            }
          </h4>
        </div>
      </header>
      <div role="list">
        @for (session of copies(); track session.key) {
          <div pkItem role="listitem" [attr.data-testid]="'imported-' + session.key">
            <pk-icon name="comment" tile />
            <ng-container nm>
              {{ session.title }}
              @if (session.status === 'changed') {
                <span class="chip warn">{{ 'settings.sessionImports.updated' | transloco }}</span>
              }
            </ng-container>
            <ng-container ds>
              <span>{{ sourceName(session.source) }} · {{ session.updatedAt | date: 'short' }}</span>
            </ng-container>
            <ng-container act>
              @if (failures()[session.key]?.threadId; as id) {
                <button
                  type="button"
                  class="btn btn-sm btn-ghost"
                  [attr.data-testid]="'retry-compact-' + session.key"
                  [disabled]="busy()"
                  (click)="retryCompact(session.key, id)"
                >
                  {{ 'settings.sessionImports.retryCompact' | transloco }}
                </button>
              }
              @if (session.importedThreadId; as id) {
                <button
                  type="button"
                  class="btn btn-sm btn-ghost"
                  [attr.data-testid]="'open-import-' + session.key"
                  [disabled]="busy()"
                  (click)="open(id)"
                >
                  {{ 'settings.sessionImports.open' | transloco }}
                </button>
              }
            </ng-container>
            @if (failures()[session.key]; as failure) {
              <div extra class="extra">
                <div class="err" role="alert">{{ failure.message }}</div>
              </div>
            }
          </div>
        } @empty {
          <div class="empty" data-testid="imports-empty">
            @if (loading()) {
              <span
                class="loading loading-dots loading-sm text-primary"
                [attr.aria-label]="'settings.sessionImports.checking' | transloco"
              ></span>
            } @else {
              <span>{{
                (checked() ? 'settings.sessionImports.noImportedCopies' : 'settings.sessionImports.notCheckedYet')
                  | transloco
              }}</span>
            }
          </div>
        }
      </div>
    </section>

    @if (dialog()) {
      <pk-project-dialog
        [title]="'settings.sessionImports.title' | transloco"
        [description]="'settings.sessionImports.warning' | transloco"
        testId="import-dialog"
        [busy]="busy()"
        (closed)="closeDialog()"
      >
        <div class="flex items-center justify-between gap-3">
          <label class="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              class="checkbox checkbox-sm"
              data-testid="select-all"
              [checked]="importable().length > 0 && selected().size === importable().length"
              [indeterminate]="selected().size > 0 && selected().size < importable().length"
              [disabled]="busy() || loading() || importable().length === 0"
              (change)="selectAll($any($event.target).checked)"
            />
            <span>{{ 'settings.sessionImports.selectAll' | transloco }}</span>
          </label>
          <button
            type="button"
            class="btn btn-sm btn-ghost"
            data-testid="check-imports"
            [disabled]="loading() || busy()"
            (click)="check()"
          >
            {{ (loading() ? 'settings.sessionImports.checking' : 'settings.sessionImports.checkAgain') | transloco }}
          </button>
        </div>
        @if (error(); as text) {
          <div class="err" role="alert">{{ text }}</div>
        }
        @if (loading()) {
          <div class="py-6 grid place-items-center">
            <span
              class="loading loading-dots loading-sm text-primary"
              [attr.aria-label]="'settings.sessionImports.checking' | transloco"
            ></span>
          </div>
        } @else {
          <pk-scroll-area
            class="pk-import-list"
            data-testid="import-list"
            [label]="'settings.sessionImports.sources' | transloco"
          >
            @for (session of importable(); track session.key) {
              <label [attr.data-testid]="'import-session-' + session.key">
                <input
                  type="checkbox"
                  class="checkbox checkbox-sm mt-0.5"
                  [disabled]="busy()"
                  [checked]="selected().has(session.key)"
                  (change)="toggle(session.key, $any($event.target).checked)"
                />
                <span class="lines">
                  <span class="nm"
                    >{{ session.title }}
                    @if (session.status === 'changed') {
                      <span class="chip warn">{{ 'settings.sessionImports.updated' | transloco }}</span>
                    }
                  </span>
                  <span class="sub">{{ sourceName(session.source) }} · {{ session.updatedAt | date: 'short' }}</span>
                  @if (failures()[session.key]; as failure) {
                    <span class="err" role="alert">{{ failure.message }}</span>
                  }
                </span>
              </label>
            } @empty {
              <div class="hint p-3" data-testid="import-empty">{{ 'settings.sessionImports.empty' | transloco }}</div>
            }
          </pk-scroll-area>
        }
        @if (unavailable(); as sources) {
          <div class="hint">{{ 'settings.sessionImports.unavailable' | transloco: { sources } }}</div>
        }
        @if (skipped(); as count) {
          <div class="hint">{{ 'settings.sessionImports.skipped' | transloco: { count } }}</div>
        }
        <label class="flex items-start gap-2">
          <input
            type="checkbox"
            class="checkbox checkbox-sm mt-0.5"
            data-testid="compact-imports"
            [disabled]="busy()"
            [checked]="compact()"
            (change)="compact.set($any($event.target).checked)"
          />
          <span class="flex min-w-0 flex-col gap-0.5">
            <span class="text-sm">{{ 'settings.sessionImports.compact' | transloco }}</span>
            <span class="hint">{{ 'settings.sessionImports.compactHint' | transloco }}</span>
          </span>
        </label>
        <ng-container foot>
          <span class="ms-auto flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              class="btn btn-sm btn-ghost"
              data-testid="import-cancel"
              [disabled]="busy()"
              (click)="closeDialog()"
            >
              {{ 'settings.sessionImports.cancel' | transloco }}
            </button>
            <button
              type="button"
              class="btn btn-sm btn-primary"
              data-testid="import-selected"
              [disabled]="busy() || loading() || !selected().size"
              (click)="importSelected()"
            >
              @if (busy()) {
                <span class="loading loading-spinner loading-xs" aria-hidden="true"></span>
              }
              {{
                busy()
                  ? ('settings.sessionImports.importing' | transloco)
                  : selected().size
                    ? ('settings.sessionImports.import' | transloco: { count: selected().size })
                    : ('settings.sessionImports.importAction' | transloco)
              }}
            </button>
          </span>
        </ng-container>
      </pk-project-dialog>
    }
  `,
})
export class SessionImports {
  readonly cwd = input.required<string>();
  readonly active = input(false);
  protected readonly sessions = signal<ExternalSession[]>([]);
  protected readonly selected = signal(new Set<string>());
  /** A check has answered for this project (before that, nothing is known and nothing was scanned). */
  protected readonly checked = signal(false);
  protected readonly loading = signal(false);
  protected readonly busy = signal(false);
  protected readonly dialog = signal(false);
  protected readonly compact = signal(false);
  protected readonly error = signal('');
  protected readonly unavailable = signal('');
  protected readonly skipped = signal(0);
  protected readonly failures = signal<Record<string, { message: string; threadId?: string }>>({});
  /** What the dialog offers: the new sessions and the ones changed since their import. */
  protected readonly importable = computed(() => this.sessions().filter((s) => s.status !== 'imported'));
  /** The copies this project has: imported, and changed since (those can be imported again). */
  protected readonly copies = computed(() => this.sessions().filter((s) => s.importedThreadId !== null));
  private readonly threads = inject(ThreadsStore);
  private readonly api = inject(ApiClient);
  private readonly ui = inject(UiStore);
  private readonly translate = inject(Language).t;
  private readonly destroy = inject(DestroyRef);
  private epoch = 0;

  constructor() {
    // PkTabs keeps its panels mounted. Read local sessions once, on the first visit to Sessions.
    effect(() => {
      this.cwd();
      untracked(() => this.reset());
    });
    effect(() => {
      this.cwd();
      if (this.active()) {
        untracked(() => {
          if (!this.checked() && !this.loading()) void this.check();
        });
      }
    });
  }

  /** The line under “Claude Code and Codex”: not checked yet, checking, what a check found, or nothing new. */
  protected summary(): string {
    if (this.loading()) return this.translate('settings.sessionImports.checking');
    if (!this.checked()) return this.translate('settings.sessionImports.notCheckedYet');
    const counts = importCounts(this.sessions());
    const parts = [
      counts.fresh > 0 ? this.translate('settings.sessionImports.newCount', { count: counts.fresh }) : '',
      counts.changed > 0 ? this.translate('settings.sessionImports.updatedCount', { count: counts.changed }) : '',
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(' · ') : this.translate('settings.sessionImports.nothingNew');
  }

  protected sourceName(source: ExternalSession['source']): string {
    return this.translate(source === 'codex' ? 'settings.sessionImports.codex' : 'settings.sessionImports.claude');
  }

  /** Opening the picker also retries a failed initial check. */
  protected openDialog(): void {
    if (this.busy()) return;
    this.dialog.set(true);
    if (!this.checked() && !this.loading()) void this.check();
  }

  protected closeDialog(): void {
    if (this.busy()) return;
    this.dialog.set(false);
    this.selected.set(new Set());
    this.compact.set(false);
  }

  protected async check(): Promise<void> {
    const cwd = this.cwd();
    const epoch = ++this.epoch;
    this.loading.set(true);
    this.busy.set(false);
    this.error.set('');
    this.selected.set(new Set());
    this.failures.set({});
    try {
      const result = await this.threads.findExternalSessions(cwd);
      if (!this.current(cwd, epoch)) return;
      this.sessions.set(result.sessions);
      this.unavailable.set(result.unavailable.map((source) => this.sourceName(source)).join(', '));
      this.skipped.set(result.skipped);
      this.checked.set(true);
    } catch (error) {
      if (this.current(cwd, epoch)) this.error.set(errorMessage(error));
    } finally {
      if (this.current(cwd, epoch)) this.loading.set(false);
    }
  }

  protected toggle(key: string, checked: boolean): void {
    this.selected.update((value) => {
      const next = new Set(value);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  protected selectAll(checked: boolean): void {
    this.selected.set(checked ? new Set(this.importable().map((session) => session.key)) : new Set());
  }

  /** Imports the selected sessions one by one; the dialog closes when every one of them went through. */
  protected async importSelected(): Promise<void> {
    if (this.busy() || this.loading()) return;
    const cwd = this.cwd();
    const epoch = this.epoch;
    const selected = this.importable().filter((session) => this.selected().has(session.key));
    const compact = this.compact();
    let failed = false;
    this.busy.set(true);
    for (const session of selected) {
      if (!this.current(cwd, epoch)) break;
      this.clearFailure(session.key);
      let threadId: string;
      try {
        const request = { key: session.key, fingerprint: session.fingerprint };
        threadId = (await this.threads.importExternalSession(cwd, request)).id;
      } catch (error) {
        failed = true;
        if (this.current(cwd, epoch)) this.fail(session.key, errorMessage(error));
        continue;
      }
      if (this.current(cwd, epoch)) {
        this.sessions.update((values) =>
          values.map((value) =>
            value.key === session.key ? { ...value, status: 'imported', importedThreadId: threadId } : value,
          ),
        );
        this.toggle(session.key, false);
      }
      if (compact) await this.compactImported(cwd, epoch, session.key, threadId);
    }
    if (this.current(cwd, epoch)) {
      this.busy.set(false);
      if (!failed) this.closeDialog();
    }
  }

  protected async retryCompact(key: string, threadId: string): Promise<void> {
    if (this.busy()) return;
    const cwd = this.cwd();
    const epoch = this.epoch;
    this.busy.set(true);
    await this.compactImported(cwd, epoch, key, threadId);
    if (this.current(cwd, epoch)) this.busy.set(false);
  }

  /** The import is already saved: a failed compaction only leaves a retry on the copy's row. */
  private async compactImported(cwd: string, epoch: number, key: string, threadId: string): Promise<void> {
    try {
      await unwrap(sessionCompact({ client: this.api.client, path: { id: threadId }, body: {} }));
      if (this.current(cwd, epoch)) this.clearFailure(key);
    } catch (error) {
      const message = this.translate('settings.sessionImports.compactFailed', { message: errorMessage(error) });
      if (this.current(cwd, epoch)) this.fail(key, message, threadId);
    }
  }

  protected open(id: string): void {
    this.threads.select(id);
    this.ui.closeSettings();
  }

  private reset(): void {
    this.epoch++;
    this.sessions.set([]);
    this.selected.set(new Set());
    this.checked.set(false);
    this.loading.set(false);
    this.busy.set(false);
    this.dialog.set(false);
    this.compact.set(false);
    this.error.set('');
    this.unavailable.set('');
    this.skipped.set(0);
    this.failures.set({});
  }

  private current(cwd: string, epoch: number): boolean {
    return !this.destroy.destroyed && this.cwd() === cwd && epoch === this.epoch;
  }

  private fail(key: string, message: string, threadId?: string): void {
    this.failures.update((values) => ({ ...values, [key]: { message, ...(threadId ? { threadId } : {}) } }));
  }

  private clearFailure(key: string): void {
    this.failures.update((values) => {
      const next = { ...values };
      delete next[key];
      return next;
    });
  }
}
