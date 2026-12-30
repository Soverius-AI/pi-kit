import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideMockApi, treeEntry, treeGet, treeLabel, treeNavigate, treeSummarize } from '@pi-kit/api';
import { ChatStore } from '@pi-kit/chat/api';
import { DialogStore, UiStore } from '@pi-kit/data-access';
import { fakeThreads, row, thread, tree } from '@pi-kit/testing';
import { ThreadsStore } from '@pi-kit/threads/api';
import { GraphStore } from './graph.store';

const rows = [
  row('root', { kind: 'root', endId: null, turn: null, number: '0' }),
  row('u1', { parentId: 'root', number: '1', turn: 1, timestamp: '2026-01-01T00:00:00Z' }),
  row('u2', { parentId: 'u1', number: '2', turn: 2, timestamp: '2026-01-01T00:01:00Z', isLeaf: true }),
  row('u2b', {
    parentId: 'u1',
    number: '2a',
    turn: 2,
    timestamp: '2026-01-01T00:02:00Z',
    onActivePath: false,
    lane: 1,
  }),
];

describe('GraphStore', () => {
  const api = {
    tree: vi.fn(async () => tree(rows, 'u2')),
    rawTree: vi.fn(async () => ({
      entries: [{ id: 'e1', type: 'message', message: { role: 'user', content: 'hi there' } }],
      leafId: 'e1',
    })),
    entryText: vi.fn(async () => ({ text: 'first question' })),
    navigate: vi.fn(async (): Promise<unknown> => ({})),
    summarizeBranch: vi.fn(async () => ({})),
    label: vi.fn(async () => tree(rows, 'u2')),
  };
  const chat = { say: vi.fn(), reconnectAndWait: vi.fn(async () => undefined), draft: signal('') };
  let threads: ReturnType<typeof fakeThreads>;

  function delayNavigation() {
    let finish!: () => void;
    api.navigate.mockReturnValueOnce(new Promise((resolve) => (finish = () => resolve({ cancelled: false }))));
    return finish;
  }

  const make = async () => {
    const store = TestBed.inject(GraphStore);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(130);
    return store;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    chat.draft.set('');
    for (const fn of [...Object.values(api), chat.say, chat.reconnectAndWait]) fn.mockClear();
    threads = fakeThreads({ selected: thread('t1') });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: ThreadsStore, useValue: threads },
        { provide: ChatStore, useValue: chat },
        ...provideMockApi([
          [treeGet, api.tree, (o) => [o.path?.['id'], o.signal], undefined, (o) => o.query?.['raw'] !== '1'],
          [treeGet, api.rawTree, (o) => [o.path?.['id']], undefined, (o) => o.query?.['raw'] === '1'],
          [treeEntry, api.entryText, (o) => [o.path?.['id'], o.path?.['entryId']]],
          [
            treeNavigate,
            api.navigate,
            (o) => [
              o.path?.['id'],
              o.body?.['targetId'],
              ...(o.body?.['expectedRevision'] ? [o.body?.['expectedRevision']] : []),
            ],
          ],
          [treeSummarize, api.summarizeBranch, (o) => [o.path?.['id'], o.body?.['targetId']]],
          [treeLabel, api.label, (o) => [o.path?.['id'], o.body?.['targetId'], o.body?.['label']]],
        ]),
      ],
    });
  });
  afterEach(() => vi.useRealTimers());

  it('fetches the tree of the selected thread and selects the leaf row', async () => {
    const graph = await make();
    expect(api.tree).toHaveBeenCalledWith('t1', expect.anything());
    expect(graph.tree()?.rows).toHaveLength(4);
    expect(graph.selectedId()).toBe('u2');
    expect(graph.loading()).toBe(false);
    expect(graph.summary()).not.toBe('');
  });

  it('a failed fetch is the error', async () => {
    api.tree.mockRejectedValueOnce(new Error('no session'));
    const graph = await make();
    expect(graph.error()).toBe('no session');
    expect(graph.tree()).toBeUndefined();
  });

  it('switches the same thread to a browsable outline and clears native state', async () => {
    const graph = await make();
    graph.setView('entries');
    await graph.editAndBranch(rows[1]);
    expect(graph.branch()).toBeDefined();
    const outline = { ...tree(rows.slice(0, 3)), readOnly: true };
    api.tree.mockResolvedValueOnce(outline);
    threads.open(thread('t1', { harness: { kind: 'acp', agentId: 'freehand' } }));
    TestBed.tick();
    // The edit stays marked, so that Enter cannot send it as an ordinary message to the other engine.
    await expect(graph.commitBranch()).rejects.toThrow();
    expect(graph.branch()).toBeDefined();
    graph.cancelBranch();
    expect(graph.view()).toBe('turns');
    await vi.advanceTimersByTimeAsync(130);
    expect(graph.tree()).toEqual(outline);
    expect(await graph.recallLast()).toBe(false);
    expect(graph.readOnly()).toBe(true);
    graph.goHereById('u1');
    expect(graph.selectedId()).toBe('u1');
    graph.setView('entries');
    graph.showContext();
    expect(graph.view()).toBe('turns');
    await graph.goHere(rows[1]);
    await graph.editAndBranch(rows[1]);
    await graph.forkToThread(rows[1]);
    await graph.label(rows[1]);
    await graph.summarize(rows[1]);
    expect(graph.branch()).toBeUndefined();
    expect(api.entryText).toHaveBeenCalledTimes(1);
    expect(api.rawTree).not.toHaveBeenCalled();
    expect(api.navigate).not.toHaveBeenCalled();
    expect(api.summarizeBranch).not.toHaveBeenCalled();
    expect(threads.fork).not.toHaveBeenCalled();
    threads.open(thread('t1'));
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(130);
    expect(graph.readOnly()).toBe(false);
    await graph.goHere(rows[1]);
    expect(api.navigate).toHaveBeenCalledWith('t1', 'u1-end');
  });

  it('starts from nothing when another thread opens, and refetches when pi announces a new leaf', async () => {
    const graph = await make();
    graph.setQuery('abc');
    threads.open(thread('t2'));
    TestBed.tick();
    expect(graph.tree()).toBeUndefined();
    expect(graph.query()).toBe('');
    await vi.advanceTimersByTimeAsync(130);
    expect(api.tree).toHaveBeenLastCalledWith('t2', expect.anything());
    const calls = api.tree.mock.calls.length;
    TestBed.inject(UiStore).markTreeStale();
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(130);
    expect(api.tree.mock.calls.length).toBe(calls + 1);
  });

  it('remembers "Fold side branches" per thread', async () => {
    const graph = await make();
    expect(graph.fold()).toBe(true);
    graph.setFold(false);
    expect(localStorage.getItem('pk.graph.fold.t1')).toBe('0');
    threads.open(thread('t2'));
    TestBed.tick();
    expect(graph.fold()).toBe(true);
    threads.open(thread('t1'));
    TestBed.tick();
    expect(graph.fold()).toBe(false);
  });

  it('finds the sibling turns for branch navigation', async () => {
    const graph = await make();
    const branch = graph.branches().get('u2');
    expect(branch).toMatchObject({ index: 0, count: 2 });
    expect(graph.branches().get('u2b')?.index).toBe(1);
    expect(graph.branches().has('u1')).toBe(false);
  });

  it('the Entries view fetches the raw entries and lists them', async () => {
    const graph = await make();
    graph.setView('entries');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(130);
    expect(graph.entries()).toEqual([
      expect.objectContaining({ id: 'e1', type: 'user', text: 'hi there', leaf: true }),
    ]);
  });

  it('"Go here" moves the leaf, replays the transcript and selects the new leaf', async () => {
    const graph = await make();
    await graph.editAndBranch(rows[1]);
    await graph.goHere(rows[1]);
    expect(api.navigate).toHaveBeenCalledWith('t1', 'u1-end');
    expect(chat.reconnectAndWait).toHaveBeenCalled();
    expect(graph.branch()).toBeUndefined();
    expect(graph.busy()).toBeUndefined();
    expect(threads.refresh).toHaveBeenCalled();
  });

  it('"Go here" on the leaf does nothing', async () => {
    const graph = await make();
    await graph.goHere(rows[2]);
    expect(api.navigate).not.toHaveBeenCalled();
  });

  it('edit and branch puts the text in the composer and cancel clears it', async () => {
    const graph = await make();
    const ui = TestBed.inject(UiStore);
    await graph.editAndBranch(rows[1]);
    expect(graph.branch()).toMatchObject({ entryId: 'u1', turn: 1 });
    expect(ui.composerText()?.text).toBe('first question');
    graph.cancelBranch();
    expect(graph.branch()).toBeUndefined();
  });

  it("commitBranch moves to the edited turn's parent and waits for the transcript", async () => {
    const graph = await make();
    await graph.editAndBranch(rows[1]);
    await graph.commitBranch();
    expect(api.navigate).toHaveBeenCalledWith('t1', 'u1');
    expect(chat.reconnectAndWait).toHaveBeenCalled();
    expect(graph.branch()).toBeUndefined();
  });

  it('keeps an edit picked while an older backend was still moving for the previous one', async () => {
    const graph = await make();
    await graph.editAndBranch(rows[1]);
    const finish = delayNavigation();
    const committing = graph.commitBranch();
    await vi.advanceTimersByTimeAsync(0);
    await graph.editAndBranch(rows[2]);
    finish();
    expect(await committing).toBeUndefined();
    expect(graph.branch()).toMatchObject({ entryId: 'u2' });
    await graph.commitBranch();
    expect(api.navigate).toHaveBeenLastCalledWith('t1', 'u2');
    expect(graph.branch()).toBeUndefined();
  });

  it('only browses a portable tree without a revision', async () => {
    const graph = await make();
    await graph.editAndBranch(rows[1]);
    api.tree.mockResolvedValueOnce({ ...tree(rows, 'u2'), branchMode: 'portable' });
    await graph.refresh();
    expect(graph.readOnly()).toBe(true);
    await expect(graph.commitBranch()).rejects.toThrow();
    await expect(graph.branchBefore('u1')).rejects.toThrow();
    await graph.goHere(rows[3]);
    expect(graph.branch()).toBeDefined();
    expect(api.navigate).not.toHaveBeenCalled();
  });

  it('keeps the pending branch when an extension cancels the navigation', async () => {
    const graph = await make();
    await graph.editAndBranch(rows[1]);
    api.navigate.mockResolvedValueOnce({ cancelled: true, leafId: 'u2' });
    await expect(graph.commitBranch()).rejects.toThrow();
    expect(chat.reconnectAndWait).not.toHaveBeenCalled();
    expect(graph.branch()).toBeDefined();
    expect(graph.busy()).toBeUndefined();
  });

  it('drops a recall that finishes after the thread or the draft changed', async () => {
    const graph = await make();
    let finish!: () => void;
    const delay = () =>
      api.entryText.mockReturnValueOnce(new Promise((resolve) => (finish = () => resolve({ text: 'late' }))));
    delay();
    const typed = graph.recallLast();
    await vi.advanceTimersByTimeAsync(0);
    chat.draft.set('new words');
    finish();
    expect(await typed).toBeUndefined();
    delay();
    const left = graph.recallLast();
    await vi.advanceTimersByTimeAsync(0);
    threads.open(thread('t2'));
    TestBed.tick();
    finish();
    expect(await left).toBeUndefined();
    expect(graph.branch()).toBeUndefined();
  });

  it('does not reconnect another thread when a move finishes after the selection changed', async () => {
    const graph = await make();
    const finish = delayNavigation();
    const moving = graph.goHere(rows[1]);
    await vi.advanceTimersByTimeAsync(0);
    threads.open(thread('t2'));
    TestBed.tick();
    expect(graph.busy()).toBeUndefined();
    finish();
    await moving;
    expect(chat.reconnectAndWait).not.toHaveBeenCalled();
  });

  it('a native tree with a revision branches with the prompt instead of moving first', async () => {
    api.tree.mockResolvedValueOnce({ ...tree(rows, 'u2'), branchMode: 'native', revision: 'r1' });
    const graph = await make();
    expect(graph.native()).toBe(true);
    api.tree.mockResolvedValueOnce({ ...tree(rows, 'u2'), branchMode: 'native', revision: 'r1' });
    await graph.editAndBranch(rows[1]);
    const intent = { turnId: 'u1', cut: 'before', expectedRevision: 'r1' };
    expect(await graph.commitBranch()).toEqual(intent);
    api.tree.mockResolvedValueOnce({ ...tree(rows, 'u2'), branchMode: 'native', revision: 'r2' });
    expect(await graph.branchBefore('u1')).toEqual({ ...intent, expectedRevision: 'r2' });
    expect(graph.branch()).toBeDefined();
    expect(api.navigate).not.toHaveBeenCalled();
  });

  it('refreshes native moves and only rebases a draft after explicit reselection', async () => {
    const revision = (revision: string) => ({ ...tree(rows, 'u2'), branchMode: 'native' as const, revision });
    api.tree.mockResolvedValueOnce(revision('r1')).mockResolvedValueOnce(revision('r1'));
    const graph = await make();
    await graph.editAndBranch(rows[1]);
    chat.draft.set('keep these changes');
    api.tree.mockResolvedValueOnce(revision('r2'));
    await graph.refresh();
    await expect(graph.commitBranch()).rejects.toThrow();
    api.tree.mockResolvedValueOnce(revision('r2'));
    await graph.editAndBranch(rows[1]);
    expect(api.entryText).toHaveBeenCalledOnce();
    expect((await graph.commitBranch())?.expectedRevision).toBe('r2');
    expect(chat.draft()).toBe('keep these changes');
    api.tree.mockResolvedValueOnce(revision('r3'));
    await graph.goHere(rows[1]);
    expect(api.navigate).toHaveBeenCalledWith('t1', 'u1-end', 'r3');
  });

  describe('a portable tree', () => {
    const portable = [
      rows[0],
      row('u1', { parentId: 'root', number: '1', turn: 1, endId: 'u1' }),
      row('u2', { parentId: 'u1', number: '2', turn: 2, endId: 'u2', isLeaf: true }),
      row('s2', { parentId: 'u1', number: '2a', turn: 2, endId: 's2', onActivePath: false }),
      row('s3', { parentId: 's2', number: '3a', turn: 3, endId: 's3', onActivePath: false }),
    ];
    const open = async () => {
      threads.open(thread('t1', { harness: { kind: 'acp', agentId: 'freehand' } }));
      api.tree.mockResolvedValueOnce({ ...tree(portable, 'u2'), branchMode: 'portable', revision: 'r1' });
      return make();
    };

    it('keeps the inline edit picked while an older navigation request was outstanding', async () => {
      const graph = await open();
      const finish = delayNavigation();
      const moving = graph.goHere(portable[3]);
      await vi.advanceTimersByTimeAsync(0);
      expect(api.navigate).toHaveBeenCalledWith('t1', 's3', 'r1');
      const moved = portable.map((r) => ({ ...r, isLeaf: r.id === 's3', onActivePath: r.id !== 'u2' }));
      const current = { ...tree(moved, 's3'), branchMode: 'portable' as const, revision: 'r2' };
      api.tree.mockResolvedValueOnce(current).mockResolvedValueOnce(current);
      await graph.editMessage('u1');
      expect(graph.branch()).toMatchObject({ entryId: 'u1', revision: 'r2' });
      finish();
      await moving;
      expect(await graph.commitBranch()).toEqual({ turnId: 'u1', cut: 'before', expectedRevision: 'r2' });
    });

    it('defers "continue after" to the prompt and keeps the typed draft', async () => {
      const graph = await open();
      expect(graph.readOnly()).toBe(false);
      expect(graph.native()).toBe(false);
      graph.continueAfter(portable[1]);
      expect(graph.branch()).toMatchObject({ entryId: 'u1', cut: 'after', portable: true });
      expect(TestBed.inject(UiStore).composerText()).toBeUndefined();
      expect(await graph.commitBranch()).toEqual({ turnId: 'u1', cut: 'after', expectedRevision: 'r1' });
      expect(api.navigate).not.toHaveBeenCalled();
      // The branch waits with the draft of its thread.
      threads.open(thread('t2'));
      TestBed.tick();
      expect(graph.branch()).toBeUndefined();
      threads.open(thread('t1', { harness: { kind: 'acp', agentId: 'freehand' } }));
      TestBed.tick();
      expect(graph.branch()).toMatchObject({ entryId: 'u1' });
    });

    it('refreshes for an inline edit immediately after a prompt finishes', async () => {
      const graph = await open();
      const last = row('new', { parentId: 'u2', turn: 3, endId: 'new' });
      api.tree.mockResolvedValueOnce({ ...tree([...portable, last], 'new'), branchMode: 'portable', revision: 'r2' });
      await graph.editMessage('new');
      expect(await graph.commitBranch()).toEqual({ turnId: 'new', cut: 'before', expectedRevision: 'r2' });
    });

    it('refuses a branch chosen on an older revision', async () => {
      const graph = await open();
      api.tree.mockResolvedValueOnce({ ...tree(portable, 'u2'), branchMode: 'portable', revision: 'r1' });
      await graph.editAndBranch(portable[2]);
      api.tree.mockResolvedValueOnce({ ...tree(portable, 'u2'), branchMode: 'portable', revision: 'r2' });
      await graph.refresh();
      await expect(graph.commitBranch()).rejects.toThrow();
      expect(graph.branch()).toBeDefined();
    });

    it('restores a saved path to its last turn and leaves the active path alone', async () => {
      const graph = await open();
      await graph.goHere(portable[1]);
      expect(api.navigate).not.toHaveBeenCalled();
      await graph.goHere(portable[3]);
      expect(api.navigate).toHaveBeenCalledWith('t1', 's3', 'r1');
      expect(chat.reconnectAndWait).toHaveBeenCalled();
    });
  });

  it('forks a row into a new thread and selects it', async () => {
    const graph = await make();
    await graph.forkToThread(rows[1]);
    expect(threads.fork).toHaveBeenCalledWith('t1', 'u1-end');
    expect(threads.select).toHaveBeenCalledWith('forked');
    expect(chat.say).toHaveBeenCalledWith('info', expect.stringContaining('into a new thread'));
  });

  it('labels a turn through the name prompt', async () => {
    const graph = await make();
    const dialogs = TestBed.inject(DialogStore);
    const pending = graph.label(rows[1]);
    dialogs.submitName(' keep ');
    await pending;
    expect(api.label).toHaveBeenCalledWith('t1', 'u1', 'keep');
  });

  it('ignores a late label response after switching to an outline', async () => {
    const graph = await make();
    let finish!: () => void;
    api.label.mockReturnValueOnce(new Promise((resolve) => (finish = () => resolve(tree(rows)))));
    const pending = graph.label(rows[1]);
    TestBed.inject(DialogStore).submitName('keep');
    await vi.advanceTimersByTimeAsync(0);
    expect(api.label).toHaveBeenCalled();
    const outline = { ...tree(rows.slice(0, 3)), readOnly: true };
    api.tree.mockResolvedValueOnce(outline);
    threads.open(thread('t1', { harness: { kind: 'acp', agentId: 'freehand' } }));
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(130);
    finish();
    await pending;
    expect(graph.tree()).toEqual(outline);
  });

  it('toggles a folded group', async () => {
    const graph = await make();
    graph.toggleGroup('g1');
    expect(graph.expanded().has('g1')).toBe(true);
    graph.toggleGroup('g1');
    expect(graph.expanded().has('g1')).toBe(false);
  });
});
