import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { EnvironmentsStore } from '@pi-kit/data-access';
import { PkIcon } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { MachineDirectory, ThreadInboxStore, ThreadsStore, type InboxItem } from '@pi-kit/threads/data';
import type { CloudTarget } from '@pi-kit/remote-protocol';

type Machine = { key: string; name: string; team?: string; offline: boolean; rows: Row[] };
type Row = {
  id: string;
  title: string;
  project?: string;
  status: string;
  active: boolean;
  source: InboxItem | CloudTarget;
};

@Component({
  selector: 'pk-unified-threads',
  imports: [PkIcon, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './unified-threads.html',
  styleUrl: './unified-threads.css',
})
export class UnifiedThreads {
  readonly query = input.required<string>();
  readonly selected = output<string>();
  protected readonly directory = inject(MachineDirectory);
  private readonly inbox = inject(ThreadInboxStore);
  private readonly store = inject(ThreadsStore);
  private readonly env = inject(EnvironmentsStore);
  private readonly language = inject(Language);
  protected readonly groups = computed(() => {
    const filter = this.query().trim().toLowerCase();
    const matches = (value?: string) => value?.toLowerCase().includes(filter);
    const local = this.env.manager()?.self.instanceId ?? this.env.context.entryId ?? '';
    const owner = this.env.ownerId() ?? local;
    const offline = new Set(this.inbox.offline().map((m) => m.instanceId));
    const groups = new Map<string, Machine>();
    const add = (id: string, name: string) => {
      const key = 'peer:' + id;
      const group = {
        key,
        name: id === local ? (this.directory.entryName() ?? name) : name,
        offline: offline.has(id),
        rows: [] as Row[],
      };
      groups.set(id, group);
      return group;
    };
    add(owner, this.env.ownerName() ?? this.language.t('threads.inbox.currentHost'));
    for (const g of this.env.groups()) if (!groups.has(g.instanceId)) add(g.instanceId, g.name);
    for (const item of this.inbox.rows()) {
      const id = item.foreign ? item.instanceId : owner;
      const group = groups.get(id) ?? add(id, item.host);
      group.rows.push({
        id: item.thread.id,
        title: item.title,
        project: item.project,
        status: item.kind,
        active: !item.foreign && this.store.selectedId() === item.thread.id,
        source: item,
      });
    }
    const result = [...groups.values()];
    for (const machine of this.directory.machines()) {
      result.push({
        key: 'cloud:' + machine.host,
        name: machine.name,
        team: machine.teamName,
        offline: !machine.connected,
        rows: machine.threads.map((t) => ({
          id: t.id,
          title: t.title,
          project: t.project,
          status: t.activity,
          active: false,
          source: machine,
        })),
      });
    }
    if (!filter) return result;
    return result.flatMap((g) => {
      if (matches(g.name) || matches(g.team)) return [g];
      const rows = g.rows.filter((row) => matches(row.title) || matches(row.project));
      return rows.length ? [{ ...g, rows }] : [];
    });
  });
  protected open(row: Row): void {
    const item = row.source;
    if (!('instanceId' in item)) {
      void this.directory.open(item, row.id);
      return;
    }
    if (!this.inbox.rows().some((r) => r.key === item.key && r.foreign === item.foreign)) return;
    if (item.foreign) void this.env.navigate({ instanceId: item.instanceId, threadId: row.id, cwd: item.thread.cwd });
    else this.selected.emit(row.id);
  }
}
