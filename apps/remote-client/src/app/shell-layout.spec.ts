import { TestBed } from '@angular/core/testing';
import { ShellLayout } from './shell-layout';

describe('ShellLayout', () => {
  const key = 'pi-kit.cloud.sidebar-collapsed';
  const layout = () => {
    TestBed.resetTestingModule();
    return TestBed.inject(ShellLayout);
  };

  beforeEach(() => localStorage.clear());

  it('remembers the collapsed navigation in this browser', () => {
    layout().toggle();
    expect(localStorage.getItem(key)).toBe('on');
    const reloaded = layout();
    expect(reloaded.collapsed()).toBe(true);
    reloaded.toggle();
    expect(localStorage.getItem(key)).toBeNull();
    expect(layout().collapsed()).toBe(false);
  });
});
