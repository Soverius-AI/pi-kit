import { patchState, signalStoreFeature, type, withMethods, type SignalStoreFeatureType } from '@ngrx/signals';
import type { CloudMessage } from '@pi-kit/remote-cloud-http';
import { REMOTE_ATTACHMENT_BYTES, REMOTE_ATTACHMENT_COUNT, type RemoteAttachment } from '@pi-kit/remote-protocol';
import { WorkspaceDrafts, WorkspaceScopes, type DraftImage, type ThreadScope } from './workspace-state';
import { withWorkspaceConnection } from './with-workspace-connection';

export function withWorkspaceDrafts<_>() {
  return signalStoreFeature(
    type<SignalStoreFeatureType<typeof withWorkspaceConnection>>(),
    withMethods((store) => {
      const scopes = store._scopes;
      const drafts = new WorkspaceDrafts();
      const updateDraft = (value: string): void => {
        if (!scopes.thread) return;
        patchState(store, { draft: value });
        drafts.setText(WorkspaceScopes.key(scopes.thread), value);
      };
      const saveImages = (scope: ThreadScope, images: readonly DraftImage[]): void => {
        drafts.setImages(WorkspaceScopes.key(scope), images);
        if (scopes.currentThread(scope)) patchState(store, { images });
      };
      const leave = (): void => {
        store.disconnect();
        store._attempts.clear();
      };
      return {
        _restoreDraft(scope: ThreadScope): void {
          const key = WorkspaceScopes.key(scope);
          patchState(store, {
            draft: drafts.text(key),
            images: drafts.imagesOf(key),
            branchDraft: drafts.branch(key),
          });
        },
        _promptSent(scope: ThreadScope, text: string): () => void {
          const key = WorkspaceScopes.key(scope);
          const clear = drafts.sent(key, text);
          return () => {
            if (clear() && scopes.thread && WorkspaceScopes.key(scopes.thread) === key)
              patchState(store, { draft: '', branchDraft: null, images: [] });
          };
        },
        updateDraft,
        beginBranch(id: string, text: string, restored: readonly RemoteAttachment[] = []): void {
          const scope = scopes.thread;
          const row = store.branches().find((branch) => branch.id === id);
          if (!scope || !row || store.commandPending() || store.transcript()?.running) return;
          const branchDraft = { id, turn: row.turn };
          drafts.setBranch(WorkspaceScopes.key(scope), branchDraft);
          patchState(store, { branchDraft });
          if (restored.length)
            saveImages(
              scope,
              restored.map((image) => ({
                ...image,
                id: crypto.randomUUID(),
                name: '',
                bytes: (image.data.length * 3) / 4,
              })),
            );
          updateDraft(text);
        },
        cancelBranch(): void {
          if (!scopes.thread) return;
          drafts.setBranch(WorkspaceScopes.key(scopes.thread), null);
          patchState(store, { branchDraft: null });
        },
        captureDraft(): () => boolean {
          const scope = scopes.thread;
          return () => !!scope && scopes.currentThread(scope);
        },
        addImages(images: readonly DraftImage[]): void {
          if (!scopes.thread || store.commandPending()) return;
          const next = [...store.images(), ...images];
          if (
            next.length > REMOTE_ATTACHMENT_COUNT ||
            next.reduce((bytes, image) => bytes + image.bytes, 0) > REMOTE_ATTACHMENT_BYTES
          ) {
            patchState(store, { attachmentError: { key: 'cloud.workspace.attachments.limit' } });
            return;
          }
          saveImages(scopes.thread, next);
          patchState(store, { attachmentError: null });
        },
        removeImage(id: string): void {
          if (!scopes.thread || store.commandPending()) return;
          saveImages(
            scopes.thread,
            store.images().filter((image) => image.id !== id),
          );
          patchState(store, { attachmentError: null });
        },
        attachmentProblem(message: CloudMessage): void {
          patchState(store, { attachmentError: message });
        },
        suspend(owner: string): void {
          leave();
          drafts.suspend(owner);
        },
        resume(owner: string): void {
          if (drafts.resume(owner) && scopes.thread)
            patchState(store, { draft: drafts.text(WorkspaceScopes.key(scopes.thread)) });
        },
        reset(): void {
          leave();
          drafts.forget();
        },
      };
    }),
  );
}
