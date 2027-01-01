import { harnessKey, latestBranchEntry, siblingTurns } from '@pi-kit/protocol';
import type { Translate } from '@pi-kit/i18n';
import { Language } from '@pi-kit/i18n';
import { computed, effect, inject, untracked } from '@angular/core';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import {
  ApiClient,
  errorMessage,
  treeEntry,
  sessionContext,
  treeGet,
  treeLabel,
  treeNavigate,
  treeSummarize,
  unwrap,
} from '@pi-kit/api';
import { ChatStore } from '@pi-kit/chat/api';
import {
  DialogStore,
  OVERLAY_BELOW_PX,
  UiStore,
  readStorage,
  withRequestStatus,
  withSelection,
  writeStorage,
} from '@pi-kit/data-access';
import type { BranchIntent, SessionContext, SessionTree, TreeRow } from '@pi-kit/protocol';
import { footPath, pathCrumbs, positionLine, treeSummary } from '@pi-kit/session-tree/util';
import { ThreadsStore } from '@pi-kit/threads/api';
import { DEFAULT_TREE_POLICY, TREE_POLICY } from './tree-policy';

/** The turn the composer is about to branch from ("Edit and branch", "Continue after", ↑ in an empty composer). */
export interface BranchDraft {
  /** The user message entry to branch from. */
  entryId: string;
  turn: number;
  /** `before`: the new message becomes the turn's sibling. `after`: it follows the turn. */
  cut: BranchIntent['cut'];
  /** The branch starts a fresh session with the earlier text. */
  portable: boolean;
  /** The engine and tree revision the turn was chosen on; a branch from anything else is refused. Older backends send no revision. */
  engine: string;
  revision: string | undefined;
}

export interface RawTree {
  entries: Record<string, unknown>[];
  leafId: string | null;
}

/** One line of the Entries view's inspector. */
export interface EntryLine {
  index: number;
  id: string;
  parent: string;
  type: string;
  text: string;
  title: string;
  leaf: boolean;
}

interface GraphState {
  tree: SessionTree | undefined;
  view: 'turns' | 'entries' | 'context';
  raw: RawTree | undefined;
  /** The context inspector's answer: what the model sees, piece by piece; undefined until the view was opened. */
  context: SessionContext | undefined;
  /** What the card is waiting for ("Moving to turn 4"); the buttons are disabled meanwhile. */
  busy: string | undefined;
  /** The pending branch of each thread, kept beside its composer draft. */
  drafts: Readonly<Record<string, BranchDraft>>;
  /** "Fold side branches" (remembered per thread, on by default), the branches the user unfolded meanwhile, and "Find a turn". */
  fold: boolean;
  expanded: ReadonlySet<string>;
  query: string;
}

const FOLD_KEY = 'pk.graph.fold.';
const TRANSCRIPT = 'pk-transcript';

/** The remembered "Fold side branches" of a thread; folded when nothing was chosen. */
function readFold(threadId: string | undefined): boolean {
  return !threadId || readStorage(FOLD_KEY + threadId) !== '0';
}

const describe = (translate: Translate, row: TreeRow): string =>
  row.kind === 'turn' && row.turn ? translate('session-tree.graphStore.turn', { value1: row.number }) : row.preview;

/** What a system message of the session says: which prompt sections it sets or removes, with the "other agents" section in words. */
function systemText(translate: Translate, sections: Record<string, string | null> | undefined): string {
  if (!sections) return translate('session-tree.graphStore.systemPrompt');
  const parts = Object.entries(sections).map(([name, body]) => {
    if (body === null) return `-${name}`;
    // The coordination section is what the person looks for here: its text, without the tag around it.
    if (name === 'other_agents')
      return `${name}: ${body
        .replace(/<\/?other_agents>/g, '')
        .replace(/\s+/g, ' ')
        .trim()}`;
    return name;
  });
  return translate('session-tree.graphStore.sections', { value1: parts.join(', ') });
}

