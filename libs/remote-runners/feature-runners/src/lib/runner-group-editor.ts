import { Component, input, output, signal } from '@angular/core';
import { TranslocoPipe } from '@pi-kit/i18n';
import type { CloudMessage } from '@pi-kit/remote-cloud-http';
import { RunnerGroupInput } from '@pi-kit/remote-protocol';
import { CloudDialog, CloudTextPipe } from '@pi-kit/remote-ui';
import { RunnerForm } from './runner-form';

@Component({
  selector: 'pk-runner-group-editor',
  imports: [CloudDialog, CloudTextPipe, TranslocoPipe],
  templateUrl: './runner-group-editor.html',
})
export class RunnerGroupEditor {
  readonly busy = input(false);
  readonly problem = input<CloudMessage | null>(null);
  readonly submitted = output<RunnerGroupInput>();
  readonly dismissed = output();
  protected readonly invalid = signal<CloudMessage | null>(null);

  protected submit(event: SubmitEvent): void {
    const fields = RunnerForm.fields(event);
    if (!fields) return;
    const group = RunnerGroupInput.safeParse({
      name: RunnerForm.text(fields, 'name'),
      mode: RunnerForm.text(fields, 'mode'),
      repositories: RunnerForm.entries(fields, 'repositories'),
      concurrency: Number(RunnerForm.text(fields, 'concurrency')),
    });
    this.invalid.set(group.success ? null : { key: 'cloud.runners.group.invalid' });
    if (group.success) this.submitted.emit(group.data);
  }
}
