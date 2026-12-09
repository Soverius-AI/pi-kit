import { DatePipe } from '@angular/common';
import { Component, inject, input, output } from '@angular/core';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import type { RunnerAttemptFacts } from '@pi-kit/remote-protocol';
import type { RunnerJobRecordDetail } from '@pi-kit/remote-runners/data';
import { CloudUsageFormatter } from '@pi-kit/remote-ui';
import type { RunnerConfirmation } from './runner-confirmation';
import { RunnerLabels } from './runner-labels';

@Component({
  selector: 'pk-runner-job-detail',
  host: { style: 'display: contents' },
  imports: [DatePipe, TranslocoPipe],
  templateUrl: './runner-job-detail.html',
})
export class RunnerJobDetail {
  readonly detail = input.required<RunnerJobRecordDetail>();
  readonly owner = input(false);
  readonly canRun = input(false);
  readonly busy = input(false);
  readonly confirmationRequested = output<RunnerConfirmation>();
  private readonly language = inject(Language);
  protected readonly locale = this.language.locale;
  protected readonly usageFormat = inject(CloudUsageFormatter);
  protected readonly labels = RunnerLabels;

  protected attemptState(state: string): string {
    return RunnerLabels.attempt(state);
  }

  protected duration(from: string, to: string): string {
    return this.usageFormat.duration(Date.parse(to) - Date.parse(from));
  }

  protected attemptUsage(attempt: RunnerAttemptFacts): string {
    switch (attempt.coverage) {
      case 'measured': {
        const usage = attempt.usage;
        if (!usage) return this.language.t('cloud.runners.attempt.usage.measuredOnly');
        const format = this.usageFormat;
        return this.language.t('cloud.runners.attempt.usage.measured', {
          requests: format.count(usage.requests),
          tokens: format.count(format.tokens(usage)),
          cost: format.cost(usage),
        });
      }
      case 'pending':
        return this.language.t('cloud.runners.attempt.usage.pending');
      case 'missing':
        return this.language.t('cloud.runners.attempt.usage.missing');
      case 'not_reported':
        return this.language.t('cloud.runners.attempt.usage.notReported');
      case 'legacy':
        return this.language.t('cloud.runners.attempt.usage.legacy');
      default:
        return '';
    }
  }
}
