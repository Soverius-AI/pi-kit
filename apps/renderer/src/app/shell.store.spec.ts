import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  appSettingsSetSetting,
  appSettingsSettings,
  BackendService,
  EntryApiClient,
  provideMockApi,
} from '@pi-kit/api';
import { ChatStore, CommandRegistry } from '@pi-kit/chat/api';
import { DialogStore, HealthStore, ToastStore, UiStore, ViewPrefs } from '@pi-kit/data-access';
import { ChangesStore } from '@pi-kit/review/api';
import { GraphStore } from '@pi-kit/session-tree/api';
import { fakeThreads, idleState, thread } from '@pi-kit/testing';
import { AttendantStore, ThreadsStore } from '@pi-kit/threads/api';
import { ShellStore } from './shell.store';

describe('ShellStore', () => {
  const chat = {
    running: signal(false),
    connecting: signal(false),
    messages: signal<{ id: string; role: string; content: string }[]>([]),
    waitingForAnswer: signal(false),
    compacting: signal(false),
    stats: signal<{ sessionId: string } | undefined>(undefined),
    statuses: signal<Record<string, string>>({}),
    totalCost: signal(0),
    totalTokens: signal(0),
    totalTurns: signal(0),
    cycleModel: vi.fn(async () => undefined),
    cycleEffort: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    reconnect: vi.fn(),
    interrupt: { interrupts: signal<{ id: string }[]>([]), resolve: vi.fn(async () => undefined) },
  };
  const threadsApi = { answerDialog: vi.fn(async () => undefined) };
  const attendant = { accept: vi.fn(async () => undefined), dismiss: vi.fn(async () => undefined) };
  const toasts = { show: vi.fn() };
  const registry = { newThread: vi.fn(async () => undefined) };
  const graph = { branch: signal<unknown>(undefined), cancelBranch: vi.fn() };
  const review = {
    threadId: signal<string | undefined>('t1'),
    mode: signal<'chat' | 'review'>('chat'),
    setSource: vi.fn(),
    open: vi.fn(),
  };
  const health = { state: signal<'checking' | 'ok' | 'error'>('ok'), epoch: signal(0) };
  let threads: ReturnType<typeof fakeThreads> & { init: ReturnType<typeof vi.fn> };

  const press = (key: string, init: KeyboardEventInit = {}): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    document.body.dispatchEvent(event);
    return event;
  };
  const make = () => {
    const shell = TestBed.inject(ShellStore);
    shell.start();
    return shell;
  };

  beforeEach(() => {
    localStorage.clear();
    chat.running.set(false);
    chat.connecting.set(false);
    chat.messages.set([]);
    chat.waitingForAnswer.set(false);
    chat.compacting.set(false);
    chat.stats.set(undefined);
    graph.branch.set(undefined);
    health.state.set('ok');
    review.threadId.set('t1');
    review.mode.set('chat');
    chat.interrupt.interrupts.set([]);
    for (const fn of [threadsApi.answerDialog, attendant.accept, toasts.show, chat.interrupt.resolve]) fn.mockReset();
    threadsApi.answerDialog.mockResolvedValue(undefined);
    attendant.accept.mockResolvedValue(undefined);
    chat.interrupt.resolve.mockResolvedValue(undefined);
    for (const fn of [
      review.setSource,
      review.open,
      chat.cycleModel,
      chat.cycleEffort,
      chat.stop,
      chat.reconnect,
      registry.newThread,
      graph.cancelBranch,
    ])
      fn.mockClear();
    threads = Object.assign(fakeThreads({ selected: thread('t1') }), { init: vi.fn(async () => undefined) });
    vi.stubGlobal('innerWidth', 1600);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: ChatStore, useValue: chat },
        { provide: CommandRegistry, useValue: registry },
        { provide: GraphStore, useValue: graph },
        { provide: ChangesStore, useValue: review },
        { provide: HealthStore, useValue: health },
        { provide: ThreadsStore, useValue: threads },
        { provide: AttendantStore, useValue: attendant },
        { provide: ToastStore, useValue: toasts },
        ...provideMockApi(
          [
            [appSettingsSettings, { all: async () => ({}), set: async () => undefined }.all, () => []],
            [
              appSettingsSetSetting,
              { all: async () => ({}), set: async () => undefined }.set,
              (o) => [o.path?.['key'], o.body?.['value']],
            ],
          ],
          [],
          [
            [
              /^\/api\/copilotkit\/agent\/pi\/run$/,
              threadsApi.answerDialog,
              (_path, body) => {
                const resume = (body['resume'] as { interruptId: string; payload: unknown }[])[0];
                return [body['threadId'], resume.interruptId, resume.payload];
              },
            ],
          ],
        ),
      ],
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps peer approvals separate from a selected thread with matching ids', async () => {
    const remote = vi.spyOn(TestBed.inject(EntryApiClient), 'fetchForOwner').mockResolvedValue(new Response());
    chat.interrupt.interrupts.set([{ id: 'd1' }]);
    const shell = make();
    await shell.answerWaiting(
      thread('t1', { instanceId: 'other', harness: { kind: 'acp', agentId: 'codex' } }),
      'd1',
      { value: 'Once' },
      undefined,
      'other',
    );
    expect(remote).toHaveBeenCalledExactlyOnceWith(
      'other',
      '/api/copilotkit/agent/pi/run',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      }),
    );
    expect(JSON.parse(String(remote.mock.calls[0][2].body))).toEqual({
      threadId: 't1',
      state: {},
      tools: [],
      context: [],
      messages: [],
      forwardedProps: {},
      runId: expect.any(String),
      resume: [{ interruptId: 'd1', status: 'resolved', payload: { value: 'Once' } }],
    });
    await shell.answerWaiting(thread('t1', { instanceId: 'third' }), 'd1', { value: 'Once' }, undefined, 'other');
    expect(remote).toHaveBeenCalledOnce();
    expect(toasts.show).toHaveBeenCalledOnce();
    expect(threadsApi.answerDialog).not.toHaveBeenCalled();
    expect(chat.interrupt.resolve).not.toHaveBeenCalled();
    expect(chat.reconnect).not.toHaveBeenCalled();
  });

  describe('emptyChat', () => {
    it('shows the empty chat for new threads until the first optimistic message', () => {
      const shell = make();
      threads.open(undefined);
      expect(shell.emptyChat()).toBe(true);
      threads.open(thread('empty', { messageCount: 0 }));
      expect(shell.emptyChat()).toBe(true);
      threads.open(thread('cli', { messageCount: 0, origin: 'cli' }));
      expect(shell.emptyChat()).toBe(true);
      threads.open(
        thread('worktree', {
          messageCount: 0,
          worktree: { path: '/a/worktree', branch: 'feature', base: 'main', exists: true },
        }),
      );
      expect(shell.emptyChat()).toBe(true);
      threads.open(thread('empty', { messageCount: 0 }));
      expect(shell.emptyChat()).toBe(true);
      chat.messages.set([{ id: 'first', role: 'user', content: 'Hello' }]);
      expect(shell.emptyChat()).toBe(false);
    });

    it('rejects a missing, mismatched or unknown-count summary while selection catches up', () => {
      const selectedId = vi.spyOn(threads, 'selectedId').mockReturnValue('selected');
      const shell = make();
      threads.open(undefined);
      expect(shell.emptyChat()).toBe(false);
      threads.open(thread('other', { messageCount: 0 }));
      expect(shell.emptyChat()).toBe(false);
      threads.open(thread('selected'));
      expect(shell.emptyChat()).toBe(false);
      selectedId.mockRestore();
    });

    it('rejects history replay, a live run and a summary reporting a background run', () => {
      threads.open(thread('empty', { messageCount: 0 }));
      const shell = make();
      chat.connecting.set(true);
      expect(shell.emptyChat()).toBe(false);
      chat.connecting.set(false);
      expect(shell.emptyChat()).toBe(true);
      chat.running.set(true);
      expect(shell.emptyChat()).toBe(false);
      chat.running.set(false);
      threads.open(thread('empty', { messageCount: 0, state: idleState({ activity: 'running' }) }));
      expect(shell.emptyChat()).toBe(false);
    });

    it('rejects a nonempty summary even with an empty transcript, without reading live messages', () => {
      threads.open(thread('existing', { messageCount: 0 }));
      const liveMessages = chat.messages;
      const messages = vi.spyOn(chat, 'messages');
      try {
        const shell = make();
        expect(shell.emptyChat()).toBe(true);
        threads.open(thread('existing', { messageCount: 1 }));
        messages.mockClear();
        expect(shell.emptyChat()).toBe(false);
        expect(messages).not.toHaveBeenCalled();
        liveMessages.set([{ id: 'streaming', role: 'assistant', content: 'Hello' }]);
        expect(shell.emptyChat()).toBe(false);
        expect(messages).not.toHaveBeenCalled();
      } finally {
        messages.mockRestore();
      }
    });

    it('rejects learning workspaces and review mode, even review without a selection', () => {
      const shell = make();
      threads.open(thread('learning', { messageCount: 0, learning: { sourceThreadId: 'source' } }));
      expect(shell.emptyChat()).toBe(false);
      threads.open(thread('empty', { messageCount: 0 }));
      expect(shell.emptyChat()).toBe(true);
      review.mode.set('review');
      expect(shell.emptyChat()).toBe(false);
      threads.open(undefined);
      expect(shell.emptyChat()).toBe(false);
      review.mode.set('chat');
      expect(shell.emptyChat()).toBe(true);
    });
  });

  it('⌘[ and ⌘] step through the threads of the project, ⌘1 to ⌘9 jump to a project (and not ⌘0)', () => {
    make();
    expect(press('[', { ctrlKey: true, code: 'BracketLeft' }).defaultPrevented).toBe(true);
    expect(threads.stepThread).toHaveBeenLastCalledWith(-1);
    press(']', { ctrlKey: true, code: 'BracketRight' });
    expect(threads.stepThread).toHaveBeenLastCalledWith(1);
    expect(press('1', { metaKey: true, code: 'Digit1' }).defaultPrevented).toBe(true);
    expect(threads.jumpToProject).toHaveBeenLastCalledWith(0);
    press('9', { ctrlKey: true, code: 'Digit9' });
    expect(threads.jumpToProject).toHaveBeenLastCalledWith(8);
    threads.jumpToProject.mockClear();
    expect(press('0', { ctrlKey: true, code: 'Digit0' }).defaultPrevented).toBe(false);
    expect(press('1', { code: 'Digit1' }).defaultPrevented).toBe(false);
    expect(threads.jumpToProject).not.toHaveBeenCalled();
  });

  it('start loads the threads and binds the keyboard once', () => {
    const shell = make();
    shell.start();
    expect(threads.init).toHaveBeenCalledTimes(1);
    press('k', { ctrlKey: true });
    expect(TestBed.inject(UiStore).palette()).toBe(true);
  });

  it('the shortcuts follow ViewPrefs: new thread, palette, model and effort cycling, the Files filter', async () => {
    make();
    const ui = TestBed.inject(UiStore);
    expect(press('n', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(registry.newThread).toHaveBeenCalled();
    press('M', { ctrlKey: true, shiftKey: true });
    expect(chat.cycleModel).toHaveBeenCalled();
    press('E', { ctrlKey: true, shiftKey: true });
    expect(chat.cycleEffort).toHaveBeenCalled();
    press('F', { ctrlKey: true, shiftKey: true });
    expect(ui.panel()).toBe('files');
    expect(ui.filesFilter()).toBe(1);
  });

  it('the Files filter shortcut does nothing on a phone', () => {
    make();
    vi.stubGlobal('innerWidth', 600);
    press('F', { ctrlKey: true, shiftKey: true });
    expect(TestBed.inject(UiStore).panel()).toBeNull();
  });

  it('⌘B collapses the sidebar on a wide window and opens or closes the drawer on a narrow one', () => {
    make();
    const prefs = TestBed.inject(ViewPrefs);
    expect(press('b', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(prefs.sidebarCollapsed()).toBe(true);
    press('b', { ctrlKey: true });
    expect(prefs.sidebarCollapsed()).toBe(false);

    const drawer = document.createElement('input');
    drawer.type = 'checkbox';
    drawer.id = 't-threads';
    document.body.append(drawer);
    vi.stubGlobal('innerWidth', 900);
    press('b', { ctrlKey: true });
    expect(drawer.checked).toBe(true);
    expect(prefs.sidebarCollapsed()).toBe(false);
    press('b', { ctrlKey: true });
    expect(drawer.checked).toBe(false);

    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
    vi.stubGlobal('innerWidth', 951);
    press('b', { ctrlKey: true });
    expect(prefs.sidebarCollapsed()).toBe(true);
    expect(drawer.checked).toBe(false);
    vi.stubGlobal('innerWidth', 385);
    press('b', { ctrlKey: true });
    expect(drawer.checked).toBe(true);
    expect(prefs.sidebarCollapsed()).toBe(true);
    drawer.remove();
  });

  it('keys typed in the terminal are not shortcuts', () => {
    make();
    const term = document.createElement('div');
    term.className = 'xterm';
    const inner = document.createElement('textarea');
    term.append(inner);
    document.body.append(term);
    inner.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    term.remove();
    expect(TestBed.inject(UiStore).palette()).toBe(false);
  });

  it('leaves Escape and shortcuts to the open native dialog when focus wraps to the document', () => {
    make();
    chat.waitingForAnswer.set(true);
    const dialog = document.createElement('dialog');
    dialog.open = true;
    document.body.append(dialog);
    try {
      expect(press('Escape').defaultPrevented).toBe(false);
      expect(press('n', { ctrlKey: true }).defaultPrevented).toBe(false);
      expect(chat.stop).not.toHaveBeenCalled();
      expect(registry.newThread).not.toHaveBeenCalled();
    } finally {
      dialog.remove();
    }
  });

  it('Esc closes the topmost thing first: dialog, settings, palette, branch, an overlay panel, and only then stops the run', () => {
    make();
    const ui = TestBed.inject(UiStore);
    const dialogs = TestBed.inject(DialogStore);
    dialogs.show({ kind: 'hotkeys' });
    ui.openSettings();
    ui.togglePalette();
    graph.branch.set({ entryId: 'e' });
    ui.setPanel('tree');
    vi.stubGlobal('innerWidth', 1200);
    chat.running.set(true);

    press('Escape');
    expect(dialogs.current()).toBeUndefined();
    press('Escape');
    expect(ui.settings()).toBeNull();
    press('Escape');
    expect(ui.palette()).toBe(false);
    press('Escape');
    expect(graph.cancelBranch).toHaveBeenCalledTimes(1);
    graph.branch.set(undefined);
    // A run is going: the panel stays, Esc stops the run.
    expect(press('Escape').defaultPrevented).toBe(true);
    expect(chat.stop).toHaveBeenCalledTimes(1);
    expect(ui.panel()).toBe('tree');
    chat.running.set(false);
    press('Escape');
    expect(ui.panel()).toBeNull();
    expect(chat.stop).toHaveBeenCalledTimes(1);
    press('Escape');
    expect(chat.stop).toHaveBeenCalledTimes(1);
  });

  it('enables session history on ACP and disables it without a selection', () => {
    const shell = make();
    threads.open(thread('t1', { harness: { kind: 'acp', agentId: 'freehand' } }));
    expect(shell.treeDisabled()).toBe(false);
    threads.open(undefined);
    expect(shell.treeDisabled()).toBe(true);
  });

  it('the header and status texts', () => {
    const shell = make();
    expect(shell.backendLabel()).toBe('Backend connected');
    health.state.set('error');
    expect(shell.backendLabel()).toBe('Backend unreachable');
    expect(shell.title()).toBe('t1');
    expect(shell.runState()).toBe('Idle');
    chat.running.set(true);
    expect(shell.runState()).toBe('Running');
    chat.waitingForAnswer.set(true);
    expect(shell.runState()).toBe('Waiting for your answer');
    chat.stats.set({ sessionId: 'abcdefgh12345678' });
    expect(shell.sessionLabel()).toBe('Session abcd…5678');
    expect(shell.treeDisabled()).toBe(false);
  });

  it('opening a thread selects it and refreshes the list', () => {
    const shell = make();
    shell.openThread('t9');
    expect(threads.select).toHaveBeenCalledWith('t9');
    expect(threads.refresh).toHaveBeenCalled();
  });

  it('opening an outcome selects the thread, waits for review mode to follow it, then shows the Outcome source', async () => {
    vi.useFakeTimers();
    try {
      const shell = make();
      const done = shell.openOutcome('t2');
      expect(threads.select).toHaveBeenCalledWith('t2');
      // The threads store and review mode follow the selection a moment later.
      threads.open(thread('t2'));
      review.threadId.set('t2');
      await vi.advanceTimersByTimeAsync(500);
      await done;
      expect(review.setSource).toHaveBeenCalledWith('outcome');
      expect(review.open).toHaveBeenCalledTimes(1);
      expect(review.setSource.mock.invocationCallOrder[0]).toBeLessThan(review.open.mock.invocationCallOrder[0]);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('answering a waiting thread from the sidebar', () => {
    const suggestion = { id: 7, kind: 'answer' as const, target: 'd1', text: 'Allow' };

    it('reports failed background answers and accepts the suggestion only after a successful retry', async () => {
      const shell = make();
      threadsApi.answerDialog.mockRejectedValueOnce(new Error('The question can no longer be answered.'));
      await shell.answerWaiting(thread('t9'), 'd1', { confirmed: false }, suggestion);
      expect(toasts.show).toHaveBeenCalledWith('error', 'Could not answer: The question can no longer be answered.');
      expect(attendant.accept).not.toHaveBeenCalled();
      await shell.answerWaiting(thread('t9'), 'd1', { confirmed: true }, suggestion);
      expect(threadsApi.answerDialog).toHaveBeenCalledWith('t9', 'd1', { confirmed: true });
      expect(chat.interrupt.resolve).not.toHaveBeenCalled();
      expect(threads.select).not.toHaveBeenCalled();
      expect(attendant.accept).toHaveBeenCalledWith(suggestion);
    });

    const selectedAcp = () => thread('t1', { harness: { kind: 'acp', agentId: 'antigravity' } });

    it('rejoins an answer sent before the selected ACP transcript has replayed its interrupt', async () => {
      const shell = make();
      await shell.answerWaiting(selectedAcp(), 'd1', { value: 'Once' });
      expect(threadsApi.answerDialog).toHaveBeenCalledWith('t1', 'd1', { value: 'Once' });
      expect(chat.interrupt.resolve).not.toHaveBeenCalled();
      expect(chat.reconnect).toHaveBeenCalledOnce();
    });

    it('the open thread resolves its own approval block, so the block goes away as when its button is pressed', async () => {
      chat.interrupt.interrupts.set([{ id: 'd1' }]);
      const shell = make();
      await shell.answerWaiting(thread('t1'), 'd1', { value: 'canary' });
      expect(chat.interrupt.resolve).toHaveBeenCalledWith({ value: 'canary' }, 'd1');
      expect(threadsApi.answerDialog).not.toHaveBeenCalled();
      expect(attendant.accept).not.toHaveBeenCalled();
    });

    it('shows a rejected resume response without reconnecting or accepting the suggestion', async () => {
      vi.spyOn(TestBed.inject(BackendService), 'fetch').mockResolvedValueOnce(
        Response.json({ message: 'Thread t1 not found.' }, { status: 404 }),
      );
      const shell = make();
      await shell.answerWaiting(selectedAcp(), 'd1', { confirmed: true }, suggestion);
      expect(toasts.show).toHaveBeenCalledWith('error', 'Could not answer: Thread t1 not found.');
      expect(chat.reconnect).not.toHaveBeenCalled();
      expect(attendant.accept).not.toHaveBeenCalled();
    });
  });

  it('the thread search shortcut focuses the sidebar search (⌘K stays the palette)', () => {
    make();
    const ui = TestBed.inject(UiStore);
    expect(ui.threadSearch()).toBe(0);
    expect(press('K', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
    expect(ui.threadSearch()).toBe(1);
    expect(ui.palette()).toBe(false);
    press('k', { ctrlKey: true });
    expect(ui.palette()).toBe(true);
  });

  it('shows the outcome of the thread that is already open without selecting it again', async () => {
    vi.useFakeTimers();
    try {
      const shell = make();
      const done = shell.openOutcome('t1');
      await vi.advanceTimersByTimeAsync(300);
      await done;
      expect(threads.select).not.toHaveBeenCalled();
      expect(review.setSource).toHaveBeenCalledWith('outcome');
    } finally {
      vi.useRealTimers();
    }
  });
});
