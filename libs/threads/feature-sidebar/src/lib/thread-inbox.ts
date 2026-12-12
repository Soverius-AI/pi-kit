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
import { ThreadInboxStore, type InboxItem } from '@pi-kit/threads/data';

@Component({
  selector: 'pk-thread-inbox',
  imports: [DatePipe, PkIcon, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './thread-inbox.html',
  styles: `
    dialog {
      width: min(45rem, calc(100vw - 1.5rem));
      max-height: min(80dvh, 48rem);
      margin: auto;
      padding: 0;
      border-radius: 1rem;
      color: inherit;
    }
    dialog::backdrop {
      background: rgb(0 0 0 / 40%);
    }
    .content {
      display: flex;
      flex-direction: column;
      max-height: inherit;
    }
    .rows {
      min-height: 0;
      overflow: auto;
      overscroll-behavior: contain;
    }
    .item {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: start;
      gap: 0.625rem;
    }
    .item:hover {
      background: var(--color-base-200);
    }
    .inbox-status {
      flex-shrink: 0;
      font-size: 0.75rem;
    }
    .inbox-status[data-kind='waiting'] {
      color: var(--color-warning);
    }
    .inbox-status[data-kind='error'] {
      color: var(--color-error);
    }
    .inbox-status[data-kind='unread'] {
      color: var(--color-primary);
    }
    .choices {
      grid-column: 1/-1;
    }
    @media (max-width: 35rem) {
      .item {
        grid-template-columns: minmax(0, 1fr);
      }
      .actions {
        justify-self: end;
      }
    }
  `,
})
export class ThreadInbox {
  protected readonly inbox = inject(ThreadInboxStore);
  protected readonly environments = inject(EnvironmentsStore);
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
    if (item.localOnly || !this.inbox.rows().some((row) => row.key === item.key && row.foreign === item.foreign))
      return;
    this.close();
    if (item.foreign) {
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
