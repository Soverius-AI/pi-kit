import { TestBed } from '@angular/core/testing';
import { ShellLayout } from './shell-layout';

describe('ShellLayout', () => {
  const key = 'pi-kit.cloud.sidebar-collapsed';
  const layout = () => {
    TestBed.resetTestingModule();
    return TestBed.inject(ShellLayout);
  };

  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('starts expanded and collapses and expands again', () => {
    const shell = layout();
    expect(shell.collapsed()).toBe(false);
    shell.toggle();
    expect(shell.collapsed()).toBe(true);
    shell.toggle();
    expect(shell.collapsed()).toBe(false);
  });

  it('remembers the collapsed navigation in this browser', () => {
    layout().toggle();
    expect(localStorage.getItem(key)).toBe('on');
    const reloaded = layout();
    expect(reloaded.collapsed()).toBe(true);
    reloaded.toggle();
    expect(localStorage.getItem(key)).toBeNull();
    expect(layout().collapsed()).toBe(false);
  });

  it('works for this visit when the browser storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('Storage is disabled.');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Storage is disabled.');
    });
    const shell = layout();
    expect(shell.collapsed()).toBe(false);
    shell.toggle();
    expect(shell.collapsed()).toBe(true);
  });
});
