import { Component, inject, input, output, signal } from '@angular/core';
import { RemoteAccessStore } from '@pi-kit/remote-access/data';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import { CloudDialog, CloudTextPipe } from '@pi-kit/remote-ui';

@Component({
  selector: 'pk-pair-device-dialog',
  imports: [CloudDialog, CloudTextPipe, TranslocoPipe],
  template: `
    <pk-cloud-dialog
      [heading]="'cloud.access.pairing.heading' | transloco"
      [closeLabel]="'cloud.common.close' | transloco"
      [description]="'cloud.access.pairing.help' | transloco"
      [busy]="access.connecting()"
      [problem]="problem() | cloudText"
      (dismissed)="closed.emit()"
    >
      <form class="dialog-fields" (submit)="pair($event)">
        @if (native()) {
          <label class="field-group">
            {{ 'cloud.access.pairing.relay' | transloco }}
            <input
              class="input"
              name="origin"
              type="url"
              required
              [placeholder]="'cloud.access.pairing.relayPlaceholder' | transloco"
            />
          </label>
        }
        <label class="field-group">
          {{ 'cloud.access.pairing.code' | transloco }}
          <input
            class="input"
            name="code"
            type="password"
            maxlength="43"
            required
            autocomplete="off"
            spellcheck="false"
          />
        </label>
        <div class="dialog-actions">
          <button type="button" class="btn" [disabled]="access.connecting()" (click)="closed.emit()">
            {{ 'cloud.common.cancel' | transloco }}
          </button>
          <button type="submit" class="btn btn-primary" [disabled]="access.connecting()">
            {{ (access.connecting() ? 'cloud.access.pairing.pairing' : 'cloud.access.pairing.submit') | transloco }}
          </button>
        </div>
      </form>
    </pk-cloud-dialog>
  `,
})
export class PairDeviceDialog {
  readonly native = input.required<boolean>();
  readonly closed = output();
  readonly paired = output();
  protected readonly access = inject(RemoteAccessStore);
  protected readonly problem = signal<CloudMessage | null>(null);

  protected async pair(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (this.access.connecting() || !(event.currentTarget instanceof HTMLFormElement)) return;
    const values = new FormData(event.currentTarget);
    const origin = this.native() ? String(values.get('origin') ?? '').trim() : location.origin;
    this.problem.set(null);
    try {
      await this.access.pair(origin, String(values.get('code') ?? ''));
    } catch (error) {
      this.problem.set(CloudProblem.of(error, 'cloud.access.pairing.unreachable'));
      return;
    }
    this.paired.emit();
  }
}
