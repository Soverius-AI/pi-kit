import { patchState, signalStoreFeature, type, withMethods, type SignalStoreFeatureType } from '@ngrx/signals';
import type { CloudMessage } from '@pi-kit/remote-cloud-http';
import { WorkspaceApi, WorkspaceFrameError, WorkspaceRequestError, type WorkspaceAccess } from '../workspace-api';
import { blankThread, WorkspacePolicy, type HostScope } from './workspace-state';
import { withWorkspaceState } from './with-workspace-state';

export function withWorkspaceConnection<_>() {
  return signalStoreFeature(
    type<SignalStoreFeatureType<typeof withWorkspaceState>>(),
    withMethods((store) => {
      const scopes = store._scopes;
      const closeThread = (): void => {
        scopes.closeThread();
        patchState(store, blankThread);
      };
      const disconnect = (): void => {
        closeThread();
        scopes.closeHost();
        patchState(store, { host: '', overview: null, error: null });
      };
      const fail = (scope: HostScope, detail: CloudMessage): void => {
        closeThread();
        scope.controller.abort();
        patchState(store, { overview: null, error: detail });
      };
      const failAccess = (scope: HostScope, error: unknown): boolean => {
        if (!(error instanceof WorkspaceRequestError)) return false;
        if (error.status === 401) {
          scope.onExpired();
          return true;
        }
        if (error.status !== 403 && error.status !== 404) return false;
        fail(scope, error.detail);
        return true;
      };
      const follow = async (scope: HostScope): Promise<void> => {
        const { signal } = scope.controller;
        while (scopes.currentHost(scope)) {
          try {
            await WorkspaceApi.watchOverview(scope.access, scope.host, signal, (overview) => {
              if (scopes.currentHost(scope)) patchState(store, { overview, error: null });
            });
          } catch (error) {
            if (!scopes.currentHost(scope) || failAccess(scope, error)) return;
            if (error instanceof WorkspaceFrameError) {
              fail(scope, error.detail);
              return;
            }
          }
          if (!scopes.currentHost(scope)) return;
          patchState(store, { overview: null, error: { key: 'cloud.workspace.problems.reconnecting' } });
          await WorkspacePolicy.pause(WorkspacePolicy.reconnectDelayMs, signal);
        }
      };
      return {
        _closeThread: closeThread,
        _failAccess: failAccess,
        followHost(access: WorkspaceAccess, host: string, onExpired: () => void): void {
          const current = scopes.host;
          if (current && scopes.currentHost(current) && current.host === host && current.access === access) return;
          disconnect();
          if (!host) return;
          const scope = scopes.openHost(access, host, onExpired);
          patchState(store, { host });
          void follow(scope);
        },
        disconnect,
      };
    }),
  );
}
