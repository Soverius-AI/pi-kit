import { DecimalPipe } from '@angular/common';
import { Component, OnDestroy, OnInit, computed, effect, inject, input, output, signal } from '@angular/core';
import { PkNotice, PkTabPanel, PkTabs } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { CloudTextPipe } from '@pi-kit/remote-ui';
import {
  LocalCatalogFit,
  LocalModelLibrary,
  LocalRuntimeMonitor,
  type LocalCandidate,
  type LocalInstalledModel,
} from '@pi-kit/remote-workspace/data';
import { LocalModelDownload } from './local-model-download';
import { LocalModelEngines } from './local-model-engines';
import { LocalModelJob } from './local-model-job';
import { LocalModelsInstalled } from './local-models-installed';

@Component({
  selector: 'pk-local-model-manager',
  imports: [
    DecimalPipe,
    PkNotice,
    PkTabs,
    PkTabPanel,
    TranslocoPipe,
    CloudTextPipe,
    LocalModelJob,
    LocalModelsInstalled,
    LocalModelDownload,
    LocalModelEngines,
  ],
  templateUrl: './local-model-manager.html',
  host: { style: 'display: grid; gap: 0.75rem' },
})
export class LocalModelManager implements OnInit, OnDestroy {
  readonly host = input.required<string>();
  readonly useServer = output<string>();

  protected readonly locale = inject(Language).locale;
  protected readonly fit = LocalCatalogFit;
  protected readonly tab = signal('installed');
  protected readonly runtime = LocalRuntimeMonitor.on(this.host);
  protected readonly library = LocalModelLibrary.on(this.host);
  protected readonly working = computed(() => {
    const job = this.runtime.status()?.job;
    return this.library.busy() || this.runtime.busy() || (!!job && LocalRuntimeMonitor.view(job).active);
  });

  constructor() {
    effect(() => {
      if (this.runtime.finished()) void this.library.read();
    });
  }

  ngOnInit(): void {
    void this.runtime.refresh();
    void this.library.read();
  }

  ngOnDestroy(): void {
    this.library.stop();
    this.runtime.stop();
  }

  protected download(candidate: LocalCandidate): void {
    void this.runtime.download(candidate.id);
  }

  protected remove(model: LocalInstalledModel): void {
    void this.library.remove(model);
  }
}
