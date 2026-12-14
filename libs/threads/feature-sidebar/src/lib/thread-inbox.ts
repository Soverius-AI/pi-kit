import { DatePipe } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  output,
  viewChild,
} from '@angular/core';
import { EnvironmentsStore } from '@pi-kit/data-access';
import { PkIcon } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { MachineDirectory, ThreadInboxStore, type InboxItem } from '@pi-kit/threads/data';

@Component({
  selector: 'pk-thread-inbox',
  imports: [DatePipe, PkIcon, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './thread-inbox.html',
  styleUrl: './thread-inbox.css',
})
export class ThreadInbox {
  protected readonly inbox = inject(ThreadInboxStore);
  protected readonly environments = inject(EnvironmentsStore);
  private readonly machines = inject(MachineDirectory);
  readonly selected = output<string>();
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly views = ['attention', 'all', 'snoozed', 'settled'] as const;

  constructor() {
    afterNextRender(() => this.dialog().nativeElement.showModal());
  }

  protected close(): void {
    this.dialog().nativeElement.close();
    this.inbox.close();
  }

  protected open(item: InboxItem): void {
    if (!this.inbox.rows().some((row) => row.key === item.key && row.foreign === item.foreign)) return;
    this.close();
    if (item.foreign && this.machines.unified()) {
      void this.machines.openPeer(item.instanceId, item.host, item.thread.id);
    } else if (item.foreign) {
      void this.environments.navigate({ instanceId: item.instanceId, threadId: item.thread.id, cwd: item.thread.cwd });
    } else {
      this.selected.emit(item.thread.id);
    }
  }

  protected snooze(item: InboxItem, select: HTMLSelectElement): void {
    const minutes = Number(select.value);
    select.value = '';
    if (minutes > 0) this.inbox.triage(item, minutes * 60_000);
  }
}
