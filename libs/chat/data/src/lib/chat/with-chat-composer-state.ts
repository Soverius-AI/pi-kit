import { computed, linkedSignal } from '@angular/core';
import {
  patchState,
  signalStoreFeature,
  type,
  withComputed,
  withLinkedState,
  withMethods,
  withState,
  type SignalStoreFeatureType,
} from '@ngrx/signals';
import { engineKey } from '@pi-kit/data-access';
import { initialComposer, type ImageAttachment } from './chat-state';
import type { withChatState } from './with-chat-state';

type Draft = {
  draft: string;
  images: ImageAttachment[];
  caret: number;
  options?: { engine: string; values: Record<string, string> };
};
const empty: Draft = { draft: '', images: [], caret: 0 };
const noOptions: Record<string, string> = {};

/** Read the selected thread's draft synchronously, including between a sidebar click and the next render.
 * Unsent text and attachments stay in memory and belong to the lifetime of this chat store. */
export function withChatComposerState<_>() {
  return signalStoreFeature(
    { props: type<Pick<SignalStoreFeatureType<typeof withChatState>['props'], '_threads'>>() },
    withState({ ...initialComposer, _drafts: new Map<string, Draft>() }),
    withLinkedState((store) => ({
      // A one-shot focus request must not replay when returning to a draft.
      caretRequest: linkedSignal({
        source: () => store._threads.selectedId(),
        computation: (): { pos: number; n: number } | undefined => undefined,
      }),
    })),
    withComputed((store) => {
      const current = computed(() => store._drafts().get(store._threads.selectedId() ?? '') ?? empty);
      return {
        draft: computed(() => current().draft),
        images: computed(() => current().images),
        caret: computed(() => current().caret),
        harnessChanges: computed(() => {
          const options = current().options;
          return options?.engine === engineKey(store._threads.selected()?.harness) ? options.values : noOptions;
        }),
      };
    }),
    withMethods((store) => {
      function update(change: Partial<Draft>): void {
        const id = store._threads.selectedId();
        if (!id) return;
        patchState(store, ({ _drafts }) => {
          const previous = _drafts.get(id) ?? empty;
          const next = { ...previous, ...change };
          if (
            previous.draft === next.draft &&
            previous.images === next.images &&
            previous.caret === next.caret &&
            previous.options === next.options
          )
            return {};
          const drafts = new Map(_drafts);
          if (next.draft || next.images.length || next.options) drafts.set(id, next);
          else drafts.delete(id);
          return { _drafts: drafts };
        });
      }
      return {
        _updateDraft: update,
        _setHarnessChanges(values: Record<string, string>): void {
          update({
            options: Object.keys(values).length
              ? { engine: engineKey(store._threads.selected()?.harness), values }
              : undefined,
          });
        },
        _forgetDraft(id: string): void {
          patchState(store, ({ _drafts }) => {
            if (!_drafts.has(id)) return {};
            const drafts = new Map(_drafts);
            drafts.delete(id);
            return { _drafts: drafts };
          });
        },
      };
    }),
  );
}
