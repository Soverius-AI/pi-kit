import { computed, effect, inject, untracked } from '@angular/core';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import { threadsClone, threadsFork, threadsList, threadsPatch, threadsRemove, unwrap } from '@pi-kit/api';
import {
  ClockStore,
  EnvironmentsStore,
  HealthStore,
  ThreadEngines,
  readStorage,
  ToastStore,
  withLatestRequest,
  withPolling,
  writeStorage,
} from '@pi-kit/data-access';
import { Language } from '@pi-kit/i18n';
import type { ThreadAction, ThreadSummary } from '@pi-kit/protocol';
import { answerChips, threadLabel, type AnswerChip } from '@pi-kit/threads/util';
import { ThreadShell } from './ports';
import { ThreadsStore } from './threads.store';
import { THREADS_POLICY } from './threads-policy';

interface Mark {
  key: string;
  revision: string;
  until: number | null;
}

const STORAGE_KEY = 'pi-kit.inbox.v1';
function readMarks(): Mark[] {
  try {
    const saved: unknown = JSON.parse(readStorage(STORAGE_KEY, 'controller') ?? '[]');
    return Array.isArray(saved)
      ? saved.filter(
          (v) =>
            typeof v?.key === 'string' &&
            typeof v.revision === 'string' &&
            (v.until === null || Number.isFinite(v.until)),
        )
      : [];
  } catch {
    return [];
  }
}

// Opening, renaming or pinning is not new work. A different question, result or external edit is.
function revision({ state, updatedAt }: ThreadSummary): string {
  return JSON.stringify([
    state.dialog?.id,
    state.activity,
    state.lastRun,
    state.cli ? updatedAt : (state.lastRunId ?? updatedAt),
  ]);
}

export type InboxView = 'attention' | 'all' | 'snoozed' | 'settled';
export interface InboxItem {
  key: string;
  instanceId: string;
  host: string;
  project: string;
  thread: ThreadSummary;
  title: string;
  agent: string;
  kind: 'waiting' | 'error' | 'unread' | 'running' | 'idle';
  rank: number;
  mark?: Mark;
  foreign: boolean;
  chips: AnswerChip[];
}

type Host = { instanceId: string; name: string };
type Snapshot = { threads: ThreadSummary[]; offline: boolean };

