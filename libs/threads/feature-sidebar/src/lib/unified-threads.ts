import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  type TemplateRef,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
  linkedSignal,
} from '@angular/core';
import { EnvironmentsStore } from '@pi-kit/data-access';
import { PkIcon, PkSessionRow, type PkSessionStatus } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import type { ThreadAction, ThreadSummary, Workspace } from '@pi-kit/protocol';
import { MachineDirectory, ThreadInboxStore, ThreadsStore, type InboxItem } from '@pi-kit/threads/data';
import { matches as matchesThread, summaryLine, threadLabel } from '@pi-kit/threads/util';
import type { CloudDirectory } from '@pi-kit/remote-protocol';

type Machine = { key: string; name: string; team?: string; offline: boolean; projects: Project[] };
type Project = {
  ownerCwd?: string;
  key: string;
  name: string;
  local?: Workspace;
  cloud?: CloudDirectory[number];
  branch?: string | null;
  rows: Row[];
};
type Listing = CloudDirectory[number]['threads'][number];
export type RemoteItem = {
  key: string;
  name: string;
  open?: () => Promise<void>;
  edit?: (action: ThreadAction) => Promise<void>;
  canDelete: boolean;
};
type UnifiedItem = { active: boolean; remote?: RemoteItem };
export type ThreadItemContext = { $implicit: ThreadSummary; unified?: UnifiedItem };
type Row = UnifiedItem &
  (
    | { id: string; thread: ThreadSummary }
    | { id: string; thread: null; listing: Listing; status: PkSessionStatus; openRemote: () => Promise<void> }
  );

