import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { EnvironmentsStore, ToastStore } from '@pi-kit/data-access';
import { thread } from '@pi-kit/testing';
import { MachineDirectory } from './machine-directory';
import { ThreadsStore } from './threads.store';

function setup() {
  const selectedId = signal('local');
  const link = { origin: 'https://cloud.example.test', id: 'entry' };
  const host = {
    host: 'builder',
    team: 'team',
    name: 'Builder',
    teamName: 'Engineering',
    connected: true,
    threadAccess: 'edit' as const,
    projects: ['Empty'],
    threads: [{ id: 'first', title: 'First', activity: 'idle' as const }],
  };
  const open = vi.fn();
  const create = vi.fn(async () => 'new');
  const write = vi.fn(async () => thread('copy'));
  const preview = vi.fn(async () => [thread('first', { pinned: true })]);
  vi.stubGlobal('piKit', {
    cloudDirectory: async () => ({ ...link, directory: [{ ...host, threads: [...host.threads] }] }),
    cloudThreads: preview,
    cloudThreadAction: write,
    cloudCreateThread: create,
    openCloudTarget: open,
  });
  TestBed.configureTestingModule({
    providers: [
      { provide: EnvironmentsStore, useValue: { hasPeers: () => false } },
      { provide: ToastStore, useValue: { show: vi.fn() } },
      { provide: ThreadsStore, useValue: { selectedId, showArchived: () => false } },
    ],
  });
  return { directory: TestBed.inject(MachineDirectory), link, host, open, write, create, preview, selectedId };
}

describe('Unified machine directory', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.removeItem('pi-kit.unified-view');
  });

  it('creates once and waits for the selected computer to advertise the new thread', async () => {
    const { directory, host, link, create, open } = setup();
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all([directory.create(host, 'Empty'), directory.create(host, 'Empty')]);
    expect(create).toHaveBeenCalledExactlyOnceWith(
      link,
      expect.objectContaining({ host: host.host, team: host.team, project: 'Empty' }),
    );
    expect(open).not.toHaveBeenCalled();
    host.threads.push({ id: 'new', title: 'New thread', activity: 'idle' });
    await vi.advanceTimersByTimeAsync(500);
    expect(open).toHaveBeenCalledExactlyOnceWith(
      { host: host.host, team: host.team, thread: 'new' },
      expect.any(String),
    );
  });

  it.each(['fork', 'clone'] as const)('opens a slow %s once, unless the user has moved on', async (action) => {
    const { directory, link, host, open, write, selectedId } = setup();
    await vi.advanceTimersByTimeAsync(0);
    await directory.edit(link, host, 'first', action);
    await vi.advanceTimersByTimeAsync(5000);
    expect(open).not.toHaveBeenCalled();
    if (action === 'clone') selectedId.set('another');
    host.threads.push({ id: 'copy', title: 'Copy', activity: 'idle' });
    await vi.advanceTimersByTimeAsync(15000);
    expect(write).toHaveBeenCalledTimes(1);
    if (action === 'clone') expect(open).not.toHaveBeenCalled();
    else {
      expect(open).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledWith({ team: 'team', host: 'builder', thread: 'copy' }, expect.any(String));
    }
  });

  it('keeps the previous preview on a failed read and drops it when the host withdraws the thread', async () => {
    const { directory, preview, host } = setup();
    directory.toggle();
    await vi.advanceTimersByTimeAsync(10);
    expect(directory.preview(host.host, 'first')?.pinned).toBe(true);
    preview.mockRejectedValueOnce(new Error('offline'));
    await directory.refresh();
    await vi.advanceTimersByTimeAsync(10);
    expect(directory.preview(host.host, 'first')?.pinned).toBe(true);
    preview.mockResolvedValueOnce([]);
    await directory.refresh();
    await vi.advanceTimersByTimeAsync(10);
    expect(directory.preview(host.host, 'first')).toBeUndefined();
  });
});
