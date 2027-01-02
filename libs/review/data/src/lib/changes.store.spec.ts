import { EventType, HttpAgent } from '@ag-ui/client';
import { ReviewConflict } from '@pi-kit/agent-client';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideCopilotKit } from '@copilotkit/angular';
import {
  acpProvidersOptions,
  BackendService,
  changesComments,
  changesFile,
  changesList,
  changesPutComments,
  changesRevert,
  changesStage,
  provideMockApi,
  sessionOpenInEditor,
  workspaceStatusInitGit,
} from '@pi-kit/api';
import { ChatStore, ChatTree, type SubmitInput } from '@pi-kit/chat/api';
import { HealthStore, type RequestStatus, ToastStore, UiStore } from '@pi-kit/data-access';
import type { ChangesList, ReviewComment } from '@pi-kit/protocol';
import { deferred, deferNext, fakeEventStream, fakeThreads, idleState, thread, flushEffects } from '@pi-kit/testing';
import { ThreadsStore } from '@pi-kit/threads/api';
import { ChangesStore } from './changes.store';

const file = (path: string, added = 1, removed = 0, run?: number) => ({
  path,
  status: 'M',
  added,
  removed,
  binary: false,
  ...(run ? { run } : {}),
});
const list = (...files: ReturnType<typeof file>[]): ChangesList => ({ files, git: true }) as unknown as ChangesList;
const comment = (id: string, path: string, line = 1): ReviewComment =>
  ({ id, file: path, side: 'new', line, snippet: 's', text: `note ${id}` }) as ReviewComment;

