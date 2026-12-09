import { Component, input, output, signal } from '@angular/core';
import { TranslocoPipe } from '@pi-kit/i18n';
import type { CloudMessage } from '@pi-kit/remote-cloud-http';
import { RunnerJobRequest, type RunnerGroupRecord, type RunnerJobDraft } from '@pi-kit/remote-runners/data';
import { CloudDialog, CloudTextPipe } from '@pi-kit/remote-ui';
import { RunnerForm } from './runner-form';

@Component({
  selector: 'pk-runner-job-editor',
  imports: [CloudDialog, CloudTextPipe, TranslocoPipe],
  templateUrl: './runner-job-editor.html',
})
export class RunnerJobEditor {
  readonly group = input.required<RunnerGroupRecord>();
  readonly busy = input(false);
  readonly problem = input<CloudMessage | null>(null);
  readonly submitted = output<RunnerJobDraft>();
  readonly dismissed = output();
  protected readonly invalid = signal<CloudMessage | null>(null);

  protected submit(event: SubmitEvent): void {
    const fields = RunnerForm.fields(event);
    if (!fields) return;
    const job = RunnerJobRequest.draft.safeParse({
      groupId: this.group().id,
      repository: RunnerForm.text(fields, 'repository'),
      commit: RunnerForm.text(fields, 'commit'),
      branch: RunnerForm.text(fields, 'branch'),
      labels: RunnerForm.entries(fields, 'labels'),
      title: RunnerForm.text(fields, 'title'),
      instruction: RunnerForm.text(fields, 'instruction'),
    });
    this.invalid.set(job.success ? null : { key: 'cloud.runners.job.invalid' });
    if (job.success) this.submitted.emit(job.data);
  }
}
