import { signalStore, withHooks } from '@ngrx/signals';
import { withWorkspaceCommands } from './workspace/with-workspace-commands';
import { withWorkspaceConnection } from './workspace/with-workspace-connection';
import { withWorkspaceDrafts } from './workspace/with-workspace-drafts';
import { withWorkspaceSession } from './workspace/with-workspace-session';
import { withWorkspaceState } from './workspace/with-workspace-state';
import { withWorkspaceTranscript } from './workspace/with-workspace-transcript';

export const RemoteWorkspaceStore = signalStore(
  { providedIn: 'root' },
  withWorkspaceState(),
  withWorkspaceConnection(),
  withWorkspaceDrafts(),
  withWorkspaceCommands(),
  withWorkspaceTranscript(),
  withWorkspaceSession(),
  withHooks({ onDestroy: (store) => store.reset() }),
);
export type RemoteWorkspaceStoreType = InstanceType<typeof RemoteWorkspaceStore>;
