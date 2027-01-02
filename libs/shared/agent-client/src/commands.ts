import type { Message } from '@ag-ui/client';
import type {
  BranchIntent,
  HarnessOption,
  ChangeSource,
  SideThread,
  Command,
  ComposerChip,
  PiCustomEvent,
  PiDialogAnswer,
  QueueItem,
  QueueSnapshot,
  ReviewComment,
  ThreadHydrationView,
  ModelRef,
} from '@pi-kit/protocol';
import { mergeReview, withChip, queueItems, parseSlash, pinPattern, togglePinned } from '@pi-kit/protocol';
import {
  packagesEnabled,
  packagesInstall,
  packagesList,
  packagesOutdated,
  packagesRemove,
  packagesUpdate,
  type InstallPackage,
  acpProvidersOptions,
  acpProvidersActivity,
  acpProvidersTaskAction,
  type AcpTaskAction,
  connectorsDisconnect,
  connectorsExposure,
  composerComposer,
  sessionListCommands,
  threadsFork,
  threadsClone,
  threadsPatch,
  threadsRemove,
  threadsSeen,
  threadsPutFeedback,
  type PatchThread,
  type PutFeedback,
  treeNavigate,
  treeSide,
  treeSides,
  treeForgetSide,
  changesMark,
  treeHistory,
  type TurnHistoryRequest,
  type TurnHistory,
  type NavigateRequest,
  treeLabel,
  type LabelRequest,
  threadsGetProtection,
  threadsSetProtection,
  type SetThreadProtection,
  sessionCreateEntry,
  sessionDeleteEntry,
  sessionRenameEntry,
  sessionOpenInEditor,
  sessionRevealInFileManager,
  workspaceStatusInitGit,
  coordinationGet,
  scoreGet,
  sessionWorkspaceFiles,
  sessionWorkspaceTree,
  sessionWorkspacePreview,
  terminalStart,
  terminalStream,
  terminalInput,
  terminalKill,
  terminalResize,
  type TerminalStart,
  changesComments,
  changesPutComments,
  changesFile,
  changesList,
  changesStage,
  changesRevert,
  type StageRequest,
  type RevertRequest,
  queueClear,
  queueMerge,
  queuePromote,
  queueQueue,
  queueRemove,
  sessionCompact,
  sessionExport,
  sessionModels,
  sessionReload,
  type PatchModel,
  sessionSetModel,
  sessionSetCompaction,
  sessionStats,
  sessionUsage,
  settingsImportSession,
  settingsPatch,
} from '@pi-kit/api/generated';
import { unwrap, type TypedClient } from '@pi-kit/api/transport';

export class ReviewConflict extends Error {
  constructor(readonly latest?: ReviewComment[]) {
    super('Review changed elsewhere or is full. Reopen the review.');
  }
}

