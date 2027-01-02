import { Language } from '@pi-kit/i18n';
import { computed, DestroyRef, effect, inject, untracked } from '@angular/core';
import { patchState, signalStoreFeature, withComputed, withMethods, withState } from '@ngrx/signals';
import { ApiClient, errorMessage } from '@pi-kit/api';
import { ReviewConflict, OrderedSends, sessionActions } from '@pi-kit/agent-client';
import { ChatStore } from '@pi-kit/chat/api';
import { ToastStore } from '@pi-kit/data-access';
import { approvedReview, mergeReview, type ReviewComment } from '@pi-kit/protocol';
import { orderComments } from '@pi-kit/review/util';
import { countByFile } from '@pi-kit/ui';
import { REVIEW_POLICY } from './review-policy';

/** What a new comment says and where; `id` edits the text of an existing one. */
export interface CommentInput {
  id?: string;
  side: 'old' | 'new';
  line: number;
  endLine?: number;
  snippet: string;
  text: string;
}

/**
 * The pending comment batch of the open thread. The comments live in the renderer's state and are mirrored to the backend (`review_comments`) a
 * moment after every change, so a reload keeps the batch. Each thread keeps its own draft and the order of its writes, so an action that ends after
 * the person moved to another thread still lands in the right batch.
 */