/** One line of what an entry says, for the inspector. */
export function entryText(
  translate: Translate,
  entry: Record<string, unknown>,
  skillEntryChars = DEFAULT_TREE_POLICY.skillEntryChars,
): string {
  const message = entry['message'] as
    { role?: string; content?: unknown; sections?: Record<string, string | null> } | undefined;
  if (entry['type'] === 'message' && message?.role === 'system')
    return systemText(translate, message.sections).slice(0, 600);
  // An extension's message in front of the model (pi-kit's notice that another thread changed a file) shows what it said.
  if (entry['type'] === 'custom_message') {
    const said = entry['content'];
    const text =
      typeof said === 'string'
        ? said
        : Array.isArray(said)
          ? said
              .map((b: { type?: string; text?: string }) => (b.type === 'text' ? (b.text ?? '') : `[${b.type}]`))
              .join(' ')
          : '';
    return `${String(entry['customType'] ?? '')}: ${text}`.replace(/\s+/g, ' ').trim().slice(0, 600);
  }
  // An entry an extension (or pi-kit: the review batch, the skill chips) wrote beside the conversation: its type and what it holds.
  if (entry['type'] === 'custom')
    return `${String(entry['customType'] ?? '')}: ${JSON.stringify(entry['data'] ?? null)}`.slice(0, 600);
  const content =
    entry['type'] === 'message'
      ? message?.content
      : (entry['summary'] ?? entry['name'] ?? entry['label'] ?? entry['modelId'] ?? entry['thinkingLevel']);
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .map((b: { type?: string; text?: string }) => (b.type === 'text' ? (b.text ?? '') : `[${b.type}]`))
            .join(' ')
        : '';
  const flat = text.replace(/\s+/g, ' ').trim();
  // A user message that holds skill instructions (a `/skill:` pi expanded, or chips) shows more of what pi got: the blocks are what the person looks for here.
  return flat.slice(
    0,
    entry['type'] === 'message' && message?.role === 'user' && flat.includes('<skill name="') ? skillEntryChars : 120,
  );
}

/**
 * The session graph of the selected thread: the tree as the backend computed it, the
 * selection, the raw entries for the inspector, and the actions of the selected-turn card. Moving the leaf
 * (go here, edit and branch, summarise) goes through REST; the transcript then resets from the `MESSAGES_SNAPSHOT`
 * the backend wrote to the thread's log, by replaying it (`ChatStore.reconnectAndWait`).
 *
 * It also holds the graph and the transcript pointing at each other: hovering a turn of the graph tints that turn in the
 * transcript, and clicking a turn on the active path scrolls the transcript to it without moving the leaf. That works on the
 * DOM because the transcript owns its own rendering (and draws only the newest messages of a long thread): a user block carries the pi entry id
 * of its message in `data-block` when it came from the session file, and "Turn N" in its caption otherwise (a turn typed in this
 * window, until the thread is replayed). A turn that is not drawn is approached by scroll position and found again once the window has moved there.
 */
