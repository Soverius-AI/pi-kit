import { Component, input, output } from '@angular/core';
import { PkIcon } from '@pi-kit/design-system';
import type { RemoteTranscript } from '@pi-kit/remote-protocol';
import { TranslocoPipe } from '@pi-kit/i18n';

@Component({
  selector: 'pk-workspace-approval',
  imports: [PkIcon, TranslocoPipe],
  templateUrl: './workspace-approval.html',
  styles: [
    `
      :host {
        display: block;
        border: 1px solid color-mix(in srgb, var(--color-warning) 22%, var(--pk-hair));
        border-radius: var(--radius-field);
        background: color-mix(in srgb, var(--color-warning) 8%, var(--pk-sheet));
        padding: 0.75rem;
        margin-bottom: 0.6rem;
      }
      p {
        color: var(--color-warning);
        font-weight: 500;
        margin-bottom: 0.55rem;
      }
    `,
  ],
})
export class WorkspaceApproval {
  readonly request = input.required<NonNullable<RemoteTranscript['interrupt']>>();
  readonly busy = input(false);
  readonly answered = output<{ confirmed: boolean } | { value: string }>();

  protected submit(event: SubmitEvent): void {
    event.preventDefault();
    if (this.busy() || !(event.currentTarget instanceof HTMLFormElement)) return;
    this.answered.emit({ value: String(new FormData(event.currentTarget).get('answer') ?? '') });
  }
}
