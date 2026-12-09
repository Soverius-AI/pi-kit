import { DecimalPipe } from '@angular/common';
import { Component, computed, inject, input, output } from '@angular/core';
import { PkNotice } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import type { WorkspaceLocalJob } from '@pi-kit/remote-protocol';
import { LocalCatalogFit, LocalRuntimeMonitor } from '@pi-kit/remote-workspace/data';

@Component({
  selector: 'pk-local-model-job',
  imports: [DecimalPipe, PkNotice, TranslocoPipe],
  templateUrl: './local-model-job.html',
  styleUrl: './local-models.css',
  host: { style: 'display: contents' },
})
export class LocalModelJob {
  readonly job = input.required<WorkspaceLocalJob>();
  readonly busy = input(false);
  readonly cancelRequested = output();
  readonly retryRequested = output();
  readonly dismissRequested = output();

  protected readonly locale = inject(Language).locale;
  protected readonly fit = LocalCatalogFit;
  protected readonly view = computed(() => LocalRuntimeMonitor.view(this.job()));
}
