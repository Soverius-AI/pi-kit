import { CloudShortcut } from './cloud-shortcut';

describe('CloudShortcut', () => {
  const key = (init: KeyboardEventInit): KeyboardEvent => new KeyboardEvent('keydown', init);

  it('matches its key with Ctrl or ⌘ alone', () => {
    expect(CloudShortcut.sidebar.matches(key({ key: 'b', ctrlKey: true }))).toBe(true);
    expect(CloudShortcut.sidebar.matches(key({ key: 'B', metaKey: true }))).toBe(true);
    expect(CloudShortcut.focus.matches(key({ key: '.', ctrlKey: true }))).toBe(true);
    expect(CloudShortcut.sidebar.matches(key({ key: 'b' }))).toBe(false);
    expect(CloudShortcut.sidebar.matches(key({ key: 'b', ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(CloudShortcut.sidebar.matches(key({ key: 'b', ctrlKey: true, altKey: true }))).toBe(false);
    expect(CloudShortcut.focus.matches(key({ key: 'b', ctrlKey: true }))).toBe(false);
    expect(CloudShortcut.focus.matches(key({ key: 'Escape' }))).toBe(false);
  });

  it('names the keys the way the platform writes them', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    expect(CloudShortcut.sidebar.label()).toBe('⌘B');
    expect(CloudShortcut.focus.label()).toBe('⌘.');
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    expect(CloudShortcut.sidebar.label()).toBe('Ctrl+B');
    expect(CloudShortcut.focus.label()).toBe('Ctrl+.');
    vi.restoreAllMocks();
  });
});
