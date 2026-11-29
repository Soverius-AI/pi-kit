import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PkSegmented, type PkSegmentOption } from './segmented';

class FakeResizeObserver {
  static readonly instances: FakeResizeObserver[] = [];
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  observe(): void {
    return;
  }
  disconnect(): void {
    return;
  }
  resize(width: number): void {
    this.callback([{ contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
}

@Component({
  selector: 'pk-segmented-host',
  imports: [PkSegmented],
  template: `<pk-segmented label="View" fill [options]="options()" [(value)]="value" />`,
})
class Host {
  readonly value = signal<string | undefined>('list');
  readonly options = signal<readonly PkSegmentOption[]>([
    { value: 'list', label: 'List', icon: 'files', testId: 'view-list' },
    { value: 'tree', label: 'Tree', icon: 'tree' },
    { value: 'graph', label: 'Graph', icon: 'git-branch', disabled: true },
    { value: 'diff', label: 'Diff', icon: 'changes' },
  ]);
}

describe('pk-segmented', () => {
  const original = globalThis.ResizeObserver;
  afterEach(() => {
    globalThis.ResizeObserver = original;
    FakeResizeObserver.instances.length = 0;
  });

  const render = () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const host = root.querySelector<HTMLElement>('pk-segmented');
    const buttons = () => Array.from(root.querySelectorAll<HTMLButtonElement>('[role=radio]'));
    return { fixture, root, host, buttons };
  };

  it('is one radio group whose checked option follows the value, with test ids and a single tab stop', () => {
    const { fixture, root, buttons } = render();
    expect(root.querySelector('[role=radiogroup]')?.getAttribute('aria-label')).toBe('View');
    expect(buttons().map((b) => b.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false']);
    expect(buttons().map((b) => b.tabIndex)).toEqual([0, -1, -1, -1]);
    expect(root.querySelector('[data-testid=view-list]')).toBe(buttons()[0]);
    expect(buttons()[2].disabled).toBe(true);

    buttons()[3].click();
    fixture.detectChanges();
    expect(fixture.componentInstance.value()).toBe('diff');
    expect(buttons()[3].getAttribute('aria-checked')).toBe('true');
  });

  it('moves with the arrow keys, Home and End, skipping disabled options', () => {
    const { fixture, buttons } = render();
    const key = (index: number, name: string) => {
      buttons()[index].dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
      fixture.detectChanges();
    };
    key(0, 'ArrowRight');
    expect(fixture.componentInstance.value()).toBe('tree');
    key(1, 'ArrowRight');
    expect(fixture.componentInstance.value()).toBe('diff');
    key(3, 'ArrowRight');
    expect(fixture.componentInstance.value()).toBe('list');
    key(0, 'End');
    expect(fixture.componentInstance.value()).toBe('diff');
    key(3, 'Home');
    expect(fixture.componentInstance.value()).toBe('list');
    expect(document.activeElement).toBe(buttons()[0]);
  });

  it('keeps the first enabled option reachable when no value matches', () => {
    const { fixture, buttons } = render();
    fixture.componentInstance.value.set('ask');
    fixture.detectChanges();
    expect(buttons().every((b) => b.getAttribute('aria-checked') === 'false')).toBe(true);
    expect(buttons().map((b) => b.tabIndex)).toEqual([0, -1, -1, -1]);
  });

  it('fits its width: full labels, then icons only with their names, then a scrolling row', async () => {
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
    const { fixture, host, buttons } = render();
    await fixture.whenStable();
    const observer = FakeResizeObserver.instances[0];
    const fitAt = (width: number) => {
      observer.resize(width);
      fixture.detectChanges();
      return host?.getAttribute('data-fit');
    };
    expect(fitAt(400)).toBe('full');
    expect(buttons()[0].getAttribute('aria-label')).toBeNull();
    expect(fitAt(200)).toBe('icons');
    expect(buttons()[0].getAttribute('aria-label')).toBe('List');
    expect(fitAt(120)).toBe('scroll');
  });

  it('truncates labels before scrolling when the options have no icons', async () => {
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
    const { fixture, host } = render();
    fixture.componentInstance.options.set([
      { value: 'a', label: 'Alpha' },
      { value: 'b', label: 'Beta' },
      { value: 'c', label: 'Gamma' },
    ]);
    fixture.detectChanges();
    await fixture.whenStable();
    const observer = FakeResizeObserver.instances[0];
    observer.resize(200);
    fixture.detectChanges();
    expect(host?.getAttribute('data-fit')).toBe('tight');
    observer.resize(120);
    fixture.detectChanges();
    expect(host?.getAttribute('data-fit')).toBe('scroll');
  });
});
