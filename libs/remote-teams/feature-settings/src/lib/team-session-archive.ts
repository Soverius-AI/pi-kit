import { DatePipe } from '@angular/common';
import { Component, DestroyRef, inject, input, resource, signal } from '@angular/core';
import { PkIcon, PkNotice } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import { CloudSessionArchiveApi, type ArchivedSession } from '@pi-kit/remote-teams/data';
import { CloudConfirmation, CloudTextPipe } from '@pi-kit/remote-ui';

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
            <button type="button" class="btn btn-sm" (click)="confirmation.set(!archive.enabled)">
              {{ (archive.enabled ? 'cloud.teams.archive.stop' : 'cloud.teams.archive.enable') | transloco }}
            </button>
          }
          <button type="button" class="btn btn-sm btn-ghost" (click)="history.reload()">
            {{ 'cloud.common.refresh' | transloco }}
          </button>
        }
      </header>
      @if (error()) {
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
              <button type="button" class="btn btn-sm btn-ghost" [disabled]="busy()" (click)="download(entry)">
                {{ 'cloud.teams.archive.download' | transloco }}
              </button>
            </li>
          } @empty {
            <li>{{ 'cloud.teams.archive.empty' | transloco }}</li>
          }
        </ul>
      }
    </section>
    @if (confirmation() !== null) {
      @let enabling = confirmation() === true;
      <pk-cloud-confirmation
        [heading]="(enabling ? 'cloud.teams.archive.enableHeading' : 'cloud.teams.archive.stopHeading') | transloco"
        [cancelLabel]="'cloud.common.cancel' | transloco"
        [description]="(enabling ? 'cloud.teams.archive.enableBody' : 'cloud.teams.archive.stopBody') | transloco"
        [action]="(enabling ? 'cloud.teams.archive.enable' : 'cloud.teams.archive.stop') | transloco"
        [busyAction]="'cloud.common.saving' | transloco"
        [busy]="busy()"
        [problem]="error() | cloudText"
        (dismissed)="confirmation.set(null)"
        (confirmed)="save(enabling)"
      />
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
  protected readonly confirmation = signal<boolean | null>(null);
  private readonly api = new CloudSessionArchiveApi();
  private readonly lifecycle = new AbortController();
  protected readonly history = resource({
    params: () => this.team(),
    loader: ({ params, abortSignal }) => this.api.list(params, abortSignal),
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.lifecycle.abort());
  }

  protected async save(enabled: boolean): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.api.record(this.team(), enabled, this.lifecycle.signal);
      this.confirmation.set(null);
      this.history.reload();
    } catch (error) {
      if (!this.lifecycle.signal.aborted) this.error.set(CloudProblem.of(error, 'cloud.teams.archive.loadFailed'));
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
