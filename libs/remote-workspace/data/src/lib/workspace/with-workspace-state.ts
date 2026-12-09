import { signalStoreFeature, withProps, withState } from '@ngrx/signals';
import { CommandAttempts, initialWorkspace, WorkspaceScopes } from './workspace-state';

export function withWorkspaceState() {
  return signalStoreFeature(
    withState(initialWorkspace),
    withProps(() => ({ _scopes: new WorkspaceScopes(), _attempts: new CommandAttempts() })),
  );
}
