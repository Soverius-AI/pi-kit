import { Component, computed, inject, input, model, output } from '@angular/core';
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

const priority = { waiting: 0, running: 1, idle: 2 };

@Component({
  selector: 'pk-cloud-sessions-pane',
  imports: [PkIcon, PkSessionProjectHeading, PkSessionRow, PkSessionSearch, PkTip, TranslocoPipe],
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
    :host-context(.sessions-only) .pk-thread {
      min-height: 44px;
    }
    :host-context(.sessions-only) .pk-search {
      height: 38px;
    }
    :host-context(.sessions-only) .pk-side-top {
      position: sticky;
      top: calc(var(--pk-mobile-header-height) + var(--pk-safe-top));
      z-index: 3;
      background: var(--pk-desk);
      border-radius: var(--pk-radius-sheet) var(--pk-radius-sheet) 0 0;
    }
  `,
})
export class CloudSessionsPane {
  readonly overview = input<RemoteOverview | null>(null);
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

  protected readonly sessionProjects = computed(() => {
    const overview = this.overview();
    if (overview?.state !== 'online') return [];
    const query = this.query().trim().toLowerCase();
    const matches = (this.showArchived() ? (overview.archivedThreads ?? []) : overview.threads)
      .filter(({ title, project }) => title.toLowerCase().includes(query) || project?.toLowerCase().includes(query))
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
