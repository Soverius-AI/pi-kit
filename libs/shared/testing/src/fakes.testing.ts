import { signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { onTestFinished } from 'vitest';
import { Subject } from 'rxjs';
import type {
  BgAgent,
  WorktreeSettings,
  LearnedSkill,
  ModelInfo,
  ProviderInfo,
  SessionTree,
  ThreadsEvent,
  ThreadSummary,
  TreeRow,
} from '@pi-kit/protocol';

/** jsdom lacks the modal methods. Keep the shim local to the current test. */
export function stubDialogs() {
  const prototype = HTMLDialogElement.prototype;
  if (typeof prototype.showModal === 'function') return;
  prototype.showModal = function () {
    this.open = true;
  };
  prototype.close = function () {
    this.open = false;
  };
  onTestFinished(() => {
    Reflect.deleteProperty(prototype, 'showModal');
    Reflect.deleteProperty(prototype, 'close');
  });
}

/** Interact by test id, letting Angular finish rendering after each action. */
export function componentActions<T>(fixture: ComponentFixture<T>) {
  const root = fixture.nativeElement as HTMLElement;
  function find<E extends HTMLElement>(id: string) {
    const element = root.querySelector<E>(`[data-testid="${id}"]`);
    if (!element) throw new Error(`Missing ${id}`);
    return element;
  }
  async function click(...ids: string[]) {
    for (const id of ids) {
      find(id).click();
      await fixture.whenStable();
    }
  }
  async function fill(id: string, value: string) {
    const input = find<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(id);
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
  }
  return { fixture, root, click, fill };
}

/** Run pending Angular effects and the zero-delay timers they scheduled. */
export async function flushEffects() {
  TestBed.tick();
  await vi.advanceTimersByTimeAsync(0);
}

/** Hold one side of an asynchronous operation until the test releases it. */
export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** Delay just the next mock call, with an explicit signal for when it starts. */
export function deferNext<T>(mock: { mockImplementationOnce(fn: () => Promise<T>): unknown }) {
  const started = deferred();
  let request: ReturnType<typeof deferred<T>> | undefined;
  mock.mockImplementationOnce(() => {
    request = deferred<T>();
    started.resolve();
    return request.promise;
  });
  function pending() {
    if (!request) throw new Error('Cannot settle a request before the mock is called');
    return request;
  }
  return {
    started: started.promise,
    resolve: (value: T) => pending().resolve(value),
    reject: (error: unknown) => pending().reject(error),
  };
}

export const backgroundAgent = (over: Partial<BgAgent>): BgAgent => ({
  id: '1',
  threadId: 't1',
  name: 'tester',
  role: 'tests',
  model: null,
  permission: 'edit',
  tokens: { input: 1200, output: 340, cacheRead: 0, cacheWrite: 0 },
  context: null,
  brief: 'Test.',
  status: 'active',
  blocked: null,
  createdAt: 1,
  finishedAt: null,
  cost: 0,
  report: null,
  activity: 'running',
  tool: null,
  question: null,
  answered: null,
  turns: 0,
  worktree: null,
  liveSyncs: 0,
  ...over,
});

export const provider = (over: Partial<ProviderInfo> & { id: string }): ProviderInfo => ({
  name: over.id,
  methods: ['api_key'],
  configured: false,
  stored: false,
  ...over,
});

export const model = (provider: string, id: string, extra: Partial<ModelInfo> = {}): ModelInfo => ({
  provider,
  id,
  name: id,
  contextWindow: 200_000,
  reasoning: false,
  levels: ['off'],
  ...extra,
});

/** A graph row with sensible defaults; override what the test is about. */
export function row(id: string, over: Partial<TreeRow> = {}): TreeRow {
  return {
    id,
    endId: `${id}-end`,
    parentId: null,
    kind: 'turn',
    lane: 0,
    parentLane: null,
    through: [],
    forks: [],
    up: false,
    down: false,
    childCount: 0,
    onActivePath: true,
    isLeaf: false,
    tokens: 0,
    preview: id,
    number: '1',
    turn: 1,
    entryCount: 1,
    sub: [],
    modelChanged: false,
    run: 'root',
    ...over,
  } as TreeRow;
}

export function tree(rows: TreeRow[], leafRowId = rows[rows.length - 1]?.id ?? 'root'): SessionTree {
  return {
    rows,
    leafId: leafRowId,
    leafRowId,
    lanes: 1,
    turns: rows.filter((r) => r.kind === 'turn').length,
    forks: 0,
  } as SessionTree;
}

/** A thread state with nothing going on; override what the test is about. */
export function idleState(over: Partial<ThreadSummary['state']> = {}): ThreadSummary['state'] {
  return {
    activity: 'idle',
    question: null,
    context: null,
    lastRun: null,
    unread: false,
    unseen: false,
    cli: false,
    summary: null,
    suggestions: [],
    outcome: null,
    draft: null,
    ...over,
  };
}

export function thread(id: string, over: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id,
    cwd: '/a',
    title: id,
    updatedAt: 1,
    pinned: false,
    lastOpenedAt: null,
    state: idleState(),
    ...over,
  } as unknown as ThreadSummary;
}

