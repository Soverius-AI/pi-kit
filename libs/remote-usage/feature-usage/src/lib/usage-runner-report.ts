import { Component, inject, input, output } from '@angular/core';
import { PkEmptyState, PkIcon, PkNotice } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import type { UsageReport } from '@pi-kit/remote-protocol';
import { UsagePresentation } from './usage-presentation';

@Component({
  selector: 'pk-usage-runner-report',
  imports: [PkEmptyState, PkIcon, PkNotice, TranslocoPipe],
  templateUrl: './usage-runner-report.html',
})
export class UsageRunnerReport {
  readonly report = input.required<UsageReport>();
  readonly modelFiltered = input(false);
  readonly clearSource = output<void>();
  protected readonly format = inject(UsagePresentation);
}
