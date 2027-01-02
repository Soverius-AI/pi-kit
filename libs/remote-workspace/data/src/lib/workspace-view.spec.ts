import { TestBed } from '@angular/core/testing';
import { RemoteAccessStore } from '@pi-kit/remote-access/api';
import { CloudPlatform, WebCloudPlatform } from '@pi-kit/remote-platform';
import { WorkspaceView } from './workspace-view';

describe('WorkspaceView', () => {
  const key = 'pi-kit.cloud.focus';
  const view = () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useClass: WebCloudPlatform }] });
    return TestBed.inject(WorkspaceView);
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(() => vi.restoreAllMocks());

  it('fills the tab only when asked, and only for a session on a computer at desktop width', () => {
    const workspace = view();
    expect(workspace.focused()).toBe(false);
    workspace.toggleFocus();
    expect(workspace.focused()).toBe(false);
    expect(localStorage.getItem(key)).toBeNull();

    workspace.offerFocus('host-1', false);
    expect(workspace.canFocus()).toBe(true);
    expect(workspace.focused()).toBe(false);
    workspace.toggleFocus();
    expect(workspace.focused()).toBe(true);

    workspace.offerFocus('host-1', true);
    expect(workspace.canFocus()).toBe(false);
    expect(workspace.focused()).toBe(false);
    workspace.offerFocus('', false);
    expect(workspace.focused()).toBe(false);
    workspace.offerFocus('host-2', false);
    expect(workspace.focused()).toBe(true);
    workspace.toggleFocus();
    expect(workspace.focused()).toBe(false);
  });

  it('remembers the choice in this browser and applies it when a session is shown again', () => {
    const first = view();
    first.offerFocus('host-1', false);
    first.toggleFocus();
    expect(localStorage.getItem(key)).toBe('on');

    const reloaded = view();
    expect(reloaded.focused()).toBe(false);
    reloaded.offerFocus('host-1', false);
    expect(reloaded.focused()).toBe(true);
    reloaded.toggleFocus();
    expect(localStorage.getItem(key)).toBeNull();
    expect(view().focused()).toBe(false);
  });

  it('restores only a valid Fleet connection filter within the tab', () => {
    const first = view();
    first.setFleetStatus('offline');
    first.fleetQuery.set('private search');
    const restored = view();
    expect(restored.fleetStatus()).toBe('offline');
    expect(restored.fleetQuery()).toBe('');
    restored.clear();
    expect(view().fleetStatus()).toBe('all');
    sessionStorage.setItem('pi-kit.cloud.fleet.status', 'invalid');
    expect(view().fleetStatus()).toBe('all');
  });

  it('works for this visit when the browser storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('Storage is disabled.');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Storage is disabled.');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('Storage is disabled.');
    });
    const workspace = view();
    workspace.setFleetStatus('online');
    expect(workspace.fleetStatus()).toBe('online');
    workspace.offerFocus('host-1', false);
    expect(workspace.focused()).toBe(false);
    workspace.toggleFocus();
    expect(workspace.focused()).toBe(true);
    workspace.toggleFocus();
    expect(workspace.focused()).toBe(false);
  });

  it('keeps the choice when the connection ends, while the filters of the old connection go', () => {
    const workspace = view();
    const access = TestBed.inject(RemoteAccessStore);
    access.activate({
      mode: 'paired',
      origin: 'https://cloud.test',
      session: { token: 'p'.repeat(43), expiresAt: Date.now() + 60_000 },
    });
    TestBed.tick();
    workspace.offerFocus('host-1', false);
    workspace.toggleFocus();
    workspace.enter('host-1', 'thread-1');
    workspace.fleetQuery.set('studio');
    access.terminate();
    TestBed.tick();
    expect(workspace.computer()).toBe('');
    expect(workspace.fleetQuery()).toBe('');
    expect(workspace.focused()).toBe(true);
    expect(localStorage.getItem(key)).toBe('on');
  });

  it('forgets the session search when another computer is entered and keeps it for the same one', () => {
    const workspace = view();
    workspace.enter('host-1', 'thread-1');
    workspace.sessionQuery.set('deploy');
    workspace.showArchived.set(true);
    workspace.enter('host-1', 'thread-2');
    expect(workspace.session()).toBe('thread-2');
    expect(workspace.sessionQuery()).toBe('deploy');
    workspace.enter('host-2', '');
    expect(workspace.sessionQuery()).toBe('');
    expect(workspace.showArchived()).toBe(false);
  });
});