/** The part of `ThreadsStore` other stores read, as plain signals a test can drive. */
export function fakeThreads(initial: { selected?: ThreadSummary; workspace?: string } = {}) {
  const selected = signal<ThreadSummary | undefined>(initial.selected);
  const workspace = signal<string | undefined>(initial.workspace ?? initial.selected?.cwd);
  const statusListeners = new Set<(event: ThreadsEvent) => void>();
  return {
    initialized: signal(true),
    selected,
    workspace,
    selectedId: () => selected()?.id,
    cwd: () => selected()?.cwd ?? workspace(),
    folder: () => (selected()?.worktree?.exists ? selected()?.worktree?.path : (selected()?.cwd ?? workspace())),
    workspaceName: () => workspace()?.slice(1),
    workspaces: signal([]),
    threads: signal<ThreadSummary[]>([]),
    folderChanges: new Subject<{ paths: readonly string[]; overflow: boolean; headMoved: boolean }>(),
    refresh: vi.fn(async () => undefined),
    select: vi.fn(),
    stepThread: vi.fn(),
    jumpToProject: vi.fn(),
    fork: vi.fn(async () => thread('forked')),
    want: vi.fn(),
    /** Selects (or clears) the thread the way the real store does. */
    open(next: ThreadSummary | undefined): void {
      selected.set(next);
    },
    /** The status channel's lines, as the real store hands them to other domains' stores. */
    onStatusEvent(listener: (event: ThreadsEvent) => void): () => void {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    /** A line of the status channel, as the backend would push it. */
    pushStatus(event: ThreadsEvent): void {
      for (const listener of [...statusListeners]) listener(event);
    },
  };
}

/** Drive the HTTP agent one event at a time, independently of when the response ends. */
export function fakeEventStream() {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      stream = controller;
    },
  });
  const response = new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  const emit = (event: object) => stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
  return { response, stream, emit };
}

export const worktreeSettings = (over: Partial<WorktreeSettings> = {}): WorktreeSettings => ({
  root: null,
  base: null,
  setup: null,
  defaultRoot: '/Users/me/.pi-kit/worktrees',
  git: true,
  start: 'local',
  allowBranchSwitch: true,
  carryChanges: 'ask',
  branchMode: 'named',
  branchPrefix: 'pi-kit/',
  removeFolder: 'ask',
  setupScripts: [{ id: 'node', name: 'Node', command: 'npm ci' }],
  ...over,
});

export const learnedSkill = (over: Partial<LearnedSkill> = {}): LearnedSkill => ({
  id: 'd1',
  name: 'add-notes',
  scope: 'project',
  path: '/p/.pi/skills/add-notes/SKILL.md',
  retiredAt: null,
  missing: false,
  learnedFrom: { threadId: 't1', title: 'Add six notes', base: null, head: null },
  verification: null,
  uses: 0,
  mergedAfterUse: 0,
  threads: 0,
  lastUsedAt: null,
  flag: null,
  ...over,
});
