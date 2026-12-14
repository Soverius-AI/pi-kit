import { computed, inject, Injectable, signal } from '@angular/core';
import { canRunLocalEngines } from '@pi-kit/api';
import { defaultThreadEngine as pi, threadEnginePreset, harnessName, type ThreadHarness } from '@pi-kit/protocol';
import { AcpProvidersStore, DEFAULT_ENGINE, savedEngine } from './acp-providers.store';
import { writeStorage } from './store';

export { harnessKey as engineKey } from '@pi-kit/protocol';

/** The local host owns adapter detection. Only user-created threads use this preference. */
@Injectable({ providedIn: 'root' })
export class ThreadEngines {
  /** False on paired devices, the owner's relayed browser, Cloud workbenches and peers: the saved default falls back to Pi. */
  readonly local = canRunLocalEngines();
  readonly acp = inject(AcpProvidersStore);
  private readonly preferred = signal(savedEngine());
  readonly choices = computed(() =>
    this.local
      ? [pi, ...this.acp.choices().map(({ id, name }) => threadEnginePreset({ kind: 'acp', agentId: id }, name))]
      : [pi],
  );
  readonly defaultEngine = computed(() => this.choices().find((option) => option.key === this.preferred()) ?? pi);

  async forCreation(): Promise<ThreadHarness> {
    // At startup a saved adapter is only known to be unavailable after detection completes.
    if (this.local && this.preferred().startsWith('acp:') && this.acp.loading()) await this.acp.refresh();
    return this.defaultEngine().harness;
  }

  readonly name = (harness?: ThreadHarness): string => {
    if (harness?.kind === 'acp' && harness.agentId.startsWith('custom-'))
      return this.acp.providers().find((p) => p.id === harness.agentId)?.name ?? 'ACP';
    return harnessName(harness);
  };

  setDefault(key: string): void {
    if (!this.local || !this.choices().some((option) => option.key === key)) return;
    this.preferred.set(key);
    writeStorage(DEFAULT_ENGINE, key);
  }
}