/** Bind commands to one execution owner. Neither renderer needs to know transport details. */
export function sessionActions(
  entry: { client: TypedClient; signal?: AbortSignal } | { baseUrl: string; auth: string; signal?: AbortSignal },
  id: string,
) {
  const request = { ...entry, path: { id } };
  const patch = (body: PatchThread) => unwrap(threadsPatch({ ...request, body }));
  return {
    catalog: async () => {
      const commands = await unwrap(sessionListCommands(request));
      const registrations = await unwrap(composerComposer(request)).catch(() => undefined);
      return { commands, registrations };
    },
    patch,
    async switchHarness(
      harness: NonNullable<PatchThread['harness']>,
      confirmRecovery: () => boolean | Promise<boolean>,
    ) {
      const change = threadsPatch({ ...request, body: { harness } });
      if (harness.kind === 'pi' && (await change).response?.status === 410) {
        if (!(await confirmRecovery())) return;
        return patch({ harness, recoverMissingPi: true });
      }
      return unwrap(change);
    },
    rename: (title: string) => patch({ title }),
    seen: () => unwrap(threadsSeen(request)),
    removeThread: (worktree?: 'keep' | 'force' | 'remove') =>
      unwrap(threadsRemove({ ...request, query: { worktree: worktree === 'keep' ? undefined : worktree } })),
    rate: (body: PutFeedback) => unwrap(threadsPutFeedback({ ...request, body })),
    sideQuestion: (question: string, side?: SideThread, fileRefs?: string[], tools?: true) =>
      unwrap(
        treeSide({
          ...request,
          body: { question, ...(side ? { conversation: side.id, revision: side.turns.length, fileRefs, tools } : {}) },
        }),
      ),
    sides: () => unwrap(treeSides(request)),
    forgetSide: (s: SideThread) =>
      unwrap(treeForgetSide({ ...entry, path: { id, conversation: s.id, revision: String(s.turns.length) } })),
    mark: (key: string, reviewed: boolean) => unwrap(changesMark({ ...request, body: { key, reviewed } })),
    async history(
      direction: TurnHistoryRequest['direction'],
      approve: (plan: TurnHistory, label: string, scope: string) => Promise<boolean>,
    ) {
      const plan = await unwrap(treeHistory({ ...request, body: { direction } }));
      const label = direction === 'undo' ? 'Undo' : 'Redo';
      const scope = plan.files.length
        ? 'Restore ' + plan.files.length + ' file(s) edited by Pi'
        : plan.snapshot
          ? 'Conversation only · no recorded Pi edits'
          : 'Conversation only · no matching Git snapshot';
      if (!(await approve(plan, label, scope))) return;
      const result = await unwrap(treeHistory({ ...request, body: { direction, confirm: plan.revision } }));
      return result.applied ? { ...result, label, scope } : undefined;
    },
    navigate: (body: NavigateRequest) => unwrap(treeNavigate({ ...request, body })),
    label: (body: LabelRequest) => unwrap(treeLabel({ ...request, body })),
    options: () => unwrap(acpProvidersOptions(request)),
    activity: () => unwrap(acpProvidersActivity(request)),
    task: (task: string, body: AcpTaskAction) => unwrap(acpProvidersTaskAction({ ...entry, path: { id, task }, body })),
    protection: () => unwrap(threadsGetProtection(request)),
    protect: (body: SetThreadProtection) => unwrap(threadsSetProtection({ ...request, body })),
    coordination: () => unwrap(coordinationGet(request)),
    score: () => unwrap(scoreGet(request)),
    comments: () => unwrap(changesComments(request)),
    async saveComments(base: ReviewComment[], comments: ReviewComment[]) {
      for (let attempt = 0; ; attempt++) {
        const result = await changesPutComments({ ...request, throwOnError: false, body: { base, comments } });
        if (result.response?.status !== 409) return (await unwrap(Promise.resolve(result))) ?? comments;
        const latest = await unwrap(changesComments(request));
        const merged = mergeReview(latest, base, comments);
        if (attempt || merged.conflict || merged.comments.length > 200) throw new ReviewConflict(latest);
        base = latest;
        comments = merged.comments;
      }
    },
    changes: (source: ChangeSource, base?: string) => unwrap(changesList({ ...request, query: { source, base } })),
    diff: (file: string, source: ChangeSource, base?: string) =>
      unwrap(changesFile({ ...entry, path: { id, file }, query: { source, base } })),
    stage: (body: StageRequest) => unwrap(changesStage({ ...request, body })),
    revert: (body: RevertRequest) => unwrap(changesRevert({ ...request, body })),

    branch: (kind: 'fork' | 'clone', entryId?: string) => {
      const options = { ...request, body: entryId ? { entryId } : {} };
      return kind === 'fork' ? unwrap(threadsFork(options)) : unwrap(threadsClone(options));
    },
    stats: () => unwrap(sessionStats(request)),
    setModel: (body: PatchModel) => unwrap(sessionSetModel({ ...request, body })),
    setCompaction: (percent: number | null) => unwrap(sessionSetCompaction({ ...request, body: { percent } })),
    cost: () => unwrap(sessionUsage(request)),
    models: () => unwrap(sessionModels({ ...entry, query: { thread: id } })),
    pin: (pins: ModelRef[], model: ModelRef) => {
      const patterns = togglePinned(pins, model).map(pinPattern);
      return unwrap(settingsPatch({ ...entry, query: {}, body: { enabledModels: patterns.length ? patterns : null } }));
    },
    reload: () => unwrap(sessionReload(request)),
    compact: (instructions?: string) =>
      unwrap(sessionCompact({ ...request, body: instructions ? { instructions } : {} })),
    export: (path?: string) => unwrap(sessionExport({ ...request, body: path ? { path } : {} })),
    import: (path: string, cwd: string) => unwrap(settingsImportSession({ ...entry, body: { path, cwd } })),
    queue: () => unwrap(queueQueue(request)),
    promote: (item: QueueItem) => unwrap(queuePromote({ ...request, body: item })),
    remove: (item: QueueItem) => unwrap(queueRemove({ ...request, body: item })),
    merge: () => unwrap(queueMerge(request)),
    clear: () => unwrap(queueClear(request)),
  };
}

