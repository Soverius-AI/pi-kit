import { patchState, signalStoreFeature, type, withMethods, type SignalStoreFeatureType } from '@ngrx/signals';
import type { ModelInfo } from '@pi-kit/protocol';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import type { RemoteCommand, RemoteDialogAnswer } from '@pi-kit/remote-protocol';
import { WorkspaceApi, WorkspaceRequestError } from '../workspace-api';
import {
  CommandAttempts,
  WorkspaceScopes,
  type CommandClaim,
  type ThreadAction,
  type ThreadScope,
} from './workspace-state';
import { withWorkspaceDrafts } from './with-workspace-drafts';

export function withWorkspaceCommands<_>() {
  return signalStoreFeature(
    type<SignalStoreFeatureType<typeof withWorkspaceDrafts>>(),
    withMethods((store) => {
      const scopes = store._scopes;
      /** Prompts, models and branches are Pi's; local engine threads only allow stop, approvals and archive. */
      const piOnly = (action: ThreadAction): boolean =>
        action.type === 'prompt' || action.type === 'setModel' || action.type === 'switchBranch';
      const loadModels = async (scope: ThreadScope): Promise<void> => {
        if (store.localEngine()) return;
        try {
          const result = await WorkspaceApi.sendCommand(
            scope.access,
            scope.host,
            { type: 'models', threadId: scope.thread },
            scope.threadController.signal,
          );
          if (!scopes.currentThread(scope)) return;
          if (result.status === 'models')
            patchState(store, {
              catalog: result.catalog,
              modelsError: result.catalog.models.length ? null : { key: 'cloud.workspace.models.none' },
            });
          if (result.status === 'rejected') patchState(store, { modelsError: { text: result.message } });
        } catch (error) {
          if (scopes.currentThread(scope) && !store._failAccess(scope, error))
            patchState(store, { modelsError: { key: 'cloud.workspace.models.unavailable' } });
        }
      };
      const prepare = (
        scope: ThreadScope,
        action: ThreadAction,
      ): { command: RemoteCommand; settle: CommandClaim['settle'] } => {
        if (action.type === 'stop') return { command: { ...action, threadId: scope.thread }, settle: () => undefined };
        const intent =
          action.type === 'prompt'
            ? JSON.stringify({
                text: action.text,
                branchFrom: action.branchFrom,
                images: store.images().map(({ id }) => id),
              })
            : JSON.stringify(action);
        const { id, settle } = store._attempts.claim(`${WorkspaceScopes.key(scope)}/${action.type}`, intent);
        return { command: { ...action, threadId: scope.thread, operationId: id }, settle };
      };
      const run = async (scope: ThreadScope, action: ThreadAction): Promise<boolean> => {
        const overview = store.overview();
        if (store.commandPending() || overview?.state !== 'online' || overview.canControl === false) return false;
        if (piOnly(action) && store.localEngine()) return false;
        const { command, settle } = prepare(scope, action);
        const clearDraft = action.type === 'prompt' ? store._promptSent(scope, action.text) : undefined;
        try {
          patchState(store, { commandError: null, commandPending: true });
          const result = await WorkspaceApi.sendCommand(
            scope.access,
            scope.host,
            command,
            scope.threadController.signal,
          );
          if (result.status !== 'rejected' || result.delivery !== 'unknown') settle();
          if (result.status === 'accepted') clearDraft?.();
          if (scopes.currentThread(scope) && result.status === 'rejected')
            patchState(store, { commandError: { text: result.message } });
          if (scopes.currentThread(scope) && result.status === 'models')
            patchState(store, { catalog: result.catalog, modelsError: null });
          return result.status === 'accepted' || result.status === 'models';
        } catch (error) {
          if (error instanceof WorkspaceRequestError && CommandAttempts.refusals.includes(error.status)) settle();
          if (scopes.currentThread(scope) && !store._failAccess(scope, error))
            patchState(store, { commandError: CloudProblem.of(error, 'cloud.workspace.problems.command') });
          return false;
        } finally {
          if (scopes.currentThread(scope)) patchState(store, { commandPending: false });
        }
      };
      return {
        _loadModels: loadModels,
        async archiveSession(threadId: string, archived: boolean): Promise<void> {
          const scope = scopes.host;
          if (!scope || !scopes.currentHost(scope))
            throw new CloudProblem({ key: 'cloud.workspace.problems.hostUnavailable' });
          const result = await WorkspaceApi.sendCommand(
            scope.access,
            scope.host,
            { type: 'archive', threadId, archived, operationId: crypto.randomUUID() },
            scope.controller.signal,
          );
          if (result.status !== 'accepted')
            throw new CloudProblem(
              result.status === 'rejected'
                ? { text: result.message }
                : { key: 'cloud.workspace.problems.hostUnconfirmed' },
            );
          if (archived && scopes.currentHost(scope) && store.thread() === threadId) store._closeThread();
        },
        async sendPrompt(): Promise<void> {
          const scope = scopes.thread;
          const text = store.draft().trim();
          const images = store.images().map(({ mimeType, data }) => ({ mimeType, data }));
          const branchFrom = store.branchDraft()?.id;
          if (scope && (text || images.length))
            await run(scope, {
              type: 'prompt',
              text,
              ...(images.length ? { images } : {}),
              ...(branchFrom ? { branchFrom } : {}),
            });
        },
        async loadModels(): Promise<void> {
          if (scopes.thread) await loadModels(scopes.thread);
        },
        async chooseModel(model: Pick<ModelInfo, 'provider' | 'id'>): Promise<boolean> {
          return scopes.thread
            ? run(scopes.thread, { type: 'setModel', provider: model.provider, modelId: model.id })
            : false;
        },
        async switchBranch(target: string): Promise<void> {
          const scope = scopes.thread;
          if (!scope || !(await run(scope, { type: 'switchBranch', target })) || !scopes.currentThread(scope)) return;
          store.cancelBranch();
        },
        async stop(): Promise<void> {
          if (scopes.thread) await run(scopes.thread, { type: 'stop', runId: store.transcript()?.runId });
        },
        async answer(answer: RemoteDialogAnswer): Promise<void> {
          const interrupt = store.transcript()?.interrupt;
          if (scopes.thread && interrupt)
            await run(scopes.thread, {
              type: 'answer',
              interruptId: interrupt.id,
              answer,
            });
        },
      };
    }),
  );
}
