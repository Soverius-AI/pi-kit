import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ApiClient, provideMockApi, threadsList, threadsPatch } from '@pi-kit/api';
import { ClockStore, EnvironmentsStore, HealthStore, ToastStore, writeStorage } from '@pi-kit/data-access';
import { idleState, thread } from '@pi-kit/testing';
import { ThreadShell } from './ports';
import { ThreadInboxStore } from './thread-inbox.store';
import { ThreadsStore } from './threads.store';

const self = { instanceId: 'alpha', name: 'Alpha' };
const peer = { peerId: 'beta', name: 'Beta', state: 'active' };
const waiting = (instanceId: string, id = 'd1', options = ['Once', 'Deny']) =>
  thread('same', { instanceId, state: idleState({ activity: 'waiting', dialog: { id, method: 'select', options } }) });

describe('ThreadInboxStore', () => {
  const local = signal([waiting('alpha')]);
  const manager = signal({ self, peers: [peer] });
  const now = signal(0);
  const state = signal('ok');
  const patch = vi.fn(async () => waiting('beta'));
  const list = vi.fn(async () => [waiting('beta')]);
  const answerWaiting = vi.fn(async () => undefined);
  const show = vi.fn();
  const forOwner = vi.fn(() => TestBed.inject(ApiClient).client);
  async function load() {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        ...provideMockApi([
          [threadsList, list, () => []],
          [threadsPatch, patch, (o) => [o.path?.['id'], o.body]],
        ]),
        {
          provide: EnvironmentsStore,
          useValue: {
            manager,
            ownerId: () => self.instanceId,
            ownerName: () => self.name,
            ownerMissing: () => false,
            context: { remote: false },
            groups: signal([]),
            api: { forOwner },
          },
        },
        {
          provide: ThreadsStore,
          useValue: {
            showArchived: () => false,
            visibleProjects: () => [{ workspace: { name: 'Project' }, threads: local() }],
          },
        },
        { provide: ClockStore, useValue: { now } },
        { provide: HealthStore, useValue: { state } },
        { provide: ThreadShell, useValue: { answerWaiting } },
        { provide: ToastStore, useValue: { show } },
      ],
    });
    const inbox = TestBed.inject(ThreadInboxStore);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    return inbox;
  }
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    now.set(Date.now());
    local.set([waiting('alpha')]);
    manager.set({ self, peers: [peer] });
    state.set('ok');
    list.mockReset().mockResolvedValue([waiting('beta')]);
    forOwner.mockClear();
    answerWaiting.mockClear();
    show.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it('edits the paired owner only, refreshes that snapshot and rejects stale rows after unpairing', async () => {
    const inbox = await load();
    const [owner, remote] = inbox.unifiedRows();
    forOwner.mockClear();
    list.mockResolvedValue([{ ...waiting('beta'), pinned: true }]);
    await inbox.editPeer(remote, { pinned: true });
    expect(forOwner.mock.calls).toEqual([['beta'], ['beta']]);
    expect(inbox.unifiedRows().map((row) => row.thread.pinned)).toEqual([false, true]);
    await expect(inbox.editPeer(owner, 'delete')).rejects.toThrow();
    manager.set({ self, peers: [] });
    await expect(inbox.editPeer(remote, { title: 'stale' })).rejects.toThrow();
    expect(patch).toHaveBeenCalledExactlyOnceWith('same', { pinned: true });
  });

  it('answers only the requested owner once even with identical thread and dialog ids', async () => {
    const inbox = await load();
    expect(inbox.attention().map((row) => row.host)).toEqual(['Alpha', 'Beta']);
    const remote = inbox.attention()[1];
    await Promise.all([inbox.answer(remote, remote.chips[0]), inbox.answer(remote, remote.chips[0])]);
    expect(forOwner).toHaveBeenCalledWith('beta');
    expect(answerWaiting).toHaveBeenCalledExactlyOnceWith(waiting('beta'), 'd1', { value: 'Once' }, undefined, 'beta');
  });

  it.each([waiting('beta', 'd2'), waiting('beta', 'd1', ['Other']), waiting('alpha')])(
    'rejects a changed dialog, changed option or different owner on re-read',
    async (changed) => {
      const inbox = await load();
      const remote = inbox.attention()[1];
      list.mockResolvedValue([changed]);
      await inbox.answer(remote, remote.chips[0]);
      expect(show).toHaveBeenCalledOnce();
      expect(answerWaiting).not.toHaveBeenCalled();
    },
  );

  it('removes unavailable owners, never queues answers and drops rows on unpair', async () => {
    const inbox = await load();
    const remote = inbox.attention()[1];
    list.mockRejectedValueOnce(new Error('unavailable'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(inbox.offline().map((host) => host.name)).toEqual(['Beta']);
    expect(inbox.rows().map((row) => row.host)).toEqual(['Alpha']);
    await inbox.answer(remote, remote.chips[0]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(inbox.rows()).toHaveLength(2);
    manager.set({ self, peers: [] });
    await inbox.answer(remote, remote.chips[0]);
    expect(answerWaiting).not.toHaveBeenCalled();
    state.set('error');
    expect(inbox.rows()).toEqual([]);
  });

  it('drops an approval if the pairing disappears during its preflight', async () => {
    const inbox = await load();
    const remote = inbox.attention()[1];
    list.mockImplementationOnce(async () => {
      manager.set({ self, peers: [] });
      return [waiting('beta')];
    });
    await inbox.answer(remote, remote.chips[0]);
    expect(answerWaiting).not.toHaveBeenCalled();
    expect(inbox.rows().map((item) => item.host)).toEqual(['Alpha']);
  });

  it('answers ACP dialogs from both the paired device and another host while excluding archived threads', async () => {
    const harness = { kind: 'acp', agentId: 'claude-code' } as const;
    const here = { ...waiting('alpha'), harness };
    const there = { ...waiting('beta'), harness };
    local.set([here]);
    list.mockResolvedValue([there, thread('archive', { instanceId: 'beta', archived: true })]);
    const inbox = await load();
    expect(inbox.rows()).toHaveLength(2);
    const [current, remote] = inbox.attention();
    expect(remote.agent).toBe('Claude Code');
    await inbox.answer(remote, remote.chips[0]);
    await inbox.answer(current, current.chips[1]);
    expect(answerWaiting).toHaveBeenNthCalledWith(1, there, 'd1', { value: 'Once' }, undefined, 'beta');
    expect(answerWaiting).toHaveBeenNthCalledWith(2, here, 'd1', { value: 'Deny' }, undefined, undefined);
  });

  it('offers every permission and rechecks the fourth choice on its original host', async () => {
    const options = ['Allow once', 'Always allow', 'Always deny', 'Once (reject once)'];
    const there = { ...waiting('beta', 'd4', options), harness: { kind: 'acp' as const, agentId: 'claude-code' } };
    list.mockResolvedValue([there]);
    const inbox = await load();
    const item = inbox.attention().find((row) => row.foreign)!;
    expect(item.chips.map((chip) => chip.label)).toEqual(['Allow once', 'Always allow', 'Always deny', 'Deny once']);
    await inbox.answer(item, item.chips[3]);
    expect(answerWaiting).toHaveBeenCalledWith(there, 'd4', { value: 'Once (reject once)' }, undefined, 'beta');
    list.mockResolvedValue([waiting('beta', 'd4', options.slice(0, 3))]);
    await inbox.answer(item, item.chips[3]);
    expect(answerWaiting).toHaveBeenCalledTimes(1);
  });

  it('persists device triage by owner, expires snooze and reopens without touching archive or run state', async () => {
    let inbox = await load();
    inbox.triage(inbox.rows()[0], 60_000);
    expect(inbox.attention().map((row) => row.host)).toEqual(['Beta']);
    inbox.triage(inbox.rows()[1], 'settle');
    inbox = await load();
    expect(inbox.attention()).toEqual([]);
    inbox.setView('snoozed');
    expect(inbox.visible().map((row) => row.host)).toEqual(['Alpha']);
    now.set(Date.now() + 60_001);
    TestBed.tick();
    expect(inbox.attention().map((row) => row.host)).toEqual(['Alpha']);
    inbox.setView('settled');
    inbox.triage(inbox.visible()[0], 'reopen');
    expect(inbox.attention()).toHaveLength(2);
    expect(local()).toEqual([waiting('alpha')]);
    expect(answerWaiting).not.toHaveBeenCalled();
  });

  it('keeps earlier decisions when more than a thousand threads have been triaged', async () => {
    let inbox = await load();
    inbox.triage(inbox.rows()[0], 'settle');
    const first = inbox.rows().find((row) => row.mark)?.mark;
    const others = Array.from({ length: 1000 }, (_, i) => ({ ...first, key: JSON.stringify(['beta', String(i)]) }));
    writeStorage('pi-kit.inbox.v1', JSON.stringify([first, ...others]), 'controller');
    inbox = await load();
    inbox.triage(inbox.attention()[0], 'settle');
    expect((await load()).attention()).toEqual([]);
  });

  it('wakes early on another question, an error, and a new result but ignores metadata edits', async () => {
    const inbox = await load();
    const alpha = () => inbox.rows().find((row) => row.host === 'Alpha')!;
    inbox.triage(alpha(), 60_000);
    local.set([waiting('alpha', 'd2')]);
    expect(alpha().mark).toBeUndefined();
    inbox.triage(alpha(), 'settle');
    local.set([thread('same', { instanceId: 'alpha', state: idleState({ lastRun: 'error', lastRunId: 'new' }) })]);
    expect(alpha()).toMatchObject({ kind: 'error', mark: undefined });
    inbox.triage(alpha(), 'settle');
    local.update(([row]) => [{ ...row, title: 'Renamed', updatedAt: 10 }]);
    expect(alpha().mark?.until).toBeNull();
    local.set([
      thread('same', {
        instanceId: 'alpha',
        state: idleState({ lastRun: 'finished', lastRunId: 'newer', unread: true }),
      }),
    ]);
    expect(alpha()).toMatchObject({ kind: 'unread', mark: undefined });
  });
});