/** The current owner keeps its live store. A failed peer read can never replace it or reroute an answer. */
export const ThreadInboxStore = signalStore(
  { providedIn: 'root' },
  withState(() => ({
    _marks: readMarks(),
    _snapshots: new Map<string, Snapshot>(),
    sending: new Set<string>(),
    view: 'attention' as InboxView,
    opened: false,
  })),
  withLatestRequest(),
  withPolling(),
  withProps(() => ({ _env: inject(EnvironmentsStore), _t: inject(Language).t, _health: inject(HealthStore) })),
  withComputed((store) => ({
    _hosts: computed((): Host[] => {
      const manager = store._env.manager();
      if (!manager) return [];
      return [
        manager.self,
        ...manager.peers.filter((p) => p.state === 'active').map((p) => ({ instanceId: p.peerId, name: p.name })),
      ];
    }),
    _byKey: computed(() => new Map(store._marks().map((mark) => [mark.key, mark]))),
  })),
  withComputed((store) => ({
    _others: computed(() => store._hosts().filter((h) => h.instanceId !== store._env.ownerId())),
    offline: computed(() =>
      store
        ._hosts()
        .filter((h) =>
          h.instanceId === store._env.ownerId()
            ? store._health.state() === 'error'
            : store._snapshots().get(h.instanceId)?.offline,
        ),
    ),
  })),
  withMethods((store) => {
    const clock = inject(ClockStore);
    const threads = inject(ThreadsStore);
    const key = (thread: ThreadSummary) => JSON.stringify([thread.instanceId ?? store._env.ownerId(), thread.id]);
    const read = async (instanceId: string, signal: AbortSignal): Promise<ThreadSummary[]> => {
      const client = store._env.api.forOwner(instanceId);
      const rows = await unwrap(
        threadsList({
          client,
          signal,
          query: { archived: threads.showArchived() ? '1' : undefined, workspace: undefined },
        }),
      );
      if (rows.some((row) => row.instanceId !== instanceId)) throw new Error('Inbox owner mismatch.');
      return rows;
    };
    return {
      _key: key,
      _read: read,
      async _load(instanceId: string, signal?: AbortSignal): Promise<void> {
        const apply = (snapshot: Snapshot) =>
          patchState(store, (state) => ({ _snapshots: new Map(state._snapshots).set(instanceId, snapshot) }));
        await store._request(
          instanceId,
          (request) => read(instanceId, AbortSignal.any([request, AbortSignal.timeout(8000)])),
          {
            signal,
            valid: () => store._others().some((host) => host.instanceId === instanceId),
            next: (threads) => apply({ threads, offline: false }),
            error: () => apply({ threads: [], offline: true }),
          },
        );
      },
      markFor(thread: ThreadSummary): Mark | undefined {
        const mark = store._byKey().get(key(thread));
        if (!mark || (mark.until !== null && mark.until <= clock.now())) return;
        if (thread.state.activity !== 'running' && mark.revision !== revision(thread)) return;
        return mark;
      },
      _save(marks: Mark[]): void {
        patchState(store, { _marks: marks });
        writeStorage(STORAGE_KEY, JSON.stringify(marks), 'controller');
      },
      open(): void {
        patchState(store, { view: 'attention', opened: true });
        void store._env.refresh();
      },
      close(): void {
        patchState(store, { opened: false });
      },
      setView(view: InboxView): void {
        patchState(store, { view });
      },
    };
  }),
  withComputed((store) => {
    const threads = inject(ThreadsStore);
    const engines = inject(ThreadEngines);
    const unifiedRows = computed(() => {
      const result: InboxItem[] = [];
      const current = store._env.ownerId();
      const add = (thread: ThreadSummary, host: string, project: string, instanceId: string, foreign: boolean) => {
        if ((thread.archived && !threads.showArchived()) || (thread.instanceId && thread.instanceId !== instanceId))
          return;
        const state = thread.state;
        const kind =
          state.activity === 'waiting'
            ? 'waiting'
            : state.activity === 'running'
              ? 'running'
              : state.lastRun === 'error'
                ? 'error'
                : state.unread || state.cli
                  ? 'unread'
                  : 'idle';
        const mark = store.markFor(thread);
        result.push({
          thread,
          host,
          project,
          instanceId,
          key: store._key(thread),
          mark,
          foreign,
          kind,
          rank: { waiting: 0, error: 1, unread: 2, running: 3, idle: 4 }[kind],
          title: threadLabel(store._t, thread),
          agent: engines.name(thread.harness),
          chips:
            kind === 'waiting' && !mark
              ? answerChips(store._t, thread, 'inbox').filter((chip) => chip.action.type === 'dialog')
              : [],
        });
      };
      if (store._health.state() !== 'error' && !store._env.ownerMissing()) {
        for (const project of threads.visibleProjects())
          for (const thread of project.threads)
            add(
              thread,
              store._env.ownerName() ?? store._t('threads.inbox.currentHost'),
              project.workspace.name,
              current ?? thread.instanceId ?? '',
              false,
            );
      }
      for (const host of store._others()) {
        const projects = store._env.groups().find((group) => group.instanceId === host.instanceId)?.projects ?? [];
        for (const thread of store._snapshots().get(host.instanceId)?.threads ?? []) {
          const project = projects.find((p) => p.cwd === thread.cwd);
          if (!project?.hidden)
            add(
              thread,
              host.name,
              project?.name ?? thread.cwd.split(/[/\\]/).pop() ?? thread.cwd,
              host.instanceId,
              true,
            );
        }
      }
      return result.sort((a, b) => a.rank - b.rank || b.thread.updatedAt - a.thread.updatedAt);
    });

    const rows = computed(() => unifiedRows().filter((item) => !item.thread.archived));
    const attention = computed(() => rows().filter((row) => !row.mark && row.rank < 3));
    return {
      rows,
      unifiedRows,
      attention,
      checking: computed(() => store._others().some((host) => !store._snapshots().has(host.instanceId))),
      visible: computed(() => {
        switch (store.view()) {
          case 'attention':
            return attention();
          case 'all':
            return rows();
          case 'snoozed':
            return rows().filter((row) => row.mark?.until != null);
          case 'settled':
            return rows().filter((row) => row.mark?.until === null);
        }
      }),
    };
  }),
  withMethods((store) => {
    const shell = inject(ThreadShell);
    const toasts = inject(ToastStore);
    return {
      async editPeer(item: InboxItem, action: ThreadAction): Promise<ThreadSummary | undefined> {
        const { instanceId, thread } = item;
        const available = () =>
          item.foreign &&
          thread.instanceId === instanceId &&
          store._others().some((host) => host.instanceId === instanceId);
        if (!available() || !store.unifiedRows().some((r) => r.foreign && r.key === item.key))
          throw new Error('Thread owner unavailable.');
        const client = store._env.api.forOwner(instanceId);
        const path = { id: thread.id };
        try {
          if (action === 'delete') {
            await unwrap(threadsRemove({ client, path, query: { worktree: undefined } }));
            return;
          }
          const result = await unwrap(
            action === 'fork'
              ? threadsFork({ client, path, body: {} })
              : action === 'clone'
                ? threadsClone({ client, path, body: {} })
                : threadsPatch({ client, path, body: action }),
          );
          if (!available() || result.instanceId !== instanceId) throw new Error('Thread owner changed.');
          return result;
        } finally {
          if (available()) await store._load(instanceId);
        }
      },
      triage(item: InboxItem, action: 'settle' | 'reopen' | number): void {
        const current = store.rows().find((row) => row.key === item.key);
        if (!current || revision(current.thread) !== revision(item.thread)) return;
        const marks = store._marks().filter((entry) => entry.key !== item.key);
        if (action !== 'reopen')
          marks.push({
            key: item.key,
            revision: revision(item.thread),
            until: action === 'settle' ? null : Date.now() + action,
          });
        store._save(marks);
      },
      async answer(item: InboxItem, chip: AnswerChip): Promise<void> {
        const { action } = chip;
        if (action.type !== 'dialog' || store.sending().has(item.key)) return;
        const { foreign } = item;
        const available = () =>
          store.rows().some((row) => row.key === item.key && row.foreign === foreign && !row.mark);
        if (!available()) return;
        patchState(store, { sending: new Set(store.sending()).add(item.key) });
        try {
          // Re-read before answering another host. Never retry a mutation after uncertain delivery.
          const current = foreign
            ? (await store._read(item.instanceId, AbortSignal.timeout(6000))).find((row) => row.id === item.thread.id)
            : store.rows().find((row) => row.key === item.key)?.thread;
          if (
            !current ||
            !available() ||
            current.archived ||
            current.state.activity !== 'waiting' ||
            current.harness?.kind !== item.thread.harness?.kind ||
            current.state.dialog?.id !== action.dialogId ||
            !answerChips(store._t, current, 'inbox').some(
              (choice) => choice.key === chip.key && choice.label === chip.label && choice.action.type === 'dialog',
            )
          )
            throw new Error('Stale question.');
          await shell.answerWaiting(
            current,
            action.dialogId,
            action.payload,
            undefined,
            foreign ? item.instanceId : undefined,
          );
        } catch {
          toasts.show('error', store._t('threads.inbox.changed'));
        } finally {
          if (foreign && store._others().some((host) => host.instanceId === item.instanceId))
            await store._load(item.instanceId);
          const sending = new Set(store.sending());
          sending.delete(item.key);
          patchState(store, { sending });
        }
      },
    };
  }),
  withHooks({
    onInit(store) {
      const intervalMs = inject(THREADS_POLICY).listPollMs;
      const threads = inject(ThreadsStore);
      // A pairing change drops old owners and cancels outstanding reads before polling the new set.
      effect((onCleanup) => {
        threads.showArchived();
        const ids = new Set(store._others().map((host) => host.instanceId));
        untracked(() => {
          patchState(store, (state) => ({ _snapshots: new Map([...state._snapshots].filter(([id]) => ids.has(id))) }));
          for (const id of ids) {
            let initial = true;
            store._startPolling(id, {
              intervalMs,
              run: async (signal) => {
                if (!initial && document.hidden) return;
                initial = false;
                await store._load(id, signal);
              },
            });
          }
        });
        onCleanup(() => {
          for (const id of ids) {
            store._stopPolling(id);
            store._cancelRequest(id);
          }
        });
      });
      // Once woken a thread stays open even if a later read clears its unread flag.
      effect(() => {
        const saved = store._marks();
        if (!saved.length) return;
        const stale = new Set(
          store
            .rows()
            .filter((row) => !row.mark)
            .map((row) => row.key),
        );
        const keep = saved.filter((mark) => !stale.has(mark.key));
        if (keep.length !== saved.length) store._save(keep);
      });
    },
  }),
);
export type ThreadInboxStore = InstanceType<typeof ThreadInboxStore>;
