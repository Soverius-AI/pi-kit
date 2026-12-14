import { patchState, signalStoreFeature, type, withMethods, type SignalStoreFeatureType } from '@ngrx/signals';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import { WorkspaceApi, WorkspaceFrameError } from '../workspace-api';
import { WorkspacePolicy, WorkspaceTranscript, type ThreadScope } from './workspace-state';
import { withWorkspaceCommands } from './with-workspace-commands';

export function withWorkspaceTranscript<_>() {
  return signalStoreFeature(
    type<SignalStoreFeatureType<typeof withWorkspaceCommands>>(),
    withMethods((store) => {
      const scopes = store._scopes;
      const loadBranches = async (scope: ThreadScope): Promise<void> => {
        if (store.localEngine()) {
          patchState(store, { branches: [] });
          return;
        }
        try {
          const result = await WorkspaceApi.sendCommand(
            scope.access,
            scope.host,
            { type: 'branches', threadId: scope.thread },
            scope.threadController.signal,
          );
          if (scopes.currentThread(scope) && result.status === 'branches')
            patchState(store, { branches: result.branches });
        } catch (error) {
          if (scopes.currentThread(scope)) store._failAccess(scope, error);
        }
      };
      const follow = async (scope: ThreadScope): Promise<void> => {
        const { signal } = scope.threadController;
        while (scopes.currentThread(scope)) {
          const overview = store.overview();
          if (overview?.state === 'online' && overview.canStreamChat) {
            try {
              await WorkspaceApi.watchChat(scope.access, scope.host, scope.thread, signal, (frame) => {
                if (!scopes.currentThread(scope)) return;
                patchState(store, {
                  transcript: WorkspaceTranscript.update(store.transcript(), frame),
                  transcriptError: null,
                });
                if (overview.canUseDesktopChat && frame.type === 'snapshot' && !frame.transcript.running)
                  void loadBranches(scope);
              });
            } catch (error) {
              if (!scopes.currentThread(scope) || store._failAccess(scope, error)) return;
              if (error instanceof WorkspaceFrameError) {
                patchState(store, { transcriptError: error.detail });
                return;
              }
            }
            if (!scopes.currentThread(scope)) return;
          }
          try {
            const result = await WorkspaceApi.sendCommand(
              scope.access,
              scope.host,
              { type: 'transcript', threadId: scope.thread },
              signal,
            );
            if (!scopes.currentThread(scope)) return;
            if (result.status === 'transcript') {
              patchState(store, { transcript: result.transcript, transcriptError: null });
            } else if (result.status === 'rejected') {
              patchState(store, { transcript: null, transcriptError: { text: result.message } });
            }
          } catch (error) {
            if (!scopes.currentThread(scope) || store._failAccess(scope, error)) return;
            patchState(store, { transcriptError: CloudProblem.of(error, 'cloud.workspace.problems.transcript') });
          }
          await WorkspacePolicy.pause(WorkspacePolicy.transcriptPollMs, signal);
        }
      };
      let watched = true;
      return {
        selectThread(thread: string, watch = true): void {
          if (store.thread() === thread && (!thread || watched === watch)) return;
          store._closeThread();
          const scope = thread ? scopes.openThread(thread) : undefined;
          if (!scope) return;
          patchState(store, { thread });
          store._restoreDraft(scope);
          watched = watch;
          if (!watch) return;
          const overview = store.overview();
          if (overview?.state === 'online' && overview.canUseDesktopChat) void store._loadModels(scope);
          void follow(scope);
        },
      };
    }),
  );
}
