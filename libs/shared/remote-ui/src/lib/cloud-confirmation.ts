import { Component, inject, input, output } from '@angular/core';
import { CloudDialog } from './cloud-dialog';
import { CloudNotices } from './cloud-notices';

@Component({
  selector: 'pk-cloud-confirmation',
  imports: [CloudDialog],
  host: { style: 'display: contents' },
  template: `
    <pk-cloud-dialog
      [heading]="heading()"
      [describedBy]="bodyId"
      [backdropDismisses]="true"
      [busy]="busy()"
      (dismissed)="dismissed.emit()"
    >
      <form class="cloud-confirm" (submit)="confirm($event)">
        <p class="cloud-confirm-body" [id]="bodyId">{{ description() }}</p>
        <ng-content />
        @if (problem()) {
          <p class="cloud-confirm-problem" role="alert">{{ problem() }}</p>
        }
        <div class="dialog-actions">
          <button class="btn btn-sm btn-ghost" type="button" data-cloud-focus (click)="dismissed.emit()">
            {{ cancelLabel() }}
          </button>
          <button
            class="btn btn-sm"
            [class.btn-error]="destructive()"
            [class.btn-primary]="!destructive()"
            type="submit"
          >
            @if (busy()) {
              <span class="loading loading-spinner loading-xs" aria-hidden="true"></span>
            }
            {{ busy() && busyAction() ? busyAction() : action() }}
          </button>
        </div>
      </form>
    </pk-cloud-dialog>
  `,
})
export class CloudConfirmation {
  readonly heading = input.required<string>();
  readonly description = input.required<string>();
  readonly action = input.required<string>();
  readonly cancelLabel = input.required<string>();
  readonly busyAction = input('');
  readonly destructive = input(false);
  readonly busy = input(false);
  readonly problem = input('');
  readonly dismissed = output();
  readonly confirmed = output();

  private static nextId = 0;
  protected readonly bodyId = `cloud-confirm-${++CloudConfirmation.nextId}`;

  constructor() {
    inject(CloudNotices).clear();
  }

  protected confirm(event: Event): void {
    event.preventDefault();
    if (!this.busy()) this.confirmed.emit();
  }
}
