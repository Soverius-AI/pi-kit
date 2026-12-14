import { DatePipe } from '@angular/common';
import { Component, computed, inject, input, model, output, resource } from '@angular/core';
import {
  PkIcon,
  PkProjectTile,
  PkSessionProjectHeading,
  PkSessionRow,
  PkSessionSearch,
  PkTip,
  type PkSessionStatus,
} from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import type { RemoteOverview, RemoteThread } from '@pi-kit/remote-protocol';
import {
  latestSessionActivity,
  sessionOutcomeLabels,
  SessionActivityApi,
  sessionStatusKey,
} from '@pi-kit/remote-workspace/data';

const priority = { waiting: 0, running: 1, idle: 2 };

@Component({
  selector: 'pk-cloud-sessions-pane',
  imports: [DatePipe, PkIcon, PkSessionProjectHeading, PkSessionRow, PkSessionSearch, PkTip, TranslocoPipe],
  host: { role: 'region', '[attr.aria-label]': 'label()' },
  templateUrl: './cloud-sessions-pane.html',
  styles: `
    :host {
      display: flex;
    }
    .pk-side-full {
      min-width: 0;
    }
    .pk-project-head {
      background: var(--pk-desk);
      cursor: default;
    }
    .pk-projects {
      max-height: 62dvh;
    }
    .thread-hint {
      padding: 0.8rem;
      color: var(--pk-muted);
    }
    :host-context(.sessions-only) .pk-projects {
      max-height: none;
    }
    :host-context(.sessions-only) .pk-rows {
      gap: 0;
    }
    :host-context(.sessions-only) .pk-search {
      height: 38px;
    }
    .project-count,
    .updated {
      margin-inline-start: auto;
      color: var(--pk-muted);
      font-size: 0.75rem;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .outcome {
      color: var(--color-success);
    }
  `,
})
export class CloudSessionsPane {
  readonly overview = input<RemoteOverview | null>(null);
  readonly preview = input(false);
  readonly activityHost = input('');
  readonly selected = input('');
  readonly canStart = input(false);
  readonly canAddProject = input(false);
  readonly addProject = output();
  readonly canArchive = input(false);
  readonly showArchived = model(false);
  readonly archiveRequested = output<{ thread: RemoteThread; archived: boolean }>();
  readonly emptyMessage = input('');
  readonly connectionProblem = input('');
  readonly query = model('');
  readonly opened = output<string>();
  readonly started = output();
  private readonly language = inject(Language);
  protected readonly locale = this.language.locale;
  protected readonly outcomeLabel = sessionOutcomeLabels;
  private readonly api = new SessionActivityApi();

  // An overview refresh alone must not trigger another request. A changed set
  // of threads or a run changing state invalidates the activity snapshot.
  private readonly activityRequest = computed(
    () => {
      const overview = this.overview();
      const host = this.activityHost();
      if (
        !host ||
        overview?.state !== 'online' ||
        !overview.canReportSessionActivity ||
        this.showArchived() ||
        !overview.threads.length
      )
        return undefined;
      return { host, threads: overview.threads };
    },
    {
      equal: (a, b) => {
        if (!a || !b) return a === b;
        return (
          a.host === b.host &&
          a.threads.length === b.threads.length &&
          a.threads.every(({ id, activity }, i) => id === b.threads[i].id && activity === b.threads[i].activity)
        );
      },
    },
  );
  private readonly activity = resource({
    params: () => this.activityRequest(),
    loader: async ({ params, abortSignal }) => {
      const [report] = await this.api.read([params.host], 30, abortSignal);
      return new Map(report?.status === 'ready' ? report.sessions.map((s) => [s.id, s]) : []);
    },
  });
  protected readonly label = computed(() => this.language.t('cloud.common.sessions'));
  protected readonly threadStatus = computed<Record<RemoteThread['activity'], PkSessionStatus>>(() => ({
    waiting: { kind: 'waiting', tone: 'wait', label: this.language.t('cloud.workspace.sessions.status.waiting') },
    running: { kind: 'running', tone: 'run', label: this.language.t('cloud.workspace.sessions.status.running') },
    idle: { kind: 'idle', tone: 'muted', label: this.language.t('cloud.common.idle') },
  }));
  protected readonly stateLabel = computed<Record<RemoteThread['activity'], string>>(() => ({
    waiting: this.language.t('threads.threadSidebar.waitingForYourAnswer'),
    running: this.language.t('threads.threadSidebar.running73989'),
    idle: '',
  }));

  private readonly listedThreads = computed(() => {
    const overview = this.overview();
    if (overview?.state !== 'online') return [];
    return this.showArchived() ? (overview.archivedThreads ?? []) : overview.threads;
  });
  protected readonly previews = computed(() => {
    const details = this.activity.hasValue() ? this.activity.value() : undefined;
    const threads = this.preview() ? this.listedThreads() : [];
    return new Map(
      threads.map((thread) => {
        const detail = details?.get(thread.id);
        const lastRun = detail?.activity === thread.activity ? detail.lastRun : null;
        const label = this.language.t(sessionStatusKey({ activity: thread.activity, lastRun }));
        let status: PkSessionStatus = { ...this.threadStatus()[thread.activity], label };
        if (thread.activity === 'idle' && lastRun === 'error') status = { kind: 'error', tone: 'err', label };
        if (thread.activity === 'idle' && lastRun === 'aborted') status = { kind: 'aborted', tone: 'warn', label };
        return [
          thread.id,
          {
            status,
            summary: detail?.summary !== thread.title ? detail?.summary : undefined,
            updated: detail && latestSessionActivity(detail),
            outcome: detail?.outcome?.kind,
          },
        ];
      }),
    );
  });

  protected readonly sessionProjects = computed(() => {
    const query = this.query().trim().toLowerCase();
    const matches = this.listedThreads()
      .filter(
        ({ id, title, project }) =>
          title.toLowerCase().includes(query) ||
          project?.toLowerCase().includes(query) ||
          this.previews().get(id)?.summary?.toLowerCase().includes(query),
      )
      .sort((a, b) => priority[a.activity] - priority[b.activity]);
    const projects = new Map<string, RemoteThread[]>();
    for (const thread of matches) {
      const project = thread.project ?? '';
      const group = projects.get(project);
      if (group) group.push(thread);
      else projects.set(project, [thread]);
    }
    return [...projects].map(([project, threads]) => ({
      project,
      threads,
      hue: PkProjectTile.hueOf(project),
      letter: PkProjectTile.letterOf(project),
    }));
  });
}
