import { Component, computed, input, output } from '@angular/core';
import { PkNotice } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import type { WorkspaceLocalRuntime } from '@pi-kit/remote-protocol';
import { LocalServerAddress, type LocalRuntimeTool } from '@pi-kit/remote-workspace/data';

@Component({
  selector: 'pk-local-model-engines',
  imports: [PkNotice, TranslocoPipe],
  templateUrl: './local-model-engines.html',
  styleUrl: './local-models.css',
  host: { style: 'display: grid; gap: 0.75rem; padding-top: 0.75rem' },
})
export class LocalModelEngines {
  readonly status = input.required<WorkspaceLocalRuntime | null>();
  readonly working = input(false);
  readonly refreshing = input(false);
  readonly installRequested = output<LocalRuntimeTool[]>();
  readonly startRequested = output();
  readonly stopRequested = output();
  readonly refreshRequested = output();
  readonly serverChosen = output<string>();

  protected readonly missingTools = computed<LocalRuntimeTool[]>(() => {
    const engine = this.status()?.engine;
    if (!engine) return [];
    return [
      ...(engine.llamaServer ? [] : ['llama.cpp' as const]),
      ...(engine.llamaSwap ? [] : ['llama-swap' as const]),
    ];
  });
  protected readonly serverAddress = computed(() => {
    const managed = this.status()?.managed;
    return managed?.state === 'running' ? LocalServerAddress.managed(managed.listen) : '';
  });
}
