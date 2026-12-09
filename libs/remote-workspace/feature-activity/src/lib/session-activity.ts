import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input, model, output, resource, signal } from '@angular/core';
import { PkIcon, PkNotice } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import {
  REMOTE_ACTIVITY_LIMIT,
  type RemoteActivityDays,
  type RemoteCloud,
  type RemoteSessionActivity,
} from '@pi-kit/remote-protocol';
import { CloudHeaderPartTemplate } from '@pi-kit/remote-ui';
import { SessionActivityApi, type WorkspaceLocation } from '@pi-kit/remote-workspace/data';
import { SessionTransfer } from './session-transfer';

const outcomes = {
  committed: 'cloud.workspace.activity.git.committed',
  pr: 'cloud.workspace.activity.git.pr',
  merged: 'cloud.workspace.activity.git.merged',
};
const activityFilters = [
  { value: 'all', label: 'cloud.workspace.activity.filter.all' },
  { value: 'waiting', label: 'cloud.workspace.activity.status.needsInput' },
  { value: 'running', label: 'cloud.workspace.activity.status.inProgress' },
  { value: 'outcomes', label: 'cloud.workspace.activity.filter.git' },
  { value: 'failed', label: 'cloud.workspace.activity.status.failed' },
] as const;
type Filter = (typeof activityFilters)[number]['value'];

@Component({
  selector: 'pk-session-activity',
  imports: [CloudHeaderPartTemplate, DatePipe, NgTemplateOutlet, PkIcon, PkNotice, SessionTransfer, TranslocoPipe],
  host: { '[class.compact]': 'compact()' },
  templateUrl: './session-activity.html',
  styleUrl: './session-activity.css',
})
export class SessionActivity {
  private readonly api = new SessionActivityApi();
  protected readonly locale = inject(Language).locale;
  readonly account = input.required<RemoteCloud>();
  readonly opened = output<WorkspaceLocation>();
  readonly team = model('');
  readonly compact = input(false);

  protected readonly filtersOpen = signal(false);
  protected readonly transfer = signal<Required<WorkspaceLocation> | null>(null);
  protected readonly transferSource = computed(() => {
    const selected = this.transfer();
    if (
      !selected ||
      !this.canTransfer(selected.team) ||
      !this.account().remotes.some(({ id, teamId }) => id === selected.host && teamId === selected.team)
    )
      return null;
    return selected;
  });

  protected readonly days = signal<RemoteActivityDays>(7);
  protected readonly query = signal('');
  protected readonly filter = signal<Filter>('all');
  protected readonly filters = activityFilters;
  protected readonly outcomeLabel = outcomes;
  protected readonly perRemoteLimit = REMOTE_ACTIVITY_LIMIT;
  protected readonly teamNames = computed(() => new Map(this.account().teams.map(({ id, name }) => [id, name])));
  protected readonly selectedTeam = computed(() => (this.teamNames().has(this.team()) ? this.team() : ''));
  protected readonly remotes = computed(
    () =>
      new Map(
        this.account()
          .remotes.filter(({ teamId }) => !this.selectedTeam() || teamId === this.selectedTeam())
          .map((remote) => [remote.id, remote]),
      ),
  );
  private readonly hostIds = computed(() => [...this.remotes().keys()].sort(), {
    equal: (a, b) => a.length === b.length && a.every((id, index) => id === b[index]),
  });
  protected readonly report = resource({
    params: () => ({ ids: this.hostIds(), days: this.days() }),
    loader: ({ params, abortSignal }) => this.api.read(params.ids, params.days, abortSignal),
  });

  private readonly sources = computed(() => (this.report.value() ?? []).filter(({ host }) => this.remotes().has(host)));
  protected readonly coverage = computed(() => {
    const sources = this.sources();
    return {
      reported: sources.filter(({ status }) => status === 'ready').length,
      offline: sources.filter(({ status }) => status === 'offline').length,
      unsupported: sources.filter(({ status }) => status === 'unsupported').length,
      unavailable: sources.filter(({ status }) => status === 'unavailable').length,
      truncated: sources.some((source) => source.status === 'ready' && source.truncated),
    };
  });

  private readonly sessions = computed(() =>
    this.sources()
      .flatMap((source) =>
        source.status === 'ready'
          ? source.sessions.map((session) => ({ session, remote: this.remotes().get(source.host) }))
          : [],
      )
      .flatMap(({ session, remote }) => (remote ? [{ session, remote }] : []))
      .sort((a, b) => this.latestActivity(b.session) - this.latestActivity(a.session)),
  );

  protected readonly totals = computed(() => {
    const sessions = this.sessions();
    return {
      sessions: sessions.length,
      waiting: sessions.filter(({ session }) => session.activity === 'waiting').length,
      outcomes: sessions.filter(({ session }) => !!session.outcome).length,
      failed: sessions.filter(({ session }) => session.activity === 'idle' && session.lastRun === 'error').length,
    };
  });

  protected readonly visible = computed(() => {
    const query = this.query().trim().toLowerCase();
    const filter = this.filter();
    return this.sessions().filter(({ session, remote }) => {
      if (filter === 'waiting' && session.activity !== 'waiting') return false;
      if (filter === 'running' && session.activity !== 'running') return false;
      if (filter === 'outcomes' && !session.outcome) return false;
      if (filter === 'failed' && (session.activity !== 'idle' || session.lastRun !== 'error')) return false;
      return (
        !query ||
        [session.title, session.project, session.summary, remote.name, this.teamNames().get(remote.teamId)].some(
          (value) => value?.toLowerCase().includes(query),
        )
      );
    });
  });

  protected latestActivity(session: RemoteSessionActivity): number {
    return Math.max(session.updatedAt, session.outcome?.at ?? 0);
  }

  protected status(session: RemoteSessionActivity): string {
    if (session.activity === 'waiting') return 'cloud.workspace.activity.status.needsInput';
    if (session.activity === 'running') return 'cloud.workspace.activity.status.inProgress';
    switch (session.lastRun) {
      case 'error':
        return 'cloud.workspace.activity.status.failed';
      case 'aborted':
        return 'cloud.workspace.activity.status.stopped';
      case 'finished':
        return 'cloud.workspace.activity.status.finished';
      default:
        return 'cloud.common.idle';
    }
  }

  protected selectFilter(value: string): void {
    this.filter.set(activityFilters.find((filter) => filter.value === value)?.value ?? 'all');
  }

  protected canTransfer(team: string): boolean {
    const role = this.account().teams.find(({ id }) => id === team)?.role;
    return role === 'owner' || role === 'operator';
  }

  protected startTransfer(team: string, host: string, session: RemoteSessionActivity): void {
    this.transfer.set({ team, host, thread: session.id, title: session.title });
  }

  protected open(team: string, host: string, session: RemoteSessionActivity): void {
    this.opened.emit({ team, host, thread: session.id, title: session.title });
  }
}
