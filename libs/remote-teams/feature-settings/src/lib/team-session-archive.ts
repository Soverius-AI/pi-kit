import { DatePipe } from '@angular/common';
import { Component, computed, DestroyRef, inject, input, linkedSignal, resource, signal } from '@angular/core';
import { PkIcon, PkNotice } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import { CloudSessionArchiveApi, type ArchivedSession } from '@pi-kit/remote-teams/data';
import { CloudConfirmation, CloudTextPipe } from '@pi-kit/remote-ui';

type ArchiveAction = boolean | ArchivedSession | 'all';
const prompts = {
  enable: {
    heading: 'cloud.teams.archive.enableHeading',
    body: 'cloud.teams.archive.enableBody',
    action: 'cloud.teams.archive.enable',
  },
  stop: {
    heading: 'cloud.teams.archive.stopHeading',
    body: 'cloud.teams.archive.stopBody',
    action: 'cloud.teams.archive.stop',
  },
  delete: {
    heading: 'cloud.teams.archive.deleteHeading',
    body: 'cloud.teams.archive.deleteBody',
    action: 'cloud.teams.archive.delete',
  },
  all: {
    heading: 'cloud.teams.archive.deleteAllHeading',
    body: 'cloud.teams.archive.deleteBody',
    action: 'cloud.teams.archive.deleteAll',
  },
} as const;

