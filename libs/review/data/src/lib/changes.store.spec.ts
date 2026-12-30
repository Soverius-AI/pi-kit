import { EventType, HttpAgent } from '@ag-ui/client';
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
import { fakeEventStream, fakeThreads, idleState, thread } from '@pi-kit/testing';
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

  const make = async () => {
    const store = TestBed.inject(ChangesStore);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    return store;
  };
  const open = async (store: ChangesStore) => {
    TestBed.inject(UiStore).setPanel('changes');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    TestBed.tick();
    return store;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    saved = [];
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
      const changes = await open(await make());
      expect(changes.editable()).toBe(false);
      changes.open();
      changes.select('src/a.ts');
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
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

  it('does not fetch until the panel (or review mode) is shown, then loads the list and groups it by folder', async () => {
    const changes = await make();
    expect(api.changes).not.toHaveBeenCalled();
    await open(changes);
    expect(api.changes).toHaveBeenCalledWith('t1', 'thread', expect.anything());
    expect(changes.files()).toHaveLength(3);
    expect(changes.groups().map((g) => g.dir)).toEqual(['', 'src']);
    expect(changes.totals()).toEqual({ added: 5, removed: 1 });
    expect(threads.want).toHaveBeenCalledWith('changes', true);
  });

  it('keeps the list loaded for a shown summary (the header pill) with the panel closed', async () => {
    const changes = await make();
    changes.showSummary(true);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.changes).toHaveBeenCalledWith('t1', 'thread', expect.anything());
    expect(changes.totals()).toEqual({ added: 5, removed: 1 });
    expect(changes.mode()).toBe('chat');
    expect(threads.want).toHaveBeenCalledWith('changes', true);
  });

  it('review mode opens on the first file and fetches its diff', async () => {
    const changes = await open(await make());
    changes.open();
    expect(changes.mode()).toBe('review');
    expect(changes.selectedId()).toBe('src/a.ts');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.diff).toHaveBeenCalledWith('t1', 'thread', 'src/a.ts', expect.anything());
    expect(changes.model()).toMatchObject({ path: 'src/a.ts' });
    expect(changes.subtitle()).toBe('changed in run 2');
    expect(changes.viewedCount()).toBe(1);
    changes.next();
    expect(changes.selectedId()).toBe('src/b.ts');
    expect(changes.nextName()).toBe('README.md');
  });

  it('shows cached files immediately, clears the previous file while loading, and keeps unchanged models stable', async () => {
    const changes = await open(await make());
    changes.open('src/a.ts');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    const first = changes.model();
    changes.select('src/b.ts');
    expect(changes.model()).toBeUndefined();
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    changes.select('src/a.ts');
    expect(changes.model()).toBe(first);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(changes.model()).toBe(first);
    await changes.refresh();
    expect(changes.model()).toBe(first);
  });

  it('does not reload the open diff for unrelated watcher paths, but checks same-size edits to that file', async () => {
    const changes = await open(await make());
    changes.open('src/a.ts');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    const before = api.diff.mock.calls.length;
    threads.folderChanges.next({ paths: ['README.md'], overflow: false, headMoved: false });
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.diff).toHaveBeenCalledTimes(before);
    threads.folderChanges.next({ paths: ['src/a.ts'], overflow: false, headMoved: false });
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.diff).toHaveBeenCalledTimes(before + 1);
    threads.folderChanges.next({ paths: [], overflow: true, headMoved: false });
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.diff).toHaveBeenCalledTimes(before + 2);
  });

  it('keeps a file invalidation when an unrelated watcher batch arrives while its list request is pending', async () => {
    const changes = await open(await make());
    changes.open('src/a.ts');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    const before = api.diff.mock.calls.length;
    const listsBefore = api.changes.mock.calls.length;
    let finish!: (value: ChangesList) => void;
    api.changes.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    threads.folderChanges.next({ paths: ['src/a.ts'], overflow: false, headMoved: false });
    TestBed.tick();
    threads.folderChanges.next({ paths: ['README.md'], overflow: false, headMoved: false });
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    // The second batch does not start a second list request; it is folded into one trailing refresh.
    expect(api.changes).toHaveBeenCalledTimes(listsBefore + 1);
    finish(list(file('src/a.ts')));
    await vi.advanceTimersByTimeAsync(0);
    expect(api.changes).toHaveBeenCalledTimes(listsBefore + 2);
    expect(api.diff).toHaveBeenCalledTimes(before + 1);
    expect(changes.files()).toHaveLength(3);
  });

  it('reloads the open file when it is in the first of two changes that arrive back to back', async () => {
    const changes = await open(await make());
    changes.open('src/a.ts');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    const before = api.diff.mock.calls.length;
    threads.folderChanges.next({ paths: ['src/a.ts'], overflow: false, headMoved: false });
    threads.folderChanges.next({ paths: ['README.md'], overflow: false, headMoved: false });
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.diff).toHaveBeenCalledTimes(before + 1);
  });

  it('loads the new thread’s list when the thread changes while a list request is still running', async () => {
    const changes = await open(await make());
    let finish!: (value: ChangesList) => void;
    api.changes.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    threads.folderChanges.next({ paths: ['README.md'], overflow: false, headMoved: false });
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    chat.threadId.set('t2');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    finish(list(file('stale-from-t1.ts')));
    await vi.advanceTimersByTimeAsync(0);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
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
    const changes = await open(await make());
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
      const changes = await open(await make());
      let finish!: (model: never) => void;
      let fail!: (error: Error) => void;
      let next!: (model: never) => void;
      const first = new Promise<never>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
      const second = new Promise<never>((resolve) => {
        next = resolve;
      });
      const original = api.diff.getMockImplementation()!;
      api.diff.mockImplementation((_id, _source, path) => (path === 'src/a.ts' ? first : second));
      try {
        changes.open('src/a.ts');
        TestBed.tick();
        await vi.advanceTimersByTimeAsync(0);
        changes.select('src/b.ts');
        TestBed.tick();
        await vi.advanceTimersByTimeAsync(0);
        if (result === 'success') finish({ path: 'src/a.ts' } as never);
        else fail(new Error('The previous diff failed.'));
        await vi.advanceTimersByTimeAsync(0);
        expect(changes.model()).toBeUndefined();
        expect(changes.modelError()).toBeUndefined();
        expect(changes.modelLoading()).toBe(true);
        next({ path: 'src/b.ts' } as never);
        await vi.advanceTimersByTimeAsync(0);
        expect(changes.model()).toMatchObject({ path: 'src/b.ts' });
        expect(changes.modelLoading()).toBe(false);
      } finally {
        finish({ path: 'src/a.ts' } as never);
        next({ path: 'src/b.ts' } as never);
        api.diff.mockImplementation(original);
      }
    },
  );

  it('switching the source clears the selection and asks again', async () => {
    const changes = await open(await make());
    changes.select('src/b.ts');
    changes.setSource('worktree');
    expect(changes.selectedId()).toBeUndefined();
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.changes).toHaveBeenLastCalledWith('t1', 'worktree', expect.anything());
  });

  it('a failed list is the error', async () => {
    api.changes.mockRejectedValueOnce(new Error('not a repository'));
    const changes = await open(await make());
    expect(changes.error()).toBe('not a repository');
  });

  it("loads the thread's saved batch, mirrors changes a moment later, and drops them with a reverted file", async () => {
    saved = [comment('c1', 'src/a.ts')];
    const changes = await make();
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

  it('send hands one message to the chat and returns to it; a failure brings the batch back', async () => {
    saved = [comment('c1', 'src/a.ts', 2), comment('c2', 'src/a.ts', 1)];
    const changes = await make();
    changes.open();
    await changes.send();
    expect(chat.send).toHaveBeenCalledTimes(1);
    expect(changes.mode()).toBe('chat');
    expect(changes.comments()).toHaveLength(0);

    saved = [comment('c3', 'src/a.ts')];
    chat.threadId.set('t2');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    chat.send.mockRejectedValueOnce(new Error('offline'));
    await changes.send();
    expect(changes.comments()).toHaveLength(1);
    expect(chat.setRunError).toHaveBeenCalledWith({ message: 'offline' });
  });

  it('does not send while pi is running', async () => {
    saved = [comment('c1', 'src/a.ts')];
    const changes = await make();
    chat.running.set(true);
    await changes.send();
    expect(chat.send).not.toHaveBeenCalled();
  });

  it.each([
    { agent: 'pi', local: undefined, blocked: false },
    { agent: 'ACP', local: {}, blocked: true },
  ])('while $agent waits for an answer, blocks a review: $blocked', async ({ local, blocked }) => {
    saved = [comment('c1', 'src/a.ts')];
    const changes = await make();
    chat.localAgentThread.set(local);
    chat.agentBusy.set(local ? 'waiting' : undefined);
    expect(changes.sendBlockReason()).toBe(blocked ? 'Freehand is waiting for your answer' : undefined);
    await changes.send();
    expect(chat.send).toHaveBeenCalledTimes(blocked ? 0 : 1);
    expect(changes.commentCount()).toBe(blocked ? 1 : 0);
  });

  it('stages every thread file, and the working tree as a whole', async () => {
    const changes = await open(await make());
    await changes.stageAll();
    expect(api.stage).toHaveBeenCalledWith('t1', 'thread', ['src/a.ts', 'src/b.ts', 'README.md']);
    expect(TestBed.inject(ToastStore).items().at(-1)?.text).toBe('Staged 2 files with git add.');
  });

  it('refreshes when the watcher ticks while shown', async () => {
    await open(await make());
    const before = api.changes.mock.calls.length;
    threads.folderChanges.next({ paths: [], overflow: true, headMoved: false });
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.changes.mock.calls.length).toBe(before + 1);
  });
  describe('the Outcome source', () => {
    const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    const merged = () => thread('t1', { state: idleState({ outcome: { kind: 'merged', head: HEAD, at: 1000 } }) });

    it('exists only for a thread that has an outcome', async () => {
      const changes = await make();
      expect(changes.hasOutcome()).toBe(false);
      threads.open(merged());
      expect(changes.hasOutcome()).toBe(true);
      expect(changes.outcome()).toMatchObject({ kind: 'merged' });
    });

    it('asks for the outcome list and diffs, and says where it comes from in the header and under the file', async () => {
      threads.open(merged());
      const changes = await open(await make());
      changes.setSource('outcome');
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
      expect(api.changes).toHaveBeenLastCalledWith('t1', 'outcome', expect.anything());
      expect(changes.summary()).toBe('3 files, +5 −1, in the outcome, merged as a1b2c3d');
      changes.select('src/a.ts');
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
      expect(api.diff).toHaveBeenLastCalledWith('t1', 'outcome', 'src/a.ts', expect.anything());
      expect(changes.subtitle()).toBe('in the outcome, merged as a1b2c3d');
      expect(changes.editable()).toBe(false);
    });

    it('lets comments be written on it like on any source', async () => {
      threads.open(merged());
      const changes = await open(await make());
      changes.setSource('outcome');
      changes.select('src/b.ts');
      changes.save({ side: 'new', line: 2, snippet: 'x', text: 'is this still needed?' });
      expect(changes.counts().get('src/b.ts')).toBe(1);
    });

    it('does not revert or stage: it is committed history', async () => {
      threads.open(merged());
      const changes = await open(await make());
      changes.setSource('outcome');
      expect(await changes.revert('src/a.ts')).toBe(false);
      await changes.stageAll();
      expect(api.revert).not.toHaveBeenCalled();
      expect(api.stage).not.toHaveBeenCalled();
    });

    it('falls back to "This thread" when the open thread has no outcome, and follows a commit that moves the head', async () => {
      threads.open(merged());
      const changes = await open(await make());
      changes.setSource('outcome');
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
      const before = api.changes.mock.calls.length;
      // A later commit extends the outcome: the list is asked for again.
      threads.open(
        thread('t1', { state: idleState({ outcome: { kind: 'committed', head: 'f'.repeat(40), at: 2000 } }) }),
      );
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
      expect(api.changes.mock.calls.length).toBeGreaterThan(before);
      // Another thread, without one.
      threads.open(thread('t2'));
      TestBed.tick();
      expect(changes.source()).toBe('thread');
    });
  });
  it('regression: reverting in a previous thread preserves the current thread comments', async () => {
    saved = [comment('a', 'src/a.ts')];
    const changes = await make();
    let finish!: () => void;
    api.revert.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(undefined);
        }),
    );
    const reverting = changes.revert('src/a.ts');
    saved = [comment('b', 'src/a.ts')];
    chat.threadId.set('t2');
    threads.open(thread('t2'));
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(changes.comments().map((c) => c.id)).toEqual(['b']);
    finish();
    await reverting;
    expect(changes.comments().map((c) => c.id)).toEqual(['b']);
  });

  it('regression: late review-send failure cannot restore comments into another thread', async () => {
    saved = [comment('a', 'src/a.ts')];
    const changes = await make();
    let fail!: (error: Error) => void;
    chat.send.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    const sending = changes.send();
    saved = [comment('b', 'src/b.ts')];
    chat.threadId.set('t2');
    threads.open(thread('t2'));
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    fail(new Error('old send failed'));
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
    saved = [first, second];
    chat.localAgentThread.set(agent ? {} : undefined);
    const changes = await make();
    const show = async (id: string) => {
      chat.threadId.set(id);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
    };
    let fail!: (error: Error) => void;
    chat.send.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    const sending = changes.send();
    const message = { id: chat.send.mock.calls[0][0].messageId };
    await show('t2');
    fail(new Error('unconfirmed'));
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
    saved = [comment('c1', 'src/a.ts')];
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
    const changes = await make();
    await settle();
    expect(changes.commentCount()).toBe(1);
    return { session, changes, settle, acp };
  };

  it.each(['error', 'stop'])('keeps an unconfirmed review recoverable when leaving before %s', async (outcome) => {
    const { session, changes, settle, acp } = await openReview();
    const run = vi.spyOn(session.agent(), 'run');
    const { response, stream, emit } = fakeEventStream();
    const http = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response);
    try {
      const sending = changes.send();
      await settle();
      expect(http).toHaveBeenCalled();
      const { threadId, runId } = run.mock.calls[0][0];
      threads.open(acp('t2'));
      await settle();
      const events = [
        { type: EventType.RUN_STARTED, threadId, runId },
        { type: EventType.MESSAGES_SNAPSHOT, messages: [] },
        outcome === 'stop'
          ? { type: EventType.RUN_FINISHED, threadId, runId, result: { aborted: true } }
          : { type: EventType.RUN_ERROR, message: 'Unsupported agent setting.' },
      ];
      // The old response body may already be cancelled by navigation.
      if (stream.desiredSize) {
        events.forEach(emit);
        stream.close();
      }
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
    'HTTP refusal',
    'error before start',
    'empty stream',
    'bare start then EOF',
    'transport failure',
    'reconnect',
    'accepted then EOF',
    'accepted then transport failure',
    'accepted then reconnect',
  ])('retains the review until the host takes it on the current thread (%s)', async (mode) => {
    const { session, changes, settle } = await openReview();
    const run = vi.spyOn(session.agent(), 'run');
    const { response, stream, emit } = fakeEventStream();
    const http = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(mode === 'HTTP refusal' ? new Response('busy', { status: 409 }) : response);
    try {
      const sending = changes.send();
      await settle();
      expect(run).toHaveBeenCalledOnce();
      const input = run.mock.calls[0][0];
      const { threadId, runId } = input;
      const accepted = mode.startsWith('accepted');
      if (accepted || mode === 'bare start then EOF') {
        emit({ type: EventType.RUN_STARTED, threadId, runId, ...(accepted && { input }) });
        await settle();
      }
      if (mode === 'error before start')
        emit({ type: EventType.RUN_ERROR, message: 'Thread already running', code: 'THREAD_ALREADY_RUNNING' });
      if (mode.endsWith('reconnect')) {
        session.reconnect();
        await settle();
      }
      if (stream.desiredSize) {
        if (mode.endsWith('transport failure')) stream.error(new Error('network'));
        else stream.close();
      }
      await settle();
      await sending;
      await vi.advanceTimersByTimeAsync(1500);
      expect(run).toHaveBeenCalledOnce();
      expect(api.putReviewComments).toHaveBeenLastCalledWith('t1', accepted ? [] : [comment('c1', 'src/a.ts')]);
    } finally {
      http.mockRestore();
    }
  });

  it('drops an unconfirmed review on the current thread only once the host transcript has its message', async () => {
    const { session, changes, settle } = await openReview();
    const run = vi.spyOn(session.agent(), 'run');
    const http = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('', { headers: { 'Content-Type': 'text/event-stream' } }));
    try {
      await changes.send();
      await settle();
      expect(session.messages()).toEqual([]);
      expect(session.runError()).toBeDefined();
      expect(changes.comments()).toEqual([comment('c1', 'src/a.ts')]);

      const { of } = await import('rxjs');
      const { threadId, runId, messages } = run.mock.calls[0][0];
      vi.spyOn(session.agent(), 'connect').mockReturnValueOnce(
        of(
          { type: EventType.RUN_STARTED, threadId, runId },
          { type: EventType.MESSAGES_SNAPSHOT, messages },
          { type: EventType.RUN_FINISHED, threadId, runId },
        ),
      );
      session.reconnect();
      await settle();
      await settle();
      expect(changes.comments()).toEqual([]);
      expect(run).toHaveBeenCalledOnce();
    } finally {
      http.mockRestore();
    }
  });

  it('drops an unconfirmed pi review only once a message of the host transcript carries its comments', async () => {
    const { session, changes, settle } = await openReview('pi');
    const run = vi.spyOn(session.agent(), 'run');
    const http = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('', { headers: { 'Content-Type': 'text/event-stream' } }));
    try {
      await changes.send();
      await settle();
      expect(session.runError()).toBeDefined();
      expect(changes.comments()).toEqual([comment('c1', 'src/a.ts')]);

      const { of } = await import('rxjs');
      const { threadId, runId, messages } = run.mock.calls[0][0];
      const connect = vi.spyOn(session.agent(), 'connect');
      const replay = async (transcript: object[]) => {
        connect.mockReturnValueOnce(
          of(
            { type: EventType.RUN_STARTED, threadId, runId },
            { type: EventType.MESSAGES_SNAPSHOT, messages: transcript },
            { type: EventType.RUN_FINISHED, threadId, runId },
          ),
        );
        session.reconnect();
        await settle();
        await settle();
      };
      // Pi's start shows the prompt under the id the client gave it, before pi has taken it.
      await replay(messages);
      expect(changes.comments()).toEqual([comment('c1', 'src/a.ts')]);

      // Pi names the entry itself, and the host puts the comments pi took after it.
      await replay([
        { id: 'entry-2', role: 'user', content: 'review' },
        {
          id: 'review:entry-1',
          role: 'activity',
          activityType: 'pi.review',
          content: { comments: [comment('c1', 'src/a.ts')] },
        },
      ]);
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

  it.each(['bare', 'accepted'])(
    'allows review after a truncated ACP stream and idle status (%s start)',
    async (stage) => {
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
        stream.close();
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
      } finally {
        http.mockRestore();
      }
    },
  );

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
      expect(JSON.parse(String(queued.mock.calls[0][1]?.body)).forwardedProps.streamingBehavior).toBe('steer');
      if (status !== 'accepted') expect(session.runError()).toBeDefined();
      const expected = status === 'accepted' ? [] : [comment('c1', 'src/a.ts')];
      expect.soft(changes.comments()).toEqual(expected);
      expect.soft(api.putReviewComments).toHaveBeenLastCalledWith('t1', expected);
    },
  );

  it('restores a failed send without removing comments written while it was pending', async () => {
    saved = [comment('original', 'src/a.ts')];
    const changes = await make();
    let fail!: (error: Error) => void;
    chat.send.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    const sending = changes.send();
    changes.select('src/b.ts');
    changes.save({ side: 'new', line: 1, snippet: 'new', text: 'a newer comment' });
    const newer = changes.comments()[0];
    fail(new Error('offline'));
    await sending;
    expect(changes.comments()).toEqual([comment('original', 'src/a.ts'), newer]);
  });

  it('loads saved comments again when returning to a thread with no pending edits', async () => {
    saved = [comment('old', 'src/a.ts')];
    const changes = await make();
    chat.threadId.set('t2');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    saved = [comment('updated elsewhere', 'src/a.ts')];
    chat.threadId.set('t1');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(changes.comments()).toEqual(saved);
  });

  it('does not clear the next thread’s busy state when an older revert finishes', async () => {
    const changes = await make();
    let firstDone!: () => void;
    let secondDone!: () => void;
    api.revert.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          firstDone = () => resolve(undefined);
        }),
    );
    const first = changes.revert('src/a.ts');
    chat.threadId.set('t2');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    api.revert.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          secondDone = () => resolve(undefined);
        }),
    );
    const second = changes.revert('src/b.ts');
    firstDone();
    await first;
    expect(changes.busy()).toBe('Reverting src/b.ts');
    secondDone();
    await second;
    expect(changes.busy()).toBeUndefined();
  });
});