export function connectorActions(entry: Parameters<typeof sessionActions>[0], name: string, thread?: string) {
  const req = { ...entry, path: { name } };
  return {
    disconnect: () => unwrap(connectorsDisconnect({ ...req, query: { thread: thread || undefined } })),
    exposure: (exposure: 'direct' | 'codemode' | 'deferred') => {
      if (!thread) throw new Error('Choose a thread before changing tool exposure.');
      return unwrap(connectorsExposure({ ...req, query: { thread }, body: { exposure } }));
    },
  };
}

export function workspaceActions(entry: Parameters<typeof sessionActions>[0], cwd: string) {
  const req = { ...entry, path: { id: cwd } };
  return {
    create: (path: string, dir: boolean) => unwrap(sessionCreateEntry({ ...req, body: { path, dir } })),
    rename: (from: string, to: string) => unwrap(sessionRenameEntry({ ...req, body: { from, to } })),
    remove: (path: string) => unwrap(sessionDeleteEntry({ ...req, body: { path, confirm: true } })),
    open: (path: string) => unwrap(sessionOpenInEditor({ ...req, body: { path } })),
    reveal: (path: string) => unwrap(sessionRevealInFileManager({ ...req, body: { path } })),
    initGit: () => unwrap(workspaceStatusInitGit(req)),
    files: (q: string, limit = 100) => unwrap(sessionWorkspaceFiles({ ...req, query: { q, limit } })),
    tree: (dir: string, ignored = false) =>
      sessionWorkspaceTree({ ...req, query: { dir, ignored: ignored ? '1' : undefined } }),
    preview: (path: string) => sessionWorkspacePreview({ ...req, query: { path } }),
    start: (body: TerminalStart) => unwrap(terminalStart({ ...req, body })),
    resize: (body: TerminalStart) => unwrap(terminalResize({ ...req, body })),
    stream: () => terminalStream({ ...req, parseAs: 'stream' }),
    input: (data: string) => unwrap(terminalInput({ ...req, body: { data } })),
    kill: () => unwrap(terminalKill(req)),
  };
}

/** The text of a user message and its attached images (as base64 attachments). */
export function userContent(message: Message): { text: string; images: { mimeType: string; data: string }[] } {
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') return { text: content, images: [] };
  const parts = Array.isArray(content)
    ? (content as { type: string; text?: string; source?: { type: string; value?: string; mimeType?: string } }[])
    : [];
  const text = parts.map((p) => (p.type === 'text' ? (p.text ?? '') : '')).join('');
  const images = parts.flatMap((p) =>
    p.type === 'image' && p.source?.type === 'data' && p.source.value
      ? [{ mimeType: p.source.mimeType ?? 'image/png', data: p.source.value }]
      : [],
  );
  return { text, images };
}

export function resolveSlash(text: string, commands: readonly Command[]) {
  const slash = parseSlash(text);
  if (!slash) return;
  const command = commands.find((c) => c.name === slash.name);
  return { ...slash, command, kind: command?.disabled ? 'disabled' : (command?.kind ?? 'unknown') };
}

export function matchModel<T extends Pick<ModelRef, 'provider' | 'id'>>(models: readonly T[], query: string) {
  return models.find((m) => m.provider + '/' + m.id === query) ?? models.find((m) => m.id === query);
}

export function interruptAnswer(interruptId: string, answer: PiDialogAnswer | 'cancelled') {
  return answer === 'cancelled'
    ? { interruptId, status: 'cancelled' as const }
    : { interruptId, status: 'resolved' as const, payload: answer };
}

export function promptMessage(
  text: string,
  images: readonly { mimeType: string; data: string }[],
  id: string = crypto.randomUUID(),
): Message {
  return {
    id,
    role: 'user',
    content: images.length
      ? [
          ...(text ? [{ type: 'text' as const, text }] : []),
          ...images.map(({ data, mimeType }) => ({
            type: 'image' as const,
            source: { type: 'data' as const, value: data, mimeType },
          })),
        ]
      : text,
  };
}

/** The category is what the user saw: an agent may later offer the same id and value as something else. */
type HarnessChoice = { value: string; category: HarnessOption['category'] };
export type HarnessChoices = Record<string, HarnessChoice>;

export function harnessPropsFor(accepted: [string, HarnessChoice][]) {
  return {
    harnessOptions: Object.fromEntries(accepted.map(([id, { value }]) => [id, value])),
    // The host checks the categories again when it applies the values.
    ...(accepted.length
      ? { harnessOptionCategories: Object.fromEntries(accepted.map(([id, { category }]) => [id, category])) }
      : {}),
  };
}

