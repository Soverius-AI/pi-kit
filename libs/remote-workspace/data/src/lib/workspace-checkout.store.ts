import { patchState, signalStore, withHooks, withMethods, withState } from '@ngrx/signals';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import type { WorkspaceCloneRequest, WorkspaceCloneState } from '@pi-kit/remote-protocol';
import { WorkspacePolicy } from './workspace/workspace-state';
import { WorkspaceCheckoutApi } from './workspace-checkout';

export class CheckoutPolicy {
  static readonly pollMs = 1500;
  static readonly followMs = 150_000;
}

export const WorkspaceCheckoutStore = signalStore(
  withState({ progress: null as WorkspaceCloneState | null, starting: false }),
  withMethods((store) => {
    const scope = new AbortController();
    const { signal } = scope;

    return {
      async clone(host: string, request: WorkspaceCloneRequest): Promise<string | undefined> {
        if (store.starting() || store.progress()?.state === 'cloning') return undefined;
        const api = new WorkspaceCheckoutApi(host);
        const id = { project: request.project, operationId: request.operationId };
        let state: WorkspaceCloneState;
        patchState(store, { progress: null, starting: true });
        try {
          try {
            state = await api.start(request, signal);
          } catch (error) {
            state = await api.progress(id, signal).catch(() => ({ state: 'unknown' }));
            if (state.state === 'unknown') throw error;
          }
          patchState(store, { progress: state, starting: false });
          const deadline = Date.now() + CheckoutPolicy.followMs;
          while (state.state === 'cloning' && Date.now() < deadline && !signal.aborted) {
            await WorkspacePolicy.pause(CheckoutPolicy.pollMs, signal);
            if (signal.aborted) return undefined;
            state = await api.progress(id, signal);
            patchState(store, { progress: state });
          }
        } catch (error) {
          if (signal.aborted) return undefined;
          patchState(store, { progress: null });
          throw new CloudProblem(CloudProblem.of(error, 'cloud.workspace.checkout.unconfirmed'));
        } finally {
          patchState(store, { starting: false });
        }
        if (signal.aborted) return undefined;
        if (state.state === 'ready') return request.project;
        if (state.state === 'failed') throw new CloudProblem({ text: state.message });
        patchState(store, { progress: null });
        throw new CloudProblem({ key: 'cloud.workspace.checkout.statusUnavailable' });
      },
      cancel(): void {
        scope.abort();
      },
    };
  }),
  withHooks({ onDestroy: (store) => store.cancel() }),
);
