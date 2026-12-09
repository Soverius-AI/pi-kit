import { DecimalPipe } from '@angular/common';
import { Component, computed, inject, input, output, signal } from '@angular/core';
import { PkRemoveTrigger } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { CloudConfirmation } from '@pi-kit/remote-ui';
import { LocalCatalogFit, type LocalHardware, type LocalInstalledModel } from '@pi-kit/remote-workspace/data';

@Component({
  selector: 'pk-local-models-installed',
  imports: [CloudConfirmation, DecimalPipe, PkRemoveTrigger, TranslocoPipe],
  templateUrl: './local-models-installed.html',
  styleUrl: './local-models.css',
  host: { style: 'display: grid; gap: 0.75rem; padding-top: 0.75rem' },
})
export class LocalModelsInstalled {
  readonly models = input.required<readonly LocalInstalledModel[] | null>();
  readonly hardware = input<LocalHardware | null>(null);
  readonly working = input(false);
  readonly problem = input('');
  readonly removeRequested = output<LocalInstalledModel>();
  readonly downloadRequested = output();

  protected readonly locale = inject(Language).locale;
  protected readonly fit = LocalCatalogFit;
  protected readonly removing = signal('');
  protected readonly target = computed(() => this.models()?.find(({ id }) => id === this.removing()) ?? null);
}