describe('ChangesStore', () => {
  let saved: ReviewComment[];
  const api = {
    changes: vi.fn(async () => list(file('src/a.ts', 3, 1, 2), file('src/b.ts'), file('README.md'))),
    diff: vi.fn(async (_id: string, _source: string, path: string) => ({ path }) as never),
    revert: vi.fn(async () => undefined),
    stage: vi.fn(async () => ({ staged: 2 })),
    reviewComments: vi.fn(async () => saved),
    putReviewComments: vi.fn(async (_id: string, _comments: ReviewComment[]) => undefined),
    openInEditor: vi.fn(async () => ({ opened: true })),
    initGit: vi.fn(async () => ({ git: true })),
  };
  const chat = {
    threadId: signal<string | undefined>('t1'),
    running: signal(false),
    agentBusy: signal<'running' | 'waiting' | undefined>(undefined),
    localAgentThread: signal<object | undefined>(undefined),
    agentName: () => 'Freehand',
    requestStatus: signal<RequestStatus>('idle'),
    messages: signal<{ id: string | undefined }[]>([]),
    blocks: signal<{ kind: string; review?: ReviewComment[] }[]>([]),
    send: vi.fn(async (_input: SubmitInput) => undefined),
    setRunError: vi.fn(),
  };
  let threads: ReturnType<typeof fakeThreads>;

  const make = async (...comments: ReviewComment[]) => {
    saved = comments;
    const store = TestBed.inject(ChangesStore);
    await flushEffects();
    return store;
  };
  const open = async (file?: string) => {
    const store = await make();
    TestBed.inject(UiStore).setPanel('changes');
    await flushEffects();
    TestBed.tick();
    if (file) {
      store.open(file);
      await flushEffects();
    }
    return store;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    chat.threadId.set('t1');
    chat.running.set(false);
    chat.agentBusy.set(undefined);
    chat.localAgentThread.set(undefined);
    chat.requestStatus.set('idle');
    chat.messages.set([]);
    chat.blocks.set([]);
    for (const fn of [...Object.values(api), chat.send, chat.setRunError]) fn.mockClear();
    threads = fakeThreads({ selected: thread('t1') });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: ChatStore, useValue: chat },
        { provide: ThreadsStore, useValue: threads },
        ...provideMockApi([
          [changesList, api.changes, (o) => [o.path?.['id'], o.query?.['source'], o.signal]],
          [changesFile, api.diff, (o) => [o.path?.['id'], o.query?.['source'], o.path?.['file'], o.signal]],
          [changesRevert, api.revert, (o) => [o.path?.['id'], o.body?.['source'], o.body?.['file']]],
          [changesStage, api.stage, (o) => [o.path?.['id'], o.body?.['source'], o.body?.['files']]],
          [changesComments, api.reviewComments, (o) => [o.path?.['id']]],
          [changesPutComments, api.putReviewComments, (o) => [o.path?.['id'], o.body?.['comments']]],
          [sessionOpenInEditor, api.openInEditor, (o) => [o.path?.['id'], o.body?.['path']]],
          [workspaceStatusInitGit, api.initGit, (o) => [o.path?.['id']]],
        ]),
      ],
    });
  });
  afterEach(() => vi.useRealTimers());

  it('opens the diff in Cloud without offering writes or launching an editor on the host', async () => {
    const host = document.createElement('meta');
    host.name = 'pi-kit-cloud-host';
    host.content = '0197178c-d3ad-4302-887c-91b5bd372fe5';
    document.head.append(host);
    try {
      const changes = await open();
      expect(changes.editable()).toBe(false);
      changes.open();
      changes.select('src/a.ts');
      await flushEffects();
      expect(api.diff).toHaveBeenCalledWith('t1', 'thread', 'src/a.ts', expect.anything());
      expect(await changes.revert('src/a.ts')).toBe(false);
      await changes.stageAll();
      await changes.openInEditor('src/a.ts');
      expect(api.revert).not.toHaveBeenCalled();
      expect(api.stage).not.toHaveBeenCalled();
      expect(api.openInEditor).not.toHaveBeenCalled();
    } finally {
      host.remove();
    }
  });

  it('loads the thread only when shown and stages the listed files with feedback', async () => {
    const changes = await make();
    expect(api.changes).not.toHaveBeenCalled();
    TestBed.inject(UiStore).setPanel('changes');
    await flushEffects();
    expect(api.changes).toHaveBeenCalledWith('t1', 'thread', expect.anything());
    expect(changes.files()).toHaveLength(3);
    expect(changes.groups().map((g) => g.dir)).toEqual(['', 'src']);
    expect(changes.totals()).toEqual({ added: 5, removed: 1 });
    expect(threads.want).toHaveBeenCalledWith('changes', true);
    await changes.stageAll();
    expect(api.stage).toHaveBeenCalledWith('t1', 'thread', ['src/a.ts', 'src/b.ts', 'README.md']);
    expect(TestBed.inject(ToastStore).items().at(-1)?.text).toBe('Staged 2 files with git add.');
  });

  it('keeps the list loaded for a shown summary (the header pill) with the panel closed', async () => {
    const changes = await make();
    changes.showSummary(true);
    await flushEffects();
    expect(api.changes).toHaveBeenCalledWith('t1', 'thread', expect.anything());
    expect(changes.totals()).toEqual({ added: 5, removed: 1 });
    expect(changes.mode()).toBe('chat');
    expect(threads.want).toHaveBeenCalledWith('changes', true);
  });

  it('reviews the first file, advances and clears selection when switching source', async () => {
    const changes = await open();
    changes.open();
    expect(changes.mode()).toBe('review');
    expect(changes.selectedId()).toBe('src/a.ts');
    await flushEffects();
    expect(api.diff).toHaveBeenCalledWith('t1', 'thread', 'src/a.ts', expect.anything());
    expect(changes.model()).toMatchObject({ path: 'src/a.ts' });
    expect(changes.subtitle()).toBe('changed in run 2');
    expect(changes.viewedCount()).toBe(1);
    changes.next();
    expect(changes.selectedId()).toBe('src/b.ts');
    expect(changes.nextName()).toBe('README.md');
    changes.setSource('worktree');
    expect(changes.selectedId()).toBeUndefined();
    await flushEffects();
    expect(api.changes).toHaveBeenLastCalledWith('t1', 'worktree', expect.anything());
  });

  it('runs one unreviewed scan and cancels it on navigation', async () => {
    const changes = await open('src/a.ts');
    api.diff.mockClear();
    const scan = changes.nextUnreviewed();
    void changes.nextUnreviewed();
    expect(api.diff).toHaveBeenCalledOnce();
    const call: unknown[] = api.diff.mock.calls[0];
    changes.select('README.md');
    expect((call[3] as AbortSignal).aborted).toBe(true);
    await scan;
    expect(changes.selectedId()).toBe('README.md');
    await changes.nextUnreviewed();
    expect(TestBed.inject(ToastStore).items().at(-1)?.text).toBe('No other unreviewed patches.');
  });

  it('shows cached files immediately, clears the previous file while loading, and keeps unchanged models stable', async () => {
    const changes = await open('src/a.ts');
    const first = changes.model();
    changes.select('src/b.ts');
    expect(changes.model()).toBeUndefined();
    await flushEffects();
    changes.select('src/a.ts');
    expect(changes.model()).toBe(first);
    await flushEffects();
    expect(changes.model()).toBe(first);
    await changes.refresh();
    expect(changes.model()).toBe(first);
  });

  it('refreshes on relevant edits, overflow and consecutive watcher changes, ignoring unrelated paths', async () => {
    await open('src/a.ts');
    const before = api.diff.mock.calls.length;
    threads.folderChanges.next({ paths: ['README.md'], overflow: false, headMoved: false });
    await flushEffects();
    expect(api.diff).toHaveBeenCalledTimes(before);
    threads.folderChanges.next({ paths: ['src/a.ts'], overflow: false, headMoved: false });
    await flushEffects();
    expect(api.diff).toHaveBeenCalledTimes(before + 1);
    const lists = api.changes.mock.calls.length;
    threads.folderChanges.next({ paths: [], overflow: true, headMoved: false });
    await flushEffects();
    expect(api.changes).toHaveBeenCalledTimes(lists + 1);
    expect(api.diff).toHaveBeenCalledTimes(before + 2);
    threads.folderChanges.next({ paths: ['src/a.ts'], overflow: false, headMoved: false });
    threads.folderChanges.next({ paths: ['README.md'], overflow: false, headMoved: false });
    await flushEffects();
    expect(api.diff).toHaveBeenCalledTimes(before + 3);
  });

  it('keeps a file invalidation when an unrelated watcher batch arrives while its list request is pending', async () => {
    const changes = await open('src/a.ts');
    const before = api.diff.mock.calls.length;
    const listsBefore = api.changes.mock.calls.length;
    const pending = deferNext<ChangesList>(api.changes);
    threads.folderChanges.next({ paths: ['src/a.ts'], overflow: false, headMoved: false });
    TestBed.tick();
    threads.folderChanges.next({ paths: ['README.md'], overflow: false, headMoved: false });
    await flushEffects();
    // The second batch does not start a second list request; it is folded into one trailing refresh.
    expect(api.changes).toHaveBeenCalledTimes(listsBefore + 1);
    pending.resolve(list(file('src/a.ts')));
    await vi.advanceTimersByTimeAsync(0);
    expect(api.changes).toHaveBeenCalledTimes(listsBefore + 2);
    expect(api.diff).toHaveBeenCalledTimes(before + 1);
    expect(changes.files()).toHaveLength(3);
  });

  it('loads the new thread’s list when the thread changes while a list request is still running', async () => {
    const changes = await open();
    const pending = deferNext<ChangesList>(api.changes);
    threads.folderChanges.next({ paths: ['README.md'], overflow: false, headMoved: false });
    await flushEffects();
    chat.threadId.set('t2');
    await flushEffects();
    pending.resolve(list(file('stale-from-t1.ts')));
    await vi.advanceTimersByTimeAsync(0);
    await flushEffects();
    expect(api.changes).toHaveBeenLastCalledWith('t2', 'thread', expect.anything());
    expect(changes.files().map((f) => f.path)).not.toContain('stale-from-t1.ts');
    expect(changes.files()).toHaveLength(3);
  });

  it('initialises git in a folder without a repository, then lists its changes', async () => {
    api.changes.mockResolvedValueOnce({
      source: 'thread',
      cwd: '/work',
      git: false,
      files: [],
    } as unknown as ChangesList);
    const changes = await open();
    expect(changes.list()?.git).toBe(false);
    const calls = api.changes.mock.calls.length;
    await changes.initGit();
    // The folder the thread works in, as everything else that acts on the folder.
    expect(api.initGit).toHaveBeenCalledWith(threads.folder());
    expect(api.changes).toHaveBeenCalledTimes(calls + 1);
    expect(changes.list()?.git).toBe(true);
    expect(changes.busy()).toBeUndefined();
  });

  it.each(['success', 'failure'])(
    'ignores late diff %s and completion while the next file is still loading',
    async (result) => {
      const changes = await open();
      const first = deferred<never>();
      const second = deferred<never>();
      const original = api.diff.getMockImplementation()!;
      api.diff.mockImplementation((_id, _source, path) => (path === 'src/a.ts' ? first.promise : second.promise));
      try {
        changes.open('src/a.ts');
        await flushEffects();
        changes.select('src/b.ts');
        await flushEffects();
        if (result === 'success') first.resolve({ path: 'src/a.ts' } as never);
        else first.reject(new Error('The previous diff failed.'));
        await vi.advanceTimersByTimeAsync(0);
        expect(changes.model()).toBeUndefined();
        expect(changes.modelError()).toBeUndefined();
        expect(changes.modelLoading()).toBe(true);
        second.resolve({ path: 'src/b.ts' } as never);
        await vi.advanceTimersByTimeAsync(0);
        expect(changes.model()).toMatchObject({ path: 'src/b.ts' });
        expect(changes.modelLoading()).toBe(false);
      } finally {
        first.resolve({ path: 'src/a.ts' } as never);
        second.resolve({ path: 'src/b.ts' } as never);
        api.diff.mockImplementation(original);
      }
    },
  );

  it('a failed list is the error', async () => {
    api.changes.mockRejectedValueOnce(new Error('not a repository'));
    const changes = await open();
    expect(changes.error()).toBe('not a repository');
  });

  it("loads the thread's saved batch, mirrors changes a moment later, and drops them with a reverted file", async () => {
    const changes = await make(comment('c1', 'src/a.ts'));
    expect(changes.comments()).toHaveLength(1);
    changes.select('src/b.ts');
    changes.save({ side: 'new', line: 4, snippet: 'x', text: 'why?' });
    expect(changes.counts().get('src/b.ts')).toBe(1);
    expect(api.putReviewComments).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(400);
    expect(api.putReviewComments).toHaveBeenCalledTimes(1);

    await changes.revert('src/a.ts');
    expect(api.revert).toHaveBeenCalledWith('t1', 'thread', 'src/a.ts');
    expect(changes.comments().map((c) => c.file)).toEqual(['src/b.ts']);
    expect(TestBed.inject(ToastStore).items().at(-1)?.text).toMatch(/dropped 1 comment/);
  });

  it('recovers a stale edit from the service without dropping independent changes or blocking later writes', async () => {
    const changes = await make(comment('a', 'src/a.ts'));
    changes.select('src/a.ts');
    api.putReviewComments.mockRejectedValueOnce(new ReviewConflict());
    changes.save({ ...saved[0], text: 'local' });
    changes.save({ side: 'new', line: 3, snippet: 'snippet', text: 'independent' });
    saved = [{ ...saved[0], text: 'other client' }];
    await vi.advanceTimersByTimeAsync(450);
    expect(changes.comments().map((c) => c.text)).toEqual(['other client', 'independent']);
    expect(api.putReviewComments).toHaveBeenCalledTimes(2);
    changes.save({ ...saved[0], text: 'after refresh' });
    await vi.advanceTimersByTimeAsync(450);
    expect(api.putReviewComments).toHaveBeenLastCalledWith('t1', [
      { ...saved[0], text: 'after refresh' },
      expect.objectContaining({ text: 'independent' }),
    ]);
  });

  it('edits and removes a comment', async () => {
    const changes = await make();
    changes.select('src/a.ts');
    changes.save({ side: 'old', line: 2, snippet: 's', text: 'one' });
    const id = changes.comments()[0].id;
    changes.save({ id, side: 'old', line: 2, snippet: 's', text: 'two' });
    expect(changes.comments()[0].text).toBe('two');
    changes.remove(id);
    expect(changes.comments()).toHaveLength(0);
    changes.save({ side: 'old', line: 1, snippet: 's', text: 'x' });
    changes.discardAll();
    expect(changes.commentCount()).toBe(0);
  });

  it('sends once the agent is idle and restores comments on failure', async () => {
    const changes = await make(comment('c1', 'src/a.ts', 2), comment('c2', 'src/a.ts', 1));
    changes.open();
    chat.running.set(true);
    await changes.send();
    expect(chat.send).not.toHaveBeenCalled();
    chat.running.set(false);
    await changes.send();
    expect(chat.send).toHaveBeenCalledTimes(1);
    expect(changes.mode()).toBe('chat');
    expect(changes.comments()).toHaveLength(0);

    saved = [comment('c3', 'src/a.ts')];
    chat.threadId.set('t2');
    await flushEffects();
    chat.send.mockRejectedValueOnce(new Error('offline'));
    await changes.send();
    expect(changes.comments()).toHaveLength(1);
    expect(chat.setRunError).toHaveBeenCalledWith({ message: 'offline' });
  });

  it('requires a new click when another client edits the displayed batch', async () => {
    const changes = await make(comment('c1', 'src/a.ts'));
    saved = [{ ...saved[0], text: 'edited elsewhere' }];
    await changes.send();
    expect(chat.send).not.toHaveBeenCalled();
    expect(changes.comments()).toEqual(saved);
    await changes.send();
    expect(chat.send).toHaveBeenCalledOnce();
  });

  it.each([
    { agent: 'pi', local: undefined, blocked: false },
    { agent: 'ACP', local: {}, blocked: true },
  ])('while $agent waits for an answer, blocks a review: $blocked', async ({ local, blocked }) => {
    const changes = await make(comment('c1', 'src/a.ts'));
    chat.localAgentThread.set(local);
    chat.agentBusy.set(local ? 'waiting' : undefined);
    expect(changes.sendBlockReason()).toBe(blocked ? 'Freehand is waiting for your answer' : undefined);
    await changes.send();
    expect(chat.send).toHaveBeenCalledTimes(blocked ? 0 : 1);
    expect(changes.commentCount()).toBe(blocked ? 1 : 0);
  });

  it('keeps edits made locally while approval is checking the server', async () => {
    const changes = await make(comment('c1', 'src/a.ts'));
    const pending = deferNext<ReviewComment[]>(api.reviewComments);
    const sending = changes.send();
    changes.remove('c1');
    await vi.advanceTimersByTimeAsync(1000);
    pending.resolve(saved);
    await sending;
    expect(chat.send).not.toHaveBeenCalled();
    expect(changes.comments()).toEqual([]);
  });

  describe('the Outcome source', () => {
    const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    const merged = () => thread('t1', { state: idleState({ outcome: { kind: 'merged', head: HEAD, at: 1000 } }) });

    it('exposes a read-only outcome diff with comments when a thread gains an outcome', async () => {
      const changes = await open();
      expect(changes.hasOutcome()).toBe(false);
      threads.open(merged());
      expect(changes.hasOutcome()).toBe(true);
      expect(changes.outcome()).toMatchObject({ kind: 'merged' });

      changes.setSource('outcome');
      await flushEffects();
      expect(api.changes).toHaveBeenLastCalledWith('t1', 'outcome', expect.anything());
      expect(changes.summary()).toBe('3 files, +5 −1, in the outcome, merged as a1b2c3d');
      changes.select('src/a.ts');
      await flushEffects();
      expect(api.diff).toHaveBeenLastCalledWith('t1', 'outcome', 'src/a.ts', expect.anything());
      expect(changes.subtitle()).toBe('in the outcome, merged as a1b2c3d');
      expect(changes.editable()).toBe(false);
      expect(await changes.revert('src/a.ts')).toBe(false);
      await changes.stageAll();
      expect(api.revert).not.toHaveBeenCalled();
      expect(api.stage).not.toHaveBeenCalled();
      changes.select('src/b.ts');
      changes.save({ side: 'new', line: 2, snippet: 'x', text: 'is this still needed?' });
      expect(changes.counts().get('src/b.ts')).toBe(1);
    });

    it.each(['last', 'base'] as const)('does not allow stage or revert from a %s comparison', async (source) => {
      const changes = await open();
      changes.setSource(source, 'main');
      expect(changes.editable()).toBe(false);
      expect(await changes.revert('src/a.ts')).toBe(false);
      await changes.stageAll();
      expect(api.revert).not.toHaveBeenCalled();
      expect(api.stage).not.toHaveBeenCalled();
    });

    it('falls back to "This thread" when the open thread has no outcome, and follows a commit that moves the head', async () => {
      threads.open(merged());
      const changes = await open();
      changes.setSource('outcome');
      await flushEffects();
      const before = api.changes.mock.calls.length;
      // A later commit extends the outcome: the list is asked for again.
      threads.open(
        thread('t1', { state: idleState({ outcome: { kind: 'committed', head: 'f'.repeat(40), at: 2000 } }) }),
      );
      await flushEffects();
      expect(api.changes.mock.calls.length).toBeGreaterThan(before);
      // Another thread, without one.
      threads.open(thread('t2'));
      TestBed.tick();
      expect(changes.source()).toBe('thread');
    });
  });
  it('regression: reverting in a previous thread preserves the current thread comments', async () => {
    const changes = await make(comment('a', 'src/a.ts'));
    const pending = deferNext<undefined>(api.revert);
    const reverting = changes.revert('src/a.ts');
    saved = [comment('b', 'src/a.ts')];
    chat.threadId.set('t2');
    threads.open(thread('t2'));
    await flushEffects();
    expect(changes.comments().map((c) => c.id)).toEqual(['b']);
    pending.resolve(undefined);
    await reverting;
    expect(changes.comments().map((c) => c.id)).toEqual(['b']);
  });

  it('regression: late review-send failure cannot restore comments into another thread', async () => {
    const changes = await make(comment('a', 'src/a.ts'));
    const pending = deferNext<undefined>(chat.send);
    const sending = changes.send();
    await vi.advanceTimersByTimeAsync(0);
    saved = [comment('b', 'src/b.ts')];
    chat.threadId.set('t2');
    threads.open(thread('t2'));
    await flushEffects();
    pending.reject(new Error('old send failed'));
    await sending;
    expect(changes.comments().map((c) => c.id)).toEqual(['b']);
    await vi.advanceTimersByTimeAsync(400);
    expect(api.putReviewComments).toHaveBeenCalledWith('t1', [comment('a', 'src/a.ts')]);
    expect(chat.setRunError).not.toHaveBeenCalled();
  });

  it.each([
    { transcript: 'of an agent has the message', agent: true, shown: true, delivered: true },
    { transcript: 'of an agent does not have the message', agent: true, shown: false, delivered: false },
    // Pi's start shows a prompt before pi takes it, and its finished transcript names the entry itself.
    { transcript: 'of pi has the message, which proves nothing', agent: false, shown: true, delivered: false },
    { transcript: 'of Pi has an earlier version of this review', agent: false, earlier: true, delivered: false },
    // The host records the comments with the message once pi has taken them.
    { transcript: 'of pi has a message that carries the comments', agent: false, carried: true, delivered: true },
  ])('checks a review left during its send once the transcript $transcript', async (at) => {
    const { agent, delivered } = at;
    const [first, second] = [comment('a', 'src/a.ts'), comment('b', 'src/b.ts')];
    chat.localAgentThread.set(agent ? {} : undefined);
    const changes = await make(first, second);
    const show = async (id: string) => {
      chat.threadId.set(id);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
    };
    const pending = deferNext<undefined>(chat.send);
    const sending = changes.send();
    await pending.started;
    const message = { id: chat.send.mock.calls[0][0].messageId };
    await show('t2');
    pending.reject(new Error('unconfirmed'));
    await sending;

    // The cached transcript still has the message that was added before the host answered.
    chat.messages.set([message]);
    chat.requestStatus.set('loading');
    await show('t1');
    expect(changes.comments()).toEqual([first, second]);
    changes.select('src/b.ts');
    changes.save({ id: 'b', side: 'new', line: 1, snippet: 's', text: 'edited' });

    chat.messages.set(at.shown ? [message] : []);
    const review = at.earlier ? [first, { ...second, text: 'older' }] : [first, second];
    chat.blocks.set(at.carried || at.earlier ? [{ kind: 'user', review }] : []);
    chat.requestStatus.set('idle');
    TestBed.tick();
    const edited = { ...second, text: 'edited' };
    expect(changes.comments()).toEqual(delivered ? [edited] : [first, edited]);
    expect(chat.send).toHaveBeenCalledOnce();
  });

  // Both real stores over a simulated HTTP stream.
  const openReview = async (engine: 'acp' | 'pi' = 'acp') => {
    const acp = (id: string) => thread(id, { harness: { kind: 'acp', agentId: 'freehand' } });
    threads.open(engine === 'acp' ? acp('t1') : thread('t1'));
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideCopilotKit({
          selfManagedAgents: {
            pi: new HttpAgent({ url: 'http://127.0.0.1:1/agent/pi/run' }),
            'pi-bg': new HttpAgent({ url: 'http://127.0.0.1:1/agent/pi-bg/run' }),
          },
        }),
        { provide: ThreadsStore, useValue: threads },
        { provide: HealthStore, useValue: { state: () => 'ok', epoch: () => 0 } },
        { provide: ChatTree, useValue: { branch: () => undefined, refresh: async () => undefined } },
        ...provideMockApi([
          [acpProvidersOptions, async () => [], () => []],
          [changesComments, api.reviewComments, (o) => [o.path?.['id']]],
          [changesPutComments, api.putReviewComments, (o) => [o.path?.['id'], o.body?.['comments']]],
        ]),
      ],
    });
    const settle = async () => {
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
    };
    const session = TestBed.inject(ChatStore);
    await settle();
    const changes = await make(comment('c1', 'src/a.ts'));
    await settle();
    expect(changes.commentCount()).toBe(1);
    return { session, changes, settle, acp };
  };

  it('preserves the original review when leaving before confirmation', async () => {
    const { session, changes, settle, acp } = await openReview();
    const { response, stream } = fakeEventStream();
    const http = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response);
    try {
      const sending = changes.send();
      await settle();
      expect(http).toHaveBeenCalled();
      threads.open(acp('t2'));
      await settle();
      if (stream.desiredSize) stream.close();
      await settle();
      await sending;
      await vi.advanceTimersByTimeAsync(1500);
      expect(session.runError()).toBeUndefined();
      expect(api.putReviewComments.mock.calls.some(([id]) => id === 't2')).toBe(false);
      // Delivery is unknown. The last durable copy must not silently become an empty batch.
      expect(api.putReviewComments).toHaveBeenLastCalledWith('t1', [comment('c1', 'src/a.ts')]);
    } finally {
      http.mockRestore();
    }
  });

  it.each([
    { end: 'HTTP refusal', accepted: false },
    { end: 'reconnect', accepted: false },
    { end: 'reconnect', accepted: true },
    { end: 'EOF', accepted: false },
    { end: 'EOF', accepted: true },
  ])('persists only unconfirmed comments on $end (accepted: $accepted)', async ({ end, accepted }) => {
    const { session, changes, settle } = await openReview();
    const run = vi.spyOn(session.agent(), 'run');
    const { response, stream, emit } = fakeEventStream();
    const http = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(end === 'HTTP refusal' ? new Response('busy', { status: 409 }) : response);
    try {
      const sending = changes.send();
      await settle();
      expect(run).toHaveBeenCalledOnce();
      const input = run.mock.calls[0][0];
      const { threadId, runId } = input;
      if (end === 'EOF') {
        // A replay without a message or finish confirms nothing and must leave the composer usable.
        const { EMPTY } = await import('rxjs');
        vi.spyOn(session.agent(), 'connect').mockReturnValue(EMPTY);
      }
      if (accepted || end === 'EOF') {
        emit({ type: EventType.RUN_STARTED, threadId, runId, ...(accepted && { input }) });
        await settle();
      }
      if (end === 'reconnect') {
        session.reconnect();
        await settle();
      }
      if (stream.desiredSize) stream.close();
      await settle();
      await sending;
      await vi.advanceTimersByTimeAsync(1500);
      expect(run).toHaveBeenCalledOnce();
      expect(changes.comments()).toEqual(accepted ? [] : [comment('c1', 'src/a.ts')]);
      // The service consumes the accepted snapshot. An empty client write could erase a newer batch.
      if (accepted) expect(api.putReviewComments).not.toHaveBeenCalled();
      else expect(api.putReviewComments).toHaveBeenLastCalledWith('t1', [comment('c1', 'src/a.ts')]);
      if (end === 'EOF') {
        session.setDraft('next message');
        expect(session.canSend()).toBe(true);
      }
    } finally {
      http.mockRestore();
    }
  });

  it.each(['acp', 'pi'] as const)('clears a restored review only on a confirmed %s replay', async (engine) => {
    const { session, changes, settle } = await openReview(engine);
    const run = vi.spyOn(session.agent(), 'run');
    const http = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('', { headers: { 'Content-Type': 'text/event-stream' } }));
    try {
      await changes.send();
      await settle();
      const comments = [comment('c1', 'src/a.ts')];
      expect(session.messages()).toEqual([]);
      expect(session.runError()).toBeDefined();
      expect(changes.comments()).toEqual(comments);
      const { of } = await import('rxjs');
      const { threadId, runId, messages } = run.mock.calls[0][0];
      const connect = vi.spyOn(session.agent(), 'connect');
      const replay = async (rows: object[]) => {
        connect.mockReturnValueOnce(
          of(
            { type: EventType.RUN_STARTED, threadId, runId },
            { type: EventType.MESSAGES_SNAPSHOT, messages: rows },
            { type: EventType.RUN_FINISHED, threadId, runId },
          ),
        );
        session.reconnect();
        await settle();
        await settle();
      };
      await replay(messages);
      if (engine === 'pi') {
        expect(changes.comments()).toEqual(comments);
        await replay([
          { id: 'entry-2', role: 'user', content: 'review' },
          { id: 'review:entry-1', role: 'activity', activityType: 'pi.review', content: { comments } },
        ]);
      }
      expect(changes.comments()).toEqual([]);
      await vi.advanceTimersByTimeAsync(1500);
      expect(api.putReviewComments).toHaveBeenLastCalledWith('t1', []);
      expect(run).toHaveBeenCalledOnce();
    } finally {
      http.mockRestore();
    }
  });

  const openInterruptedReview = async (engine: 'acp' | 'pi') => {
    const { session, changes, settle } = await openReview(engine);
    const { of } = await import('rxjs');
    vi.spyOn(session.agent(), 'run').mockImplementationOnce((input) =>
      of(
        { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId, input },
        {
          type: EventType.RUN_FINISHED,
          threadId: input.threadId,
          runId: input.runId,
          outcome: {
            type: 'interrupt',
            interrupts: [
              {
                id: 'p1',
                reason: 'pi.ui.select',
                message: 'Edit file',
                metadata: { method: 'select', title: 'Edit file', options: ['Allow once', 'Deny once'] },
              },
            ],
          },
        },
      ),
    );
    await session.send({ text: 'ask', fileRefs: [], images: [] });
    await settle();
    expect(session.running()).toBe(false);
    expect(session.promptActive()).toBe(true);
    return { session, changes, settle };
  };

  it('keeps the review while ACP is waiting for an approval', async () => {
    const { changes, settle } = await openInterruptedReview('acp');
    const queued = vi.spyOn(TestBed.inject(BackendService), 'fetch').mockResolvedValueOnce(
      new Response('data: {"type":"RUN_ERROR","message":"Agent run failed"}\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    );
    await changes.send();
    await settle();
    await vi.advanceTimersByTimeAsync(1500);
    expect(changes.comments()).toEqual([comment('c1', 'src/a.ts')]);
    expect(queued).not.toHaveBeenCalled();
    expect(api.putReviewComments).not.toHaveBeenCalledWith('t1', []);
  });

  it.each([
    ['bare', 'EOF'],
    ['accepted', 'disconnect'],
  ])('allows another prompt and review after a %s ACP start, %s and idle status', async (stage, end) => {
    const { session: chat, changes, settle } = await openReview();
    const run = vi.spyOn(chat.agent(), 'run');
    const { response, stream, emit } = fakeEventStream();
    const http = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response);
    try {
      chat.setDraft('hello');
      const sent = chat.submit();
      await settle();
      const input = run.mock.calls[0][0];
      const { threadId, runId } = input;
      const start = { type: EventType.RUN_STARTED, threadId, runId, ...(stage === 'accepted' && { input }) };
      emit(start);
      await settle();
      expect(chat.promptActive()).toBe(true);
      // The host committed the prompt even when the start carried no input.
      const { of } = await import('rxjs');
      const connect = vi
        .spyOn(chat.agent(), 'connect')
        .mockReturnValueOnce(
          of(
            { type: EventType.RUN_STARTED, threadId, runId },
            { type: EventType.MESSAGES_SNAPSHOT, messages: input.messages },
            { type: EventType.RUN_FINISHED, threadId, runId },
          ),
        );
      if (end === 'EOF') stream.close();
      else stream.error(new TypeError('connection lost'));
      await settle();
      await sent;
      threads.pushStatus({
        type: 'state',
        id: threadId,
        state: idleState({ lastRunId: runId }),
      });
      await settle();
      await vi.advanceTimersByTimeAsync(1500);
      expect(chat.running()).toBe(false);
      expect(chat.waitingForAnswer()).toBe(false);
      expect(connect).toHaveBeenCalledOnce();
      expect(chat.draft()).toBe('');
      expect(chat.runError()).toBeUndefined();
      expect(changes.sendBlockReason()).toBeUndefined();

      chat.setDraft('another message');
      expect(chat.canSend()).toBe(true);
      run.mockImplementationOnce((next) =>
        of(
          { type: EventType.RUN_STARTED, threadId, runId: next.runId, input: next },
          { type: EventType.RUN_FINISHED, threadId, runId: next.runId },
        ),
      );
      await chat.submit();
      await settle();
      expect(run).toHaveBeenCalledTimes(2);
    } finally {
      http.mockRestore();
    }
  });

  it.each(['refused', 'offline', 'accepted'])(
    'keeps the review if Pi steering fails during an interrupt (%s)',
    async (status) => {
      const { session, changes, settle } = await openInterruptedReview('pi');
      const queued = vi.spyOn(TestBed.inject(BackendService), 'fetch');
      if (status === 'offline') queued.mockRejectedValueOnce(new TypeError('offline'));
      else if (status === 'refused') queued.mockResolvedValueOnce(new Response('busy', { status: 409 }));
      else
        // Pi names the message it queued.
        queued.mockImplementationOnce(async (_path, init) => {
          const [{ id }] = JSON.parse(String(init?.body)).messages;
          const receipt = { type: EventType.CUSTOM, name: 'pi.accepted', value: {}, metadata: { piKitAccepted: id } };
          const events = [{ type: EventType.RUN_STARTED }, receipt, { type: EventType.RUN_FINISHED }];
          return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
        });
      await changes.send();
      await settle();
      await vi.advanceTimersByTimeAsync(1500);
      expect(queued).toHaveBeenCalledOnce();
      expect(JSON.parse(String(queued.mock.calls[0][1]?.body)).forwardedProps).toMatchObject({
        streamingBehavior: 'steer',
        review: { comments: [comment('c1', 'src/a.ts')] },
      });
      if (status !== 'accepted') expect(session.runError()).toBeDefined();
      const expected = status === 'accepted' ? [] : [comment('c1', 'src/a.ts')];
      expect.soft(changes.comments()).toEqual(expected);
      if (status === 'accepted') expect(api.putReviewComments).not.toHaveBeenCalled();
      else expect(api.putReviewComments).toHaveBeenLastCalledWith('t1', expected);
    },
  );

  it('restores a failed send without removing comments written while it was pending', async () => {
    const changes = await make(comment('original', 'src/a.ts'));
    const pending = deferNext<undefined>(chat.send);
    const sending = changes.send();
    await vi.advanceTimersByTimeAsync(0);
    changes.select('src/b.ts');
    changes.save({ side: 'new', line: 1, snippet: 'new', text: 'a newer comment' });
    const newer = changes.comments()[0];
    pending.reject(new Error('offline'));
    await sending;
    expect(changes.comments()).toEqual([comment('original', 'src/a.ts'), newer]);
  });

  it('loads saved comments again when returning to a thread with no pending edits', async () => {
    const changes = await make(comment('old', 'src/a.ts'));
    chat.threadId.set('t2');
    await flushEffects();
    saved = [comment('updated elsewhere', 'src/a.ts')];
    chat.threadId.set('t1');
    await flushEffects();
    expect(changes.comments()).toEqual(saved);
  });

  it('does not clear the next thread’s busy state when an older revert finishes', async () => {
    const changes = await make();
    const a = deferred<undefined>();
    const b = deferred<undefined>();
    api.revert.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    const first = changes.revert('src/a.ts');
    chat.threadId.set('t2');
    await flushEffects();
    const second = changes.revert('src/b.ts');
    a.resolve(undefined);
    await first;
    expect(changes.busy()).toBe('Reverting src/b.ts');
    b.resolve(undefined);
    await second;
    expect(changes.busy()).toBeUndefined();
  });
});
