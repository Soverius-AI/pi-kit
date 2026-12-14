import { computed } from '@angular/core';
import { signalStoreFeature, withComputed, withProps, withState } from '@ngrx/signals';
import { CommandAttempts, initialWorkspace, WorkspaceScopes } from './workspace-state';

export function withWorkspaceState() {
  return signalStoreFeature(
    withState(initialWorkspace),
    withProps(() => ({ _scopes: new WorkspaceScopes(), _attempts: new CommandAttempts() })),
    withComputed(({ overview, thread }) => ({
      /**
       * The local ACP agent the open thread runs on its computer, read live from the overview so a
       * thread that changes engine while open follows. Undefined for Pi threads and hosts that do not report engines.
       */
      cloudAcp: computed(() => {
        const current = overview();
        return current?.state === 'online' && current.threads.some((t) => t.id === thread() && t.cloudAcp);
      }),
      localEngine: computed(() => {
        const current = overview();
        const id = thread();
        if (current?.state !== 'online' || !id) return undefined;
        return [...current.threads, ...(current.archivedThreads ?? [])].find((listed) => listed.id === id)?.localEngine;
      }),
    })),
  );
}