@Component({
  selector: 'pk-unified-threads',
  imports: [NgTemplateOutlet, PkIcon, PkSessionRow, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './unified-threads.html',
  styleUrl: './unified-threads.css',
})
export class UnifiedThreads {
  readonly query = input.required<string>();
  readonly threadItem = input.required<TemplateRef<ThreadItemContext>>();
  readonly create = output<{ cwd: string; mode?: 'worktree' }>();
  protected readonly directory = inject(MachineDirectory);
  private readonly inbox = inject(ThreadInboxStore);
  private readonly store = inject(ThreadsStore);
  private readonly env = inject(EnvironmentsStore);
  private readonly language = inject(Language);
  protected readonly search = computed(() => this.query().trim().toLowerCase());
  private readonly collapsed = signal(new Set<string>());
  private readonly searchCollapsed = linkedSignal({ source: this.search, computation: () => new Set<string>() });
  private collapseState() {
    return this.search() ? this.searchCollapsed : this.collapsed;
  }
  protected expanded(key: string): boolean {
    return !this.collapseState()().has(key);
  }
  protected toggle(key: string): void {
    this.collapseState().update((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  protected createCloudThread(machine: CloudDirectory[number], project: Project): void {
    if (!this.expanded(project.key)) this.toggle(project.key);
    void this.directory.create(machine, project.name);
  }

  revealProject(cwd: string): void {
    // The rail belongs to this workbench’s owner. Other computers may have the very same path.
    for (const group of this.machines()) {
      const project = group.projects.find((item) => item.ownerCwd === cwd);
      if (!project) continue;
      const next = new Set(this.collapsed());
      next.delete(group.key);
      next.delete(project.key);
      this.collapsed.set(next);
      return;
    }
  }

  private fallback(activity: Listing['activity']): PkSessionStatus {
    if (activity === 'waiting')
      return { kind: activity, tone: 'wait', label: this.language.t('threads.sidebar.waitingForYou') };
    if (activity === 'running')
      return { kind: activity, tone: 'run', label: this.language.t('threads.sidebar.running73989') };
    return { kind: activity, tone: 'muted', label: this.language.t('threads.sidebar.idle') };
  }

  private readonly machines = computed(() => {
    const local = this.env.manager()?.self.instanceId ?? this.env.context.entryId ?? '';
    const owner = this.env.ownerId() ?? local;
    const active = this.directory.active();
    const offline = new Set(this.inbox.offline().map((m) => m.instanceId));
    const groups = new Map<string, Machine>();
    const projects = new Map<string, Project>();
    const machine = (id: string, name: string): Machine => {
      const key = 'peer:' + id;
      const group = groups.get(key) ?? {
        key,
        name: id === local ? (this.directory.entryName() ?? name) : name,
        offline: offline.has(id),
        projects: [],
      };
      groups.set(key, group);
      return group;
    };
    // A folder name is not a project identity. Keep checkout paths scoped to their owner.
    const project = (group: Machine, id: string, name: string, workspace?: Workspace): Project => {
      const key = JSON.stringify([group.key, id]);
      const current = projects.get(key);
      if (current) return current;
      const result: Project = { key, name, branch: workspace?.branch, rows: [] };
      if (workspace && group.key === 'peer:' + owner) {
        result.ownerCwd = workspace.cwd;
        if (!this.directory.browser) result.local = workspace;
      }
      group.projects.push(result);
      projects.set(key, result);
      return result;
    };
    const current = machine(owner, this.env.ownerName() ?? this.language.t('threads.inbox.currentHost'));
    for (const { workspace } of this.store.visibleProjects())
      project(current, workspace.cwd, workspace.name, workspace);
    for (const g of this.env.groups()) {
      if (g.instanceId === owner) continue;
      const group = machine(g.instanceId, g.name);
      if (!group.offline) for (const w of g.projects) if (!w.hidden) project(group, w.cwd, w.name, w);
    }
    const entry = this.directory.browser ? this.directory.entry() : undefined;
    if (entry) current.team = entry.teamName;
    for (const item of this.inbox.unifiedRows()) {
      const group = item.foreign ? machine(item.instanceId, item.host) : current;
      const { thread } = item;
      project(group, thread.cwd, item.project).rows.push({
        id: thread.id,
        thread,
        active: item.foreign
          ? !!active?.peer && active.host === item.instanceId && active.thread === thread.id
          : !active && this.store.selectedId() === thread.id,
        remote: item.foreign
          ? {
              key: 'peer:' + item.key,
              name: item.host,
              open: () => this.openPeer(item),
              canDelete: true,
              edit: async (action) => {
                const result = await this.inbox.editPeer(item, action);
                if (result && (action === 'clone' || action === 'fork')) await this.openPeer(item, result);
              },
            }
          : entry
            ? this.cloudControls(entry, thread.id)
            : undefined,
      });
    }
    // The host resolves these names against its approved Cloud projects. A thread's
    // display label alone never grants access to create in an arbitrary folder.
    if (entry?.connected && entry.threadAccess && !current.offline) {
      for (const name of entry.projects ?? []) {
        const matches = current.projects.filter((p) => p.name === name);
        if (matches.length > 1) continue;
        const folder = matches[0] ?? project(current, 'cloud:' + name, name);
        folder.cloud = entry;
      }
    }
    for (const remote of this.directory.machines()) {
      const key = 'cloud:' + remote.host;
      const group: Machine = {
        key,
        name: remote.name,
        team: remote.teamName,
        offline: !remote.connected,
        projects: [],
      };
      groups.set(key, group);
      if (group.offline) continue;
      if (remote.threadAccess) {
        for (const name of remote.projects ?? []) project(group, name, name).cloud = remote;
      }
      for (const listing of remote.threads) {
        if (listing.archived && !this.store.showArchived()) continue;
        const { id } = listing;
        const thread = this.directory.preview(remote.host, id);
        const selected = !active?.peer && active?.host === remote.host && active.thread === id;
        const openRemote = () => this.directory.open(remote, id);
        const folder = project(group, listing.project ?? '', listing.project ?? this.language.t('shell.app.threads'));
        folder.rows.push(
          thread
            ? {
                id,
                thread,
                active: selected,
                remote: { ...this.cloudControls(remote, id), open: openRemote },
              }
            : { id, thread: null, listing, status: this.fallback(listing.activity), active: selected, openRemote },
        );
      }
    }
    for (const folder of projects.values())
      folder.rows.sort((a, b) => Number(!!b.thread?.pinned) - Number(!!a.thread?.pinned));
    return [...groups.values()];
  });

  protected readonly groups = computed(() => {
    const filter = this.search();
    const matches = (value?: string | null) => value?.toLowerCase().includes(filter);
    return this.machines().flatMap((group) => {
      const all = !filter || matches(group.name) || matches(group.team);
      const projects = all
        ? group.projects
        : group.projects.flatMap((p) => {
            if (matches(p.name) || matches(p.branch)) return [p];
            const rows = p.rows.filter((row) => {
              if (row.thread === null) return matches(row.listing.title) || matches(row.status.label);
              const { thread } = row;
              const summary = summaryLine(this.language.t, thread);
              return (
                matchesThread(thread, filter) ||
                matches(threadLabel(this.language.t, thread)) ||
                matches(thread.worktree?.branch) ||
                matches(summary.kind === 'question' ? summary.question : summary.text)
              );
            });
            return rows.length ? [{ ...p, rows }] : [];
          });
      return all || projects.length
        ? [{ ...group, projects, count: projects.reduce((n, p) => n + p.rows.length, 0) }]
        : [];
    });
  });

  private cloudControls(machine: CloudDirectory[number], id: string): RemoteItem {
    const link = this.directory.link();
    return {
      key: JSON.stringify([link?.origin, link?.id, machine.team, machine.host, id]),
      name: machine.name,
      canDelete: machine.threadAccess === 'manage',
      edit: link && machine.threadAccess ? (action) => this.directory.edit(link, machine, id, action) : undefined,
    };
  }

  private async openPeer(item: InboxItem, thread = item.thread): Promise<void> {
    if (
      !this.inbox.unifiedRows().some((r) => r.foreign && r.instanceId === item.instanceId && r.thread.id === thread.id)
    )
      return;
    await this.directory.openPeer(item.instanceId, item.host, thread.id);
  }
}