@Component({
  selector: 'pk-team-session-archive',
  imports: [CloudConfirmation, CloudTextPipe, DatePipe, PkIcon, PkNotice, TranslocoPipe],
  template: `
    <section class="panel" aria-labelledby="archive-heading">
      <header class="heading">
        <div>
          <h2 id="archive-heading"><pk-icon name="archive" /> {{ 'cloud.teams.archive.heading' | transloco }}</h2>
          <p>{{ 'cloud.teams.archive.help' | transloco }}</p>
        </div>
        @if (history.hasValue() ? history.value() : null; as archive) {
          <span class="badge badge-sm badge-soft">{{
            (archive.enabled ? 'cloud.teams.archive.recording' : 'cloud.teams.archive.recordingOff') | transloco
          }}</span>
          @if (owner()) {
            <button
              type="button"
              class="btn btn-sm"
              [disabled]="busy() || history.isLoading()"
              (click)="ask(!archive.enabled)"
            >
              {{ (archive.enabled ? 'cloud.teams.archive.stop' : 'cloud.teams.archive.enable') | transloco }}
            </button>
            @if (archive.sessions.length) {
              <button
                type="button"
                class="btn btn-sm btn-ghost text-error"
                [disabled]="busy() || history.isLoading()"
                (click)="ask('all')"
              >
                {{ 'cloud.teams.archive.deleteAll' | transloco }}
              </button>
            }
          }
          <button
            type="button"
            class="btn btn-sm btn-ghost"
            [disabled]="busy() || history.isLoading()"
            (click)="history.reload()"
          >
            {{ 'cloud.common.refresh' | transloco }}
          </button>
        }
      </header>
      @if (error() && confirmation() === null) {
        <pk-notice tone="error" [text]="error() | cloudText" />
      }
      @if (history.error()) {
        <pk-notice tone="error" [text]="'cloud.teams.archive.loadFailed' | transloco" />
        <button type="button" class="btn btn-sm" (click)="history.reload()">
          {{ 'cloud.common.retry' | transloco }}
        </button>
      }
      @if (history.hasValue() ? history.value() : null; as archive) {
        <ul>
          @for (entry of archive.sessions; track entry.host + '/' + entry.thread) {
            <li>
              <div>
                <strong>{{ entry.title }}</strong
                ><small>{{ entry.hostName }} · {{ entry.updatedAt | date: 'short' : undefined : locale() }}</small>
              </div>
              <span class="actions">
                <button
                  type="button"
                  class="btn btn-sm btn-ghost"
                  [disabled]="busy() || history.isLoading()"
                  (click)="download(entry)"
                >
                  {{ 'cloud.teams.archive.download' | transloco }}
                </button>
                @if (owner()) {
                  <button
                    type="button"
                    class="btn btn-sm btn-ghost text-error"
                    [disabled]="busy() || history.isLoading()"
                    (click)="ask(entry)"
                    [attr.aria-label]="('cloud.teams.archive.delete' | transloco) + ' ' + entry.title"
                  >
                    {{ 'cloud.teams.archive.delete' | transloco }}
                  </button>
                }
              </span>
            </li>
          } @empty {
            <li>{{ 'cloud.teams.archive.empty' | transloco }}</li>
          }
        </ul>
      }
    </section>
    @if (prompt(); as pending) {
      <pk-cloud-confirmation
        [heading]="pending.heading | transloco"
        [cancelLabel]="'cloud.common.cancel' | transloco"
        [description]="pending.body | transloco"
        [action]="pending.action | transloco"
        [destructive]="pending.deleting"
        [busyAction]="(pending.deleting ? 'cloud.common.deleting' : 'cloud.common.saving') | transloco"
        [busy]="busy()"
        [problem]="error() | cloudText"
        (dismissed)="ask(null)"
        (confirmed)="save(pending.target)"
      >
        @if (pending.entry; as entry) {
          <strong class="wrap-anywhere">{{ entry.title }} · {{ entry.hostName }}</strong>
        }
      </pk-cloud-confirmation>
    }
  `,
  styles: `
    .heading,
    li {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.55rem;
      padding: 1rem;
    }
    .heading > div,
    li > div {
      flex: 1 1 12rem;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.25rem;
      margin-inline-start: auto;
    }
    li {
      border-top: 1px solid var(--pk-hair);
    }
    ul {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    small {
      display: block;
      color: var(--pk-muted);
    }
  `,
})
export class TeamSessionArchive {
  readonly team = input.required<string>();
  readonly owner = input.required<boolean>();
  protected readonly locale = inject(Language).locale;
  protected readonly busy = signal(false);
  protected readonly error = signal<CloudMessage | null>(null);
  protected readonly confirmation = linkedSignal({
    source: () => [this.team(), this.owner()],
    computation: (): ArchiveAction | null => null,
  });
  protected readonly prompt = computed(() => {
    const target = this.confirmation();
    if (target === null || !this.owner()) return null;
    const deleting = typeof target !== 'boolean';
    const entry = typeof target === 'object' ? target : null;
    const key = deleting ? (entry ? 'delete' : 'all') : target ? 'enable' : 'stop';
    return { ...prompts[key], target, deleting, entry };
  });
  private readonly api = new CloudSessionArchiveApi();
  private readonly lifecycle = new AbortController();
  protected readonly history = resource({
    params: () => this.team(),
    loader: ({ params, abortSignal }) => this.api.list(params, abortSignal),
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.lifecycle.abort());
  }

  protected ask(target: ArchiveAction | null): void {
    this.error.set(null);
    this.confirmation.set(target);
  }

  protected async save(target: ArchiveAction): Promise<void> {
    if (this.busy() || !this.owner() || this.confirmation() !== target) return;
    const team = this.team();
    this.busy.set(true);
    this.error.set(null);
    try {
      if (typeof target === 'boolean') await this.api.record(team, target, this.lifecycle.signal);
      else await this.api.erase(team, target, this.lifecycle.signal);
      if (this.team() !== team) return;
      this.confirmation.set(null);
      this.history.reload();
    } catch (error) {
      if (!this.lifecycle.signal.aborted && this.team() === team)
        this.error.set(
          CloudProblem.of(
            error,
            typeof target === 'boolean' ? 'cloud.teams.archive.loadFailed' : 'cloud.teams.archive.deleteFailed',
          ),
        );
    } finally {
      this.busy.set(false);
    }
  }

  protected async download(entry: ArchivedSession): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const snapshot = await this.api.session(this.team(), entry, this.lifecycle.signal);
      const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `pi-kit-session-${entry.thread}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      if (!this.lifecycle.signal.aborted) this.error.set(CloudProblem.of(error, 'cloud.teams.archive.loadFailed'));
    } finally {
      this.busy.set(false);
    }
  }
}
