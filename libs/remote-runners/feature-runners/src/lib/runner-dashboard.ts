import { DatePipe } from '@angular/common';
import { Component, inject, input, output } from '@angular/core';
import { PkIcon, PkNotice, PkRemoveTrigger } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import type {
  RunnerGroupRecord,
  RunnerJobRecord,
  RunnerJobRecordDetail,
  RunnerMachineRecord,
} from '@pi-kit/remote-runners/data';
import type { RunnerConfirmation } from './runner-confirmation';
import { RunnerJobDetail } from './runner-job-detail';
import { RunnerLabels } from './runner-labels';

@Component({
  selector: 'pk-runner-dashboard',
  host: { style: 'display: contents' },
  imports: [DatePipe, PkIcon, PkNotice, PkRemoveTrigger, RunnerJobDetail, TranslocoPipe],
  templateUrl: './runner-dashboard.html',
})
export class RunnerDashboard {
  readonly groups = input.required<readonly RunnerGroupRecord[]>();
  readonly group = input.required<RunnerGroupRecord>();
  readonly runners = input.required<readonly RunnerMachineRecord[]>();
  readonly jobs = input.required<readonly RunnerJobRecord[]>();
  readonly jobId = input('');
  readonly job = input<RunnerJobRecordDetail>();
  readonly jobLoading = input(false);
  readonly jobFailed = input(false);
  readonly owner = input(false);
  readonly canRun = input(false);
  readonly busy = input(false);
  readonly groupPicked = output<string>();
  readonly jobPicked = output<string>();
  readonly machineChanged = output<{ id: string; action: 'drain' | 'resume' }>();
  readonly confirmationRequested = output<RunnerConfirmation>();
  protected readonly locale = inject(Language).locale;
  protected readonly labels = RunnerLabels;
}
