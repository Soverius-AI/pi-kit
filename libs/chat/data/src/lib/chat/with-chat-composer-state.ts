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
import { type HarnessOption, isModelSetting } from '@pi-kit/protocol';
import { initialComposer, type ImageAttachment } from './chat-state';
import type { withChatState } from './with-chat-state';

/** The category is what the user saw: an agent may later offer the same id and value as something else. */
type HarnessChoice = { value: string; category: HarnessOption['category'] };
export type HarnessChoices = Record<string, HarnessChoice>;
type Draft = {
  draft: string;
  images: ImageAttachment[];
  caret: number;
  options?: { engine: string; choices: HarnessChoices };
};
const empty: Draft = { draft: '', images: [], caret: 0 };
const noChoices: HarnessChoices = {};

/** Display and send the same choices. An unavailable permission blocks the prompt, a stale model or effort does not. */
export function reconcileChoices(choices: HarnessChoices, options: readonly HarnessOption[] | undefined) {
  const entries = Object.entries(choices);
  // If discovery failed, let the host validate the submitted choices.
  if (!options) return { accepted: entries, refused: [] };

  // The host applies the model first, which can bring back a missing option or value.
  const model = options.find((option) => option.category === 'model');
  const pending = model && choices[model.id];
  const switching =
    model &&
    pending?.category === 'model' &&
    model.current !== pending.value &&
    model.choices.some((choice) => choice.id === pending.value);

  const accepted: typeof entries = [];
  const refused: typeof entries = [];
  for (const entry of entries) {
    const [id, { category, value }] = entry;
    const option = options.find((item) => item.id === id);
    const available = option && option.category === category && option.choices.some((choice) => choice.id === value);
    if (available || (switching && (!option || option.category === category))) accepted.push(entry);
    else if (!isModelSetting({ id, category })) refused.push(entry);
  }
  return { accepted, refused };
}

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
        _harnessChoices: computed(() => {
          const options = current().options;
          return options?.engine === engineKey(store._threads.selected()?.harness) ? options.choices : noChoices;
        }),
      };
    }),
    withMethods((store) => {
      function update(change: Partial<Draft>, id = store._threads.selectedId()): void {
        if (!id) return;
        patchState(store, ({ _drafts }) => {
          const previous = _drafts.get(id) ?? empty;
          const next: Draft = { ...previous, ...change };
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
      function setHarnessChoices(choices: HarnessChoices): void {
        update({
          options: Object.keys(choices).length
            ? { engine: engineKey(store._threads.selected()?.harness), choices }
            : undefined,
        });
      }
      return {
        _updateDraft: update,
        _setHarnessChoices: setHarnessChoices,
        /** Drops choices that were sent or refused. One made since then is a new object, so it stays. */
        _forgetHarnessChoices(used: HarnessChoices): void {
          const choices = Object.entries(store._harnessChoices());
          const kept = choices.filter(([id, choice]) => choice !== used[id]);
          if (kept.length < choices.length) setHarnessChoices(Object.fromEntries(kept));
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