export const GraphStore = signalStore(
  { providedIn: 'root' },
  withState<GraphState>({
    tree: undefined,
    view: 'turns',
    raw: undefined,
    context: undefined,
    busy: undefined,
    drafts: {},
    fold: true,
    expanded: new Set<string>(),
    query: '',
  }),
  withProps(() => ({ _policy: inject(TREE_POLICY) })),
  withRequestStatus(),
  withSelection(),
  withComputed(({ _policy, tree, selectedId, raw, drafts }) => {
    const translate = inject(Language).t;
    const threads = inject(ThreadsStore);
    const mode = computed(() => {
      const current = tree();
      // A portable cut needs a revision. Only older Pi hosts can move the leaf without one.
      if (current?.readOnly || (current?.branchMode === 'portable' && !current.revision)) return 'read-only';
      if (current?.branchMode) return current.branchMode;
      return threads.selected()?.harness?.kind === 'acp' ? 'read-only' : 'native';
    });
    return {
      readOnly: computed(() => mode() === 'read-only'),
      /** pi's own session file: raw entries, the context inspector, labels, summaries and forks exist only here. */
      native: computed(() => mode() === 'native'),
      portable: computed(() => mode() === 'portable'),
      /** The branch pending in the composer of the selected thread. */
      branch: computed<BranchDraft | undefined>(() => drafts()[threads.selectedId() ?? '']),
      selectedRow: computed<TreeRow | undefined>(() => tree()?.rows.find((r) => r.id === selectedId())),
      crumbs: computed(() => pathCrumbs(translate, tree())),
      summary: computed(() => {
        const t = tree();
        return t ? treeSummary(translate, t) : '';
      }),
      position: computed(() => {
        const t = tree();
        return t ? positionLine(translate, t) : '';
      }),
      path: computed(() => footPath(translate, tree())),
      /** The number of turns on the active path, for a transcript that is not fully drawn. */
      activeTurns: computed(() => (tree()?.rows ?? []).filter((r) => r.onActivePath && r.kind === 'turn').length),
      /** The Entries view's lines. */
      entries: computed<EntryLine[]>(() => {
        const r = raw();
        if (!r) return [];
        return r.entries.slice(0, _policy.entryLimit).map((entry, i) => {
          const e = entry as { id: string; type: string; parentId?: string | null; message?: { role?: string } };
          return {
            index: i + 1,
            id: e.id,
            parent: e.parentId ?? '',
            type: e.type === 'message' ? (e.message?.role ?? 'message') : e.type,
            text: entryText(translate, entry, _policy.skillEntryChars),
            title: `${e.type} ${e.id}`,
            leaf: e.id === r.leafId,
          };
        });
      }),
      entriesHidden: computed(() => Math.max(0, (raw()?.entries.length ?? 0) - _policy.entryLimit)),
      /**
       * Branch navigation on user messages: for every turn row, the turns that continue from the same row (its siblings,
       * oldest first) and its place among them. The user message id of a transcript is the pi entry id of the turn row.
       */
      branches: computed(() => siblingTurns(tree()?.rows ?? [])),
    };
  }),
  withMethods((store) => {
    const translate = inject(Language).t;
    const api = inject(ApiClient);
    const threads = inject(ThreadsStore);
    const session = inject(ChatStore);
    const dialogs = inject(DialogStore);
    const ui = inject(UiStore);
    let abort: AbortController | undefined;
    let marked: Element[] = [];
    /** Counts the selections (thread or engine): work that began under an earlier one is dropped. */
    let epoch = 0;
    let edits = 0;

    const selection = (): (() => boolean) => {
      const started = epoch;
      return () => started === epoch;
    };
    const engine = (): string => harnessKey(threads.selected()?.harness);

    /** Runs `work` with the card's buttons disabled; a selection change releases them by itself. */
    const whileBusy = async <T>(busy: string, work: () => Promise<T>): Promise<T> => {
      const current = selection();
      patchState(store, { busy });
      try {
        return await work();
      } finally {
        if (current()) patchState(store, { busy: undefined });
      }
    };

    /** A new action needs the latest revision even if the debounced refresh has not fired yet. */
    const loadTree = async (threadId: string): Promise<SessionTree | undefined> => {
      const loaded = store.tree();
      if (loaded && !loaded.revision) return loaded;
      const current = selection();
      const answer = await unwrap(treeGet({ client: api.client, path: { id: threadId } }));
      if (!current()) return undefined;
      if (!('rows' in answer))
        throw new Error(translate('session-tree.graphStore.theBackendAnsweredTheSessionTreeWith'));
      if (loaded?.revision && !answer.revision) throw new Error(translate('session-tree.portable.stale'));
      if (store.tree() !== loaded && store.tree()?.revision !== answer.revision)
        throw new Error(translate('session-tree.portable.stale'));
      abort?.abort();
      patchState(store, { tree: answer });
      return answer;
    };

    const navigate = async (threadId: string, targetId: string, expectedRevision?: string): Promise<void> => {
      const { cancelled } = await unwrap(
        treeNavigate({
          client: api.client,
          path: { id: threadId },
          body: { targetId, ...(expectedRevision ? { expectedRevision } : {}) },
        }),
      );
      if (cancelled) throw new Error(translate('session-tree.graphStore.branchingCancelled'));
    };

    /** Forgets `draft` only: an edit picked while a request was outstanding stays pending. */
    const dropDraft = (threadId: string, draft: BranchDraft | undefined): void => {
      if (!draft || store.drafts()[threadId] !== draft) return;
      patchState(store, (s) => {
        const drafts = { ...s.drafts };
        delete drafts[threadId];
        return { drafts };
      });
    };

    // ---- the transcript pointing back (DOM)

    const userBlock = (row: TreeRow): Element | undefined => {
      const host = document.querySelector(TRANSCRIPT);
      if (!host) return undefined;
      const byId = host.querySelector(`[data-block="${CSS.escape(row.id)}"]`);
      if (byId) return byId;
      for (const el of Array.from(host.querySelectorAll('pk-turn[role="user"]'))) {
        if (el.querySelector('.pk-when')?.textContent?.trim() === `Turn ${row.turn}`) return el;
      }
      return undefined;
    };

    const clearSync = (): void => {
      for (const el of marked) el.classList.remove('pk-sync');
      marked = [];
    };

    /** Tints the turn of `row` (its user block and the answer after it), or clears the tint when `row` is `undefined`. */
    const hoverRow = (row: TreeRow | undefined): void => {
      clearSync();
      if (!row || !row.onActivePath || row.kind !== 'turn') return;
      const block = userBlock(row);
      if (!block) return;
      // The turn is a row of pieces: the user block and every piece of the answer, which carry the user message's id as `data-after`.
      const els: Element[] = [
        block,
        ...Array.from(
          document.querySelectorAll(
            `${TRANSCRIPT} pk-turn[data-after="${CSS.escape(block.getAttribute('data-block') ?? '')}"]`,
          ),
        ),
      ];
      for (const el of els) el.classList.add('pk-sync');
      marked = els;
    };

    /** Reveals an active-path turn through the virtual viewport. */
    const reveal = async (row: TreeRow): Promise<void> => {
      if (!row.onActivePath || row.kind !== 'turn' || !row.turn) return;
      const viewport = document.querySelector(`${TRANSCRIPT} [pkVirtualTranscript]`);
      if (!viewport) return;
      for (let attempt = 0; attempt < 4; attempt++) {
        const block = userBlock(row);
        if (block) {
          block.scrollIntoView({ block: 'start', behavior: attempt === 0 ? 'smooth' : 'auto' });
          hoverRow(row);
          return;
        }
        viewport.dispatchEvent(new CustomEvent('pk-reveal-message', { detail: { id: row.id } }));
        await new Promise((resolve) => setTimeout(resolve, 160));
      }
    };

    const rowById = (rowId: string): TreeRow | undefined => store.tree()?.rows.find((r) => r.id === rowId);

    const editTurn = async (id?: string): Promise<boolean | undefined> => {
      const threadId = threads.selectedId();
      if (!threadId || store.readOnly()) return false;
      const selected = selection();
      const edit = ++edits;
      const typed = session.draft();
      const current = (): boolean => selected() && edit === edits && session.draft() === typed && !store.readOnly();
      try {
        const tree = await loadTree(threadId);
        if (!tree || !current()) return undefined;
        const row =
          id === undefined
            ? [...tree.rows].reverse().find((r) => r.kind === 'turn' && r.onActivePath)
            : tree.rows.find((r) => r.id === id && r.kind === 'turn');
        if (!row?.turn) {
          if (id !== undefined) session.say('info', translate('session-tree.graphStore.thatMessageIsNotInTheSession'));
          return false;
        }
        // Reselecting the same stale edit refreshes its target without replacing the unsent draft.
        const pending = store.branch();
        if (
          id &&
          pending?.entryId === id &&
          pending.cut === 'before' &&
          pending.engine === engine() &&
          pending.revision !== tree.revision
        ) {
          beginBranch(row, 'before');
          return true;
        }
        const entry = await unwrap(treeEntry({ client: api.client, path: { id: threadId, entryId: row.id } }));
        if (!current()) return undefined;
        if (store.tree()?.revision !== tree.revision) throw new Error(translate('session-tree.portable.stale'));
        if (!entry.text) {
          session.say('info', translate('session-tree.graphStore.thatTurnHasNoTextToEdit'));
          return false;
        }
        beginBranch(row, 'before', entry.text);
        return true;
      } catch (error) {
        if (!current()) return undefined;
        session.say('error', translate('session-tree.graphStore.editAndBranch', { value1: errorMessage(error) }));
        return false;
      }
    };

    const methods = {
      /** Starts a thread from nothing: called when the selection changes. */
      reset(threadId: string | undefined): void {
        abort?.abort();
        clearSync();
        epoch++;
        patchState(store, {
          view: threads.selected()?.harness?.kind === 'acp' ? 'turns' : store.view(),
          context: undefined,
          fold: readFold(threadId),
          expanded: new Set<string>(),
          query: '',
          tree: undefined,
          raw: undefined,
          selectedId: undefined,
          busy: undefined,
        });
        store.clearError();
      },

      async refresh(threadId = threads.selectedId()): Promise<void> {
        if (!threadId || threadId !== threads.selectedId()) return;
        abort?.abort();
        const current = (abort = new AbortController());
        store.requestStarted();
        try {
          const [tree, raw, context] = await Promise.all([
            unwrap(treeGet({ client: api.client, path: { id: threadId }, signal: current.signal })).then((answer) => {
              if (!('rows' in answer))
                throw new Error(translate('session-tree.graphStore.theBackendAnsweredTheSessionTreeWith'));
              return answer;
            }),
            store.native() && store.view() === 'entries'
              ? unwrap(treeGet({ client: api.client, path: { id: threadId }, query: { raw: '1' } })).then((answer) => {
                  if (!('entries' in answer))
                    throw new Error(translate('session-tree.graphStore.theBackendAnsweredTheRawEntriesWith'));
                  return {
                    entries: answer.entries.filter(
                      (value): value is Record<string, unknown> => typeof value === 'object' && value !== null,
                    ),
                    leafId: answer.leafId,
                  };
                })
              : Promise.resolve(undefined),
            store.native() && store.view() === 'context'
              ? unwrap(sessionContext({ client: api.client, path: { id: threadId }, signal: current.signal }))
              : Promise.resolve(undefined),
          ]);
          if (current.signal.aborted || threads.selectedId() !== threadId) return;
          patchState(store, { tree, raw, ...(context ? { context } : {}) });
          if (!store.native()) patchState(store, { view: 'turns' });
          store.requestDone();
          const selected = store.selectedId();
          if (!selected || !tree.rows.some((r) => r.id === selected)) store.setSelected(tree.leafRowId);
        } catch (error) {
          if (current.signal.aborted) return;
          store.requestFailed(error);
        } finally {
          // An aborted refresh leaves the status to the one that replaced it.
          if (abort === current && store.loading()) store.requestDone();
        }
      },

      select(rowId: string): void {
        store.setSelected(rowId);
      },
      setView(view: 'turns' | 'entries' | 'context'): void {
        if (!store.native() && view !== 'turns') return;
        patchState(store, { view });
      },
      /** The composer's context ring asks for the inspector: the Session panel opens on the context view. */
      showContext(): void {
        if (!store.native()) return;
        patchState(store, { view: 'context' });
        ui.setPanel('tree');
      },
      setQuery(query: string): void {
        patchState(store, { query });
      },

      setFold(on: boolean): void {
        patchState(store, { fold: on });
        const id = threads.selectedId();
        if (id) writeStorage(FOLD_KEY + id, on ? '1' : '0');
      },

      toggleGroup(groupId: string): void {
        patchState(store, (s) => {
          const next = new Set(s.expanded);
          if (!next.delete(groupId)) next.add(groupId);
          return { expanded: next };
        });
      },

      // ---- intent from the graph view

      /** A click on a row: select it, and on the active path bring the transcript to that turn (the leaf stays where it is). */
      pick(rowId: string): void {
        store.setSelected(rowId);
        const row = rowById(rowId);
        if (row) void reveal(row);
      },
      /** The pointer over a row tints its turn in the transcript. */
      hover(rowId: string | undefined): void {
        hoverRow(rowId ? rowById(rowId) : undefined);
      },
      clearHover: clearSync,
      /** Double click or Enter on a row. */
      goHereById(rowId: string): void {
        const row = rowById(rowId);
        if (!row) return;
        if (store.readOnly() || (!store.native() && row.onActivePath)) return methods.pick(rowId);
        void methods.goHere(row);
      },
      /** "Jump to current": the leaf row becomes the selection. */
      jumpToCurrent(): string | undefined {
        const leaf = store.tree()?.leafRowId;
        if (leaf) store.setSelected(leaf);
        return leaf ?? undefined;
      },

      // ---- the actions of the selected-turn card

      /** Moves the leaf to the end of the row and resets the transcript to that branch. A portable tree restores the row's whole saved path. */
      async goHere(row: TreeRow): Promise<void> {
        if (row.isLeaf || (!store.native() && row.onActivePath)) return;
        const { endId } = store.native() ? row : latestBranchEntry(store.tree()?.rows ?? [], row);
        if (!endId) return;
        await move(endId, translate('session-tree.graphStore.movingTo', { value1: describe(translate, row) }));
      },

      /** Portable trees: the next message follows the turn, on a branch of its own. Nothing moves until it is sent. */
      continueAfter(row: TreeRow): void {
        const target = rowById(row.id);
        if (!target?.endId || target.isLeaf || !store.portable()) return;
        beginBranch(target, 'after');
      },

      /** "Summarize branch": go to the row, carrying a model-written summary of the branch being left. */
      async summarize(row: TreeRow): Promise<void> {
        if (!row.endId || !store.native()) return;
        await move(
          row.endId,
          translate('session-tree.graphStore.summarizingTheBranchAndMovingTo', { value1: describe(translate, row) }),
          true,
        );
      },

      /**
       * Puts the user text into the composer; submitting prompts from the turn's parent. Resolves to whether a branch is now pending,
       * `undefined` when the thread, the draft or the wanted turn changed meanwhile.
       */
      editAndBranch(row: TreeRow): Promise<boolean | undefined> {
        return row.kind === 'turn' && row.turn ? editTurn(row.id) : Promise.resolve(false);
      },

      /** Branch navigation: moves to the sibling at `index` and, below it, to the end of the newest line of turns (the branch as it was left). */
      async switchBranch(userMessageId: string, index: number): Promise<void> {
        const branch = store.branches().get(userMessageId);
        const target = branch?.siblings[index];
        if (!branch || !target || index === branch.index) return;
        const rows = store.tree()?.rows ?? [];
        const end = latestBranchEntry(rows, target);
        if (!end.endId) return;
        await move(end.endId, translate('session-tree.graphStore.movingToTurn', { value1: target.number }));
      },

      /** Edit on a user message: its text goes into the composer, and sending it branches from that turn. */
      async editMessage(userMessageId: string): Promise<void> {
        await editTurn(userMessageId);
      },

      /** ↑ in an empty composer uses the newest turn of the active path. */
      recallLast: () => editTurn(),

      /** A new thread with the path up to the row; it becomes the selection. */
      async forkToThread(row: TreeRow): Promise<void> {
        const threadId = threads.selectedId();
        const { endId } = row;
        if (!threadId || !store.native() || !endId || row.kind === 'root') return;
        const current = selection();
        await whileBusy(translate('session-tree.graphStore.forkingIntoANewThread'), async () => {
          try {
            const created = await threads.fork(threadId, endId);
            if (current()) threads.select(created.id);
            session.say(
              'info',
              translate('session-tree.graphStore.forkedIntoANewThread', { value1: describe(translate, row) }),
            );
          } catch (error) {
            session.say('error', translate('session-tree.graphStore.forkToNewThread', { value1: errorMessage(error) }));
          }
        });
      },

      /** The entry a label is written on: a turn's user message, a compaction or summary entry; for the root row its last entry. */
      labelTarget(row: TreeRow): string | undefined {
        if (row.kind === 'ghost') return undefined;
        return row.kind === 'root' ? (row.endId ?? undefined) : row.id;
      },

      async label(row: TreeRow): Promise<void> {
        const threadId = threads.selectedId();
        const target = methods.labelTarget(row);
        if (!threadId || !store.native() || !target) return;
        const current = selection();
        const answer = await dialogs.askName(
          row.label ?? '',
          translate('session-tree.graphStore.label', { value1: describe(translate, row) }),
          translate('session-tree.graphStore.labelEmptyToClear'),
        );
        if (answer === undefined || !current() || !store.native()) return;
        await whileBusy(translate('session-tree.graphStore.savingTheLabel'), async () => {
          try {
            const tree = await unwrap(
              treeLabel({
                client: api.client,
                path: { id: threadId },
                body: { targetId: target, label: answer || null },
              }),
            );
            if (current()) patchState(store, { tree });
            void threads.refresh();
          } catch (error) {
            session.say('error', translate('session-tree.graphStore.labelcaef6', { value1: errorMessage(error) }));
          }
        });
      },

      // ---- branching from the composer

      cancelBranch(): void {
        const threadId = threads.selectedId();
        if (threadId) dropDraft(threadId, store.branch());
      },

      /**
       * Called by the composer when the user submits while a branch is pending. Resolves to the intent that travels with the prompt; the
       * branch then stays pending until the backend took it (`cancelBranch`). A stale target throws and stays pending too, so that Enter
       * never turns the edit into an ordinary message.
       */
      async commitBranch(): Promise<BranchIntent | undefined> {
        const draft = store.branch();
        const threadId = threads.selectedId();
        if (!draft || !threadId) return undefined;
        const tree = store.tree();
        if (draft.engine !== engine() || (tree && (store.readOnly() || tree.revision !== draft.revision)))
          throw new Error(translate('session-tree.portable.stale'));
        if (draft.revision) return { turnId: draft.entryId, cut: draft.cut, expectedRevision: draft.revision };
        const current = selection();
        await moveBefore(threadId, draft.entryId, draft.turn);
        if (current()) dropDraft(threadId, draft);
        return undefined;
      },

      /** Regenerate: the intent to prompt again in the place of a user message (see `commitBranch`). */
      async branchBefore(userMessageId: string): Promise<BranchIntent | undefined> {
        const threadId = threads.selectedId();
        const tree = threadId ? await loadTree(threadId) : undefined;
        if (
          !threadId ||
          !tree ||
          !tree.rows.some((row) => row.kind === 'turn' && row.id === userMessageId) ||
          store.readOnly()
        )
          throw new Error(translate('session-tree.portable.stale'));
        if (tree.revision) return { turnId: userMessageId, cut: 'before', expectedRevision: tree.revision };
        await moveBefore(threadId, userMessageId, rowById(userMessageId)?.turn ?? undefined);
        if (threads.selectedId() === threadId) void methods.refresh(threadId);
        return undefined;
      },
    };

    /** Makes the next message branch at `row`; with `text` the composer starts from that text, otherwise its draft stays. */
    const beginBranch = (row: TreeRow, cut: BranchDraft['cut'], text?: string): void => {
      const threadId = threads.selectedId();
      const tree = store.tree();
      if (!threadId || store.readOnly() || row.kind !== 'turn' || !row.turn) return;
      const draft: BranchDraft = {
        entryId: row.id,
        turn: row.turn,
        cut,
        portable: store.portable(),
        engine: engine(),
        revision: tree?.revision,
      };
      edits++;
      patchState(store, (s) => ({ drafts: { ...s.drafts, [threadId]: draft } }));
      if (text !== undefined) ui.setComposerText(text);
      ui.focusComposer();
      // The overlay would cover the composer the text is waiting in.
      if (window.innerWidth < OVERLAY_BELOW_PX) ui.closePanel();
    };

    /**
     * Backends without a tree revision: moves the leaf to the parent of a user message (pi's own rule for `/tree`) and waits for the
     * transcript to show that branch, so the prompt that follows becomes its sibling.
     */
    const moveBefore = (threadId: string, entryId: string, turn: number | undefined): Promise<void> => {
      const current = selection();
      return whileBusy(translate('session-tree.graphStore.branchingFromTurn', { value1: turn ?? '' }), async () => {
        await navigate(threadId, entryId);
        if (current()) await session.reconnectAndWait();
      });
    };

    const move = async (targetId: string, busy: string, summarize = false): Promise<void> => {
      const threadId = threads.selectedId();
      if (!threadId || store.readOnly() || store.busy()) return;
      const current = selection();
      const pending = store.branch();
      await whileBusy(busy, async () => {
        try {
          if (summarize) {
            const { cancelled } = await unwrap(
              treeSummarize({ client: api.client, path: { id: threadId }, body: { targetId } }),
            );
            if (cancelled) throw new Error(translate('session-tree.graphStore.branchingCancelled'));
          } else {
            const previous = store.tree();
            const tree = previous?.branchMode === 'native' && previous.revision ? await loadTree(threadId) : previous;
            if (!current()) return;
            if (
              !tree ||
              store.readOnly() ||
              previous?.branchMode !== tree.branchMode ||
              !tree.rows.some((row) => row.endId === targetId)
            )
              throw new Error(translate('session-tree.portable.stale'));
            await navigate(threadId, targetId, tree.revision);
          }
          dropDraft(threadId, pending);
          if (!current()) return;
          await session.reconnectAndWait();
          if (!current()) return;
          await methods.refresh(threadId);
          if (!current()) return;
          const leaf = store.tree()?.leafRowId;
          if (leaf) store.setSelected(leaf);
          void threads.refresh();
        } catch (error) {
          if (!current()) return;
          session.say('error', errorMessage(error));
          // A refused move usually means that this tree is out of date.
          void methods.refresh(threadId);
        }
      });
    };

    return methods;
  }),
  withHooks({
    onInit(store) {
      const threads = inject(ThreadsStore);
      const ui = inject(UiStore);
      // A switch can replace the entire history without changing the thread id.
      const engine = computed(() => harnessKey(threads.selected()?.harness));
      effect(() => {
        const id = threads.selectedId();
        engine();
        untracked(() => store.reset(id));
      });
      // Fetch (and refetch) when the thread changes, pi announces an entry or a new leaf, or the file changed under us.
      effect((onCleanup) => {
        const id = threads.selectedId();
        ui.treeStale();
        void threads.selected()?.updatedAt;
        store.view();
        if (!id) return;
        const timer = setTimeout(() => void store.refresh(id), store._policy.refetchDelayMs);
        onCleanup(() => clearTimeout(timer));
      });
    },
  }),
);
export type GraphStore = InstanceType<typeof GraphStore>;
