import { computed, inject, Injectable, signal } from '@angular/core';
import { canRunLocalEngines } from '@pi-kit/api';
import { harnessName, type ThreadHarness } from '@pi-kit/protocol';
import { AcpProvidersStore } from './acp-providers.store';
import { readStorage, writeStorage } from './store';

const DEFAULT_ENGINE = 'pi-kit.default-engine.v1';
export const engineKey = (harness?: ThreadHarness) =>
  harness?.kind === 'acp'
    ? 'acp:' + harness.agentId
    : harness?.kind === 'freehand' && harness.extended
      ? 'freehand-extended'
      : (harness?.kind ?? 'pi');

function choice(harness: ThreadHarness) {
  return { key: engineKey(harness), name: harnessName(harness), harness };
}
const pi = choice({ kind: 'pi' });
const extended = choice({ kind: 'freehand', extended: true });
const freehand = choice({ kind: 'freehand' });

/** The local host owns adapter detection. Only user-created threads use this preference. */
@Injectable({ providedIn: 'root' })
export class ThreadEngines {
  /** False on paired devices, the owner's relayed browser, Cloud workbenches and peers: the saved default falls back to Pi. */
  readonly local = canRunLocalEngines();
  readonly acp = inject(AcpProvidersStore);
  private readonly preferred = signal(readStorage(DEFAULT_ENGINE) ?? pi.key);
  readonly choices = computed(() =>
    this.local
      ? [pi, freehand, extended, ...this.acp.choices().map((agent) => choice({ kind: 'acp', agentId: agent.id }))]
      : [pi],
  );
  readonly defaultEngine = computed(() => this.choices().find((option) => option.key === this.preferred()) ?? pi);

  async forCreation(): Promise<ThreadHarness> {
    // At startup a saved adapter is only known to be unavailable after detection completes.
    if (this.preferred().startsWith('acp:') && this.acp.loading()) await this.acp.refresh();
    return this.defaultEngine().harness;
  }

  setDefault(key: string): void {
    if (!this.local || !this.choices().some((option) => option.key === key)) return;
    this.preferred.set(key);
    writeStorage(DEFAULT_ENGINE, key);
  }
}