export function promptProps(input: {
  fileRefs: string[];
  skills?: ComposerChip[];
  review?: ReviewComment[];
  behavior?: 'steer' | 'followUp';
  branch?: BranchIntent;
}) {
  return {
    ...(input.branch ? { piKitBranch: input.branch } : {}),
    ...(input.fileRefs.length ? { fileRefs: input.fileRefs } : {}),
    ...(input.skills?.length ? { skills: input.skills } : {}),
    ...(input.review?.length ? { review: { comments: input.review } } : {}),
    ...(input.behavior ? { streamingBehavior: input.behavior } : {}),
  };
}

/** A slow extension input handler must never let a later steer overtake an earlier one. */
export class OrderedSends {
  private readonly pending = new Map<string, Promise<unknown>>();
  keys() {
    return this.pending.keys();
  }
  has(id: string) {
    return this.pending.has(id);
  }
  async send<T>(id: string, write: () => Promise<T>): Promise<T> {
    const previous = this.pending.get(id);
    const pending = previous ? previous.then(write, write) : write();
    this.pending.set(id, pending);
    try {
      return await pending;
    } finally {
      if (this.pending.get(id) === pending) this.pending.delete(id);
    }
  }
}

type LiveState = Pick<ThreadHydrationView, 'statuses' | 'compacting' | 'queue' | 'retry' | 'liveContextTokens'> & {
  liveCost: number;
  liveTokens: number;
};
/** Stateless updates for the view that accompanies a checkpoint. Side effects stay with the renderer. */
export function liveUpdate(
  event: PiCustomEvent,
  state: LiveState,
  placeholder: string,
): Partial<LiveState> | undefined {
  switch (event.name) {
    case 'pi.queue': {
      const q = event.value;
      const texts = (list: string[] | undefined, count: number) =>
        list ?? Array.from({ length: count }, () => placeholder);
      return { queue: { steering: texts(q.steerTexts, q.steer), followUp: texts(q.followUpTexts, q.followUp) } };
    }
    case 'pi.compaction':
      return { compacting: event.value.phase === 'start' };
    case 'pi.retry':
      return { retry: event.value };
    case 'pi.usage': {
      const u = event.value;
      return {
        liveContextTokens: u.contextTokens ?? state.liveContextTokens,
        liveCost: state.liveCost + u.cost,
        liveTokens: state.liveTokens + u.input + u.output + u.cacheRead + u.cacheWrite,
      };
    }
    case 'pi.status': {
      const { key = 'status', text } = event.value;
      const statuses = { ...state.statuses };
      if (text) statuses[key] = text;
      else delete statuses[key];
      return { statuses };
    }
    default:
      return undefined;
  }
}

/** A failed submit restores its unpinned context alongside any newer draft. */
export function restoreChips(current: readonly ComposerChip[], sent: readonly ComposerChip[]) {
  return sent.filter((chip) => !chip.pinned).reduce<readonly ComposerChip[]>(withChip, current);
}

export function appendToDraft(typed: string, text: string) {
  return typed.trim() ? typed.trimEnd() + '\n\n' + text : text;
}

/** A stale target must never be retried by position. Refresh the owner and surface the original error. */
export async function editQueue(
  actions: ReturnType<typeof sessionActions>,
  verb: string,
  item: QueueItem | undefined,
  apply: (snapshot: QueueSnapshot) => void,
) {
  try {
    if (verb === 'clear' || verb === 'merge') apply(await actions[verb]());
    else if (item && (verb === 'edit' || verb === 'remove' || verb === 'promote'))
      apply(await (verb === 'promote' ? actions.promote(item) : actions.remove(item)));
    else throw new Error('Use /queue [edit|remove|promote|merge|clear] [number]');
  } catch (error) {
    await actions.queue().then(apply, () => undefined);
    throw error;
  }
}

/** After a confirmed stop, take only entries still at the observed positions. Work backwards so indices stay stable. */
export async function recoverStoppedQueue(
  actions: ReturnType<typeof sessionActions>,
  before: QueueSnapshot,
  active: () => boolean,
  restore: (text: string) => void,
  apply: (snapshot: QueueSnapshot) => void,
) {
  const entries = queueItems(before);
  if (!entries.length || !active()) return;
  const after = queueItems(await actions.queue());
  const recovered: string[] = [];
  try {
    for (const entry of entries.reverse()) {
      if (!active()) break;
      if (!after.some((x) => x.kind === entry.kind && x.index === entry.index && x.text === entry.text)) continue;
      const snapshot = await actions.remove(entry);
      recovered.unshift(entry.text);
      if (active()) apply(snapshot);
    }
  } finally {
    if (recovered.length) restore(recovered.join('\n\n'));
  }
}

