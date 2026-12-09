import { DecimalPipe } from '@angular/common';
import { Component, inject, input, output, signal } from '@angular/core';
import { PkNotice } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import {
  LocalCatalogFit,
  type LocalCandidate,
  type LocalCatalog,
  type LocalHardware,
} from '@pi-kit/remote-workspace/data';

@Component({
  selector: 'pk-local-model-download',
  imports: [DecimalPipe, PkNotice, TranslocoPipe],
  templateUrl: './local-model-download.html',
  styleUrl: './local-models.css',
  host: { style: 'display: grid; gap: 0.75rem; padding-top: 0.75rem' },
})
export class LocalModelDownload {
  readonly hardware = input<LocalHardware | null>(null);
  readonly catalog = input<LocalCatalog | null>(null);
  readonly searching = input(false);
  readonly working = input(false);
  readonly unsupported = input(false);
  readonly searchRequested = output<string>();
  readonly downloadRequested = output<LocalCandidate>();
  readonly enginesRequested = output();

  protected readonly locale = inject(Language).locale;
  protected readonly fit = LocalCatalogFit;
  protected readonly selected = signal<LocalCandidate | null>(null);
  protected readonly reviewed = signal(false);

  protected search(event: SubmitEvent): void {
    event.preventDefault();
    if (!(event.currentTarget instanceof HTMLFormElement)) return;
    this.searchRequested.emit(String(new FormData(event.currentTarget).get('query') ?? ''));
  }

  protected review(candidate: LocalCandidate | null): void {
    this.selected.set(candidate);
    this.reviewed.set(false);
  }

  protected checked(event: Event): void {
    if (event.target instanceof HTMLInputElement) this.reviewed.set(event.target.checked);
  }

  protected download(candidate: LocalCandidate): void {
    if (!this.reviewed()) return;
    this.selected.set(null);
    this.downloadRequested.emit(candidate);
  }
}