export function withReviewComments() {
  return signalStoreFeature(
    withState<{ comments: ReviewComment[] }>({ comments: [] }),
    withComputed(({ comments }) => {
      const translate = inject(Language).t;
      return {
        counts: computed(() => countByFile(comments())),
        ordered: computed(() => orderComments(comments())),
        commentFiles: computed(() => new Set(comments().map((c) => c.file)).size),
        commentCount: computed(() => comments().length),
        sendLabel: computed(() =>
          comments().length === 0
            ? translate('review.changesStore.sendCommentsToPi')
            : translate('review.changesStore.sendToPi', {
                value1: comments().length,
                value2:
                  comments().length === 1
                    ? translate('review.changesStore.comment')
                    : translate('review.changesStore.comments'),
              }),
        ),
      };
    }),
    withMethods((store) => {
      const translate = inject(Language).t;
      const api = inject(ApiClient);
      const chat = inject(ChatStore);
      const toasts = inject(ToastStore);
      const policy = inject(REVIEW_POLICY);
      const destroyRef = inject(DestroyRef);
      const drafts = new Map<string, ReviewComment[]>();
      const unconfirmed = new Map<string, { messageId: string; texts: Map<string, string> }>();
      const dirty = new Set<string>();
      const bases = new Map<string, ReviewComment[]>();
      const revisions = new Map<string, number>();
      const writes = new OrderedSends();
      /** The thread whose saved batch is shown: until it is read, changes are kept as a draft and not written. */
      let loadedFor: string | undefined;
      let mirror: ReturnType<typeof setTimeout> | undefined;
      let epoch = 0;

      const persist = (id: string, comments: ReviewComment[], retry = true): Promise<void> => {
        const write = async (): Promise<void> => {
          if (drafts.get(id) !== comments) return;
          const actions = sessionActions({ client: api.client }, id);
          const base = bases.get(id) ?? [];
          try {
            const merged = await actions.saveComments(base, comments);
            // Keep a newer local draft relative to the version it was edited from.
            const current = drafts.get(id) === comments;
            bases.set(id, current ? merged : comments);
            if (current) {
              dirty.delete(id);
              drafts.set(id, merged);
              if (!destroyRef.destroyed && loadedFor === id && chat.threadId() === id)
                patchState(store, { comments: merged });
            }
          } catch (error) {
            if (error instanceof ReviewConflict) {
              const latest = error.latest ?? (await actions.comments().catch(() => undefined));
              if (latest) {
                const rebased = mergeReview(latest, base, drafts.get(id) ?? comments);
                if (rebased.comments.length <= 200) {
                  bases.set(id, latest);
                  drafts.set(id, rebased.comments);
                  if (!destroyRef.destroyed && loadedFor === id && chat.threadId() === id)
                    patchState(store, { comments: rebased.comments });
                  if (approvedReview(rebased.comments, latest)) dirty.delete(id);
                  else if (retry) void persist(id, rebased.comments, false);
                }
              }
            }
            if (!destroyRef.destroyed)
              toasts.show(
                'error',
                translate('review.changesStore.yourCommentsCouldNotBeSaved', { value1: errorMessage(error) }),
              );
          }
        };
        return writes.send(id, write);
      };

      const changed = (id: string, comments: ReviewComment[]): void => {
        drafts.set(id, comments);
        dirty.add(id);
        revisions.set(id, (revisions.get(id) ?? 0) + 1);
      };

      /** The shown batch changed: it is written a moment later. */
      const mirrorSoon = (): void => {
        const id = chat.threadId();
        if (!id) return;
        const comments = store.comments();
        changed(id, comments);
        if (loadedFor !== id) return;
        clearTimeout(mirror);
        mirror = setTimeout(() => {
          mirror = undefined;
          void persist(id, comments);
        }, policy.mirrorDelayMs);
      };

      const set = (update: (comments: ReviewComment[]) => ReviewComment[]): void => {
        patchState(store, (s) => ({ comments: update(s.comments) }));
        mirrorSoon();
      };

      /** Changes the batch of `id`, shown or not: a thread in the background has its draft written at once. */
      const updateOf = (id: string, update: (comments: ReviewComment[]) => ReviewComment[]): void => {
        if (!destroyRef.destroyed && id === chat.threadId() && loadedFor === id) return set(update);
        const comments = update(drafts.get(id) ?? []);
        changed(id, comments);
        void persist(id, comments);
      };

      // ACP keeps the submitted message ID. Pi assigns a new ID and records the review on acceptance.
      // An earlier review can share a comment ID, so require the full submitted batch before clearing it.
      effect(() => {
        const id = chat.threadId();
        const comments = store.comments();
        const batch = id && loadedFor === id ? unconfirmed.get(id) : undefined;
        if (!id || !batch || chat.requestStatus() !== 'idle') return;
        const taken = chat.localAgentThread()
          ? chat.messages().some((m) => m.id === batch.messageId)
          : chat
              .blocks()
              .some(
                (block) =>
                  block.kind === 'user' &&
                  block.review?.length === batch.texts.size &&
                  block.review.every((c) => batch.texts.get(c.id) === c.text),
              );
        if (!taken) return;
        unconfirmed.delete(id);
        const remaining = comments.filter((c) => batch.texts.get(c.id) !== c.text);
        if (remaining.length < comments.length) untracked(() => set(() => remaining));
      });

      destroyRef.onDestroy(() => {
        epoch++;
        if (mirror && loadedFor) void persist(loadedFor, store.comments());
        clearTimeout(mirror);
      });

      return {
        commentsOf(file: string): ReviewComment[] {
          return store.comments().filter((c) => c.file === file);
        },

        /** A new comment on `file`, or (with `input.id`) the new text of an existing one. */
        _saveComment(file: string, input: CommentInput): void {
          if (input.id) return set((all) => all.map((c) => (c.id === input.id ? { ...c, text: input.text } : c)));
          const range = input.endLine !== undefined && input.endLine > input.line ? { endLine: input.endLine } : {};
          set((all) => [
            ...all,
            {
              id: crypto.randomUUID(),
              file,
              side: input.side,
              line: input.line,
              ...range,
              snippet: input.snippet,
              text: input.text,
            },
          ]);
        },

        remove(id: string): void {
          set((all) => all.filter((c) => c.id !== id));
        },

        discardAll(): void {
          set(() => []);
        },

        async syncComments(id: string) {
          if (dirty.has(id) || loadedFor !== id) return;
          const at = epoch,
            before = drafts.get(id);
          const fresh = await sessionActions({ client: api.client }, id)
            .comments()
            .catch(() => undefined);
          if (!fresh || at !== epoch || dirty.has(id) || before !== drafts.get(id) || approvedReview(before, fresh))
            return;
          bases.set(id, fresh);
          drafts.set(id, fresh);
          patchState(store, { comments: fresh });
        },

        async _approveReview(id: string) {
          if (loadedFor !== id) return;
          const shown = store.comments(),
            rev = revisions.get(id),
            at = epoch;
          if (dirty.has(id)) {
            clearTimeout(mirror);
            mirror = undefined;
            await persist(id, shown);
          }
          if (dirty.has(id) || at !== epoch) return;
          const current = await sessionActions({ client: api.client }, id).comments();
          if (at !== epoch || rev !== revisions.get(id) || id !== chat.threadId() || dirty.has(id)) return;
          const approved = approvedReview(shown, current);
          if (!approved) {
            bases.set(id, current);
            drafts.set(id, current);
            patchState(store, { comments: current });
            toasts.show('error', 'Review changed. Check the refreshed comments before sending.');
          }
          return approved;
        },

        // The service consumes only recorded comments. Never mirror an optimistic delete.
        _clearComments(): void {
          if (loadedFor) {
            drafts.set(loadedFor, []);
            bases.set(loadedFor, []);
          }
          patchState(store, { comments: [] });
        },

        /**
         * Puts `comments` back into the batch of `id` (their send failed), keeping what was written meanwhile. They go again
         * if the host's transcript turns out to have taken them, as `messageId` or as the comments pi recorded.
         */
        _restoreComments(id: string, comments: ReviewComment[], messageId: string): void {
          unconfirmed.set(id, { messageId, texts: new Map(comments.map((c) => [c.id, c.text])) });
          updateOf(id, (current) => [...new Map([...comments, ...current].map((c) => [c.id, c])).values()]);
        },

        /** Drops the comments on `path` from the batch of `id` (the file was reverted); returns how many went. */
        _dropCommentsOn(id: string, path: string): number {
          const batch = id === chat.threadId() && loadedFor === id ? store.comments() : (drafts.get(id) ?? []);
          const dropped = batch.filter((c) => c.file === path).length;
          if (dropped > 0) updateOf(id, (all) => all.filter((c) => c.file !== path));
          return dropped;
        },

        /** Another thread opens: a change typed a moment ago still belongs to the one that was open, so it is written now. */
        _resetComments(): void {
          epoch++;
          if (mirror && loadedFor) void persist(loadedFor, drafts.get(loadedFor) ?? store.comments());
          clearTimeout(mirror);
          mirror = undefined;
          loadedFor = undefined;
          patchState(store, { comments: [] });
        },

        /** Reads the saved batch of the thread, keeping pending edits and rollbacks, and other windows' changes on a clean revisit. */
        async loadComments(threadId: string): Promise<void> {
          const at = epoch;
          const revision = revisions.get(threadId);
          const pendingAtStart = dirty.has(threadId);
          try {
            const saved = await sessionActions({ client: api.client }, threadId).comments();
            if (destroyRef.destroyed || threadId !== chat.threadId() || at !== epoch) return;
            const local = drafts.get(threadId);
            const edited = pendingAtStart || dirty.has(threadId) || revision !== revisions.get(threadId);
            const comments =
              !edited || !local
                ? saved
                : bases.has(threadId)
                  ? local
                  : [...new Map([...saved, ...local].map((comment) => [comment.id, comment])).values()];
            drafts.set(threadId, comments);
            if (!edited || !bases.has(threadId)) bases.set(threadId, saved);
            loadedFor = threadId;
            patchState(store, { comments });
            if (edited) mirrorSoon();
          } catch {
            if (!destroyRef.destroyed && threadId === chat.threadId() && at === epoch) loadedFor = threadId;
          }
        },
      };
    }),
  );
}
