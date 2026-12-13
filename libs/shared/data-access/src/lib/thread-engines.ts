import { computed, inject, Injectable, signal } from '@angular/core';
import { canRunLocalEngines } from '@pi-kit/api';
import { defaultThreadEngine as pi, threadEnginePresets, type ThreadHarness } from '@pi-kit/protocol';
import { AcpProvidersStore } from './acp-providers.store';
import { readStorage, writeStorage } from './store';

const DEFAULT_ENGINE = 'pi-kit.default-engine.v1';
function savedEngine(): string {
  const key = readStorage(DEFAULT_ENGINE);
  return key === 'freehand' || key === 'freehand-extended' ? 'acp:freehand' : (key ?? pi.key);
}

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
      ? threadEnginePresets.filter(
          ({ harness }) => harness.kind !== 'acp' || this.acp.choices().some(({ id }) => id === harness.agentId),
        )
      : [pi],
  );
  readonly defaultEngine = computed(() => this.choices().find((option) => option.key === this.preferred()) ?? pi);

  async forCreation(): Promise<ThreadHarness> {
    // At startup a saved adapter is only known to be unavailable after detection completes.
    const saved = threadEnginePresets.find(({ key }) => key === this.preferred());
    if (this.local && saved?.harness.kind === 'acp' && this.acp.loading()) await this.acp.refresh();
    return this.defaultEngine().harness;
  }

  setDefault(key: string): void {
    if (!this.local || !this.choices().some((option) => option.key === key)) return;
    this.preferred.set(key);
    writeStorage(DEFAULT_ENGINE, key);
  }
}