/** Text stays in client memory, scoped to the execution owner and thread. */
export class PromptStash {
  private readonly stacks = new Map<string, string[]>();
  list(key: string) {
    return this.stacks.get(key) ?? [];
  }
  act(key: string, arg: string): string | undefined {
    const [op, n] = arg.trim().split(/\s+/);
    const items = this.list(key);
    if (op === 'save') {
      const text = arg.replace(/^save\s+/, '');
      if (!text.trim() || arg === 'save') throw new Error('Use /stash save <prompt>');
      if (items.length >= 30) throw new Error('Stash full. Drop an entry first.');
      this.stacks.set(key, [text, ...items]);
    } else if (op === 'pop' || op === 'drop') {
      const i = Number(n ?? 1) - 1;
      if (!Number.isInteger(i) || !items[i]) throw new Error('Unknown stash entry.');
      const [text] = items.splice(i, 1);
      if (op === 'pop') return text;
    } else if (op && op !== 'list') throw new Error('Use /stash save <prompt>, list, pop [number] or drop <number>.');
    return undefined;
  }
}

/** Both renderers require an explicit action to bring an answer into the main draft. */
export async function sideConversation(
  api: ReturnType<typeof sessionActions>,
  arg: string,
  ui: {
    pick: (list: SideThread[]) => Promise<string | undefined>;
    ask: () => Promise<string | undefined>;
    approve: (question: string) => Promise<boolean>;
    refs: (text: string) => string[];
  },
) {
  const list = await api.sides();
  const tools = /^tools(?:\s|$)/.test(arg.trim());
  const input = (tools ? arg.trim().slice(5).trim() : arg.trim()) || (await ui.pick(list));
  if (!input) return undefined;
  const [, op, rest = ''] = /^(\S+)(?:\s+([\s\S]*))?$/.exec(input.trim()) ?? [];
  const key = op === 'delete' || op === 'send' ? rest : op;
  const found = /^[a-f0-9-]{8,36}$/.test(key) ? list.filter((item) => item.id.startsWith(key)) : [];
  const side: SideThread | undefined =
    key === 'new' && op === 'new' ? { id: crypto.randomUUID(), turns: [] } : found.length === 1 ? found[0] : undefined;
  if (!side) throw new Error('Choose a unique side thread ID or use /side new <question>.');
  if (op === 'delete') {
    if (await ui.approve('Delete saved side thread ' + key + '?')) await api.forgetSide(side);
    return undefined;
  }
  if (op === 'send') {
    const answer = side.turns.at(-1)?.answer;
    return answer && (await ui.approve('Stage the latest answer in the main draft?')) ? { draft: answer } : undefined;
  }
  const question = rest || (tools || !side.turns.length ? await ui.ask() : undefined);
  if (question) {
    if (
      tools &&
      !(await ui.approve('Allow the model to search project paths and read project text files for this question?'))
    )
      return;
    const { answer } = await api.sideQuestion(question, side, ui.refs(question), tools ? true : undefined);
    side.turns.push({ question, answer });
  }
  if (!side.turns.length) return undefined;
  const id = side.id.slice(0, 8);
  return {
    text:
      side.turns.map((t) => '› ' + t.question + '\n' + t.answer).join('\n\n') +
      '\n\n/side ' +
      id +
      ' <follow-up> · /side send ' +
      id +
      ' · /side delete ' +
      id,
  };
}

/** User and project packages are managed only on the local service. */
export function packageActions(entry: Parameters<typeof sessionActions>[0], cwd?: string) {
  const req = { ...entry, query: { cwd: cwd || undefined } };
  return {
    list: () => unwrap(packagesList(req)),
    outdated: () => unwrap(packagesOutdated(req)),
    install: (body: InstallPackage) => unwrap(packagesInstall({ ...req, body })),
    update: (id: string) => unwrap(packagesUpdate({ ...req, path: { id } })),
    remove: (id: string) => unwrap(packagesRemove({ ...req, path: { id } })),
    enable: (id: string, enabled: boolean) => unwrap(packagesEnabled({ ...req, path: { id }, body: { enabled } })),
  };
}
