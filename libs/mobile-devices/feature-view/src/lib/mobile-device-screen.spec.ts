import { TestBed } from '@angular/core/testing';
import type { MobileDeviceInput } from '@pi-kit/protocol';
import { MobileDeviceScreen } from './mobile-device-screen';

describe('MobileDeviceScreen', () => {
  const render = (locked = false) => {
    const fixture = TestBed.createComponent(MobileDeviceScreen);
    fixture.componentRef.setInput('label', 'Screen of iPhone 17');
    fixture.componentRef.setInput('locked', locked);
    const acts: MobileDeviceInput[] = [];
    fixture.componentInstance.act.subscribe((event) => acts.push(event));
    fixture.detectChanges();
    const canvas = (fixture.nativeElement as HTMLElement).querySelector('canvas') as HTMLCanvasElement;
    canvas.getBoundingClientRect = () => ({ left: 100, top: 50, width: 200, height: 400 }) as DOMRect;
    const pointer = (type: string, clientX: number, clientY: number, button = 0): void => {
      canvas.dispatchEvent(new MouseEvent(type, { clientX, clientY, button, bubbles: true }));
    };
    return { fixture, canvas, acts, pointer };
  };

  afterEach(() => TestBed.resetTestingModule());

  it('names the screen for assistive technology', () => {
    const { canvas } = render();
    expect(canvas.getAttribute('aria-label')).toBe('Screen of iPhone 17');
    expect(canvas.tabIndex).toBe(0);
  });

  it('turns a press, a drag and a release into touches measured as fractions of the screen', () => {
    const { acts, pointer } = render();
    pointer('pointermove', 150, 150);
    pointer('pointerdown', 150, 150);
    pointer('pointermove', 200, 250);
    pointer('pointerup', 400, 9999);
    expect(acts.map((event) => (event.kind === 'touch' ? event.phase : event.kind))).toEqual(['start', 'move', 'end']);
    expect(acts[0]).toMatchObject({ kind: 'touch', phase: 'start', x: 0.25, y: 0.25 });
    expect(acts[1]).toMatchObject({ kind: 'touch', phase: 'move', x: 0.5, y: 0.5 });
    expect(acts[2]).toMatchObject({ kind: 'touch', phase: 'end', x: 1, y: 1 });
    for (const event of acts.slice(1))
      expect(event.kind === 'touch' && event.phase !== 'cancel' ? event.afterMs : -1).toBeGreaterThanOrEqual(0);
  });

  it('cancels a touch the window took away, and ignores other mouse buttons', () => {
    const { acts, pointer, canvas } = render();
    pointer('pointerdown', 150, 150, 2);
    expect(acts).toEqual([]);
    pointer('pointerdown', 150, 150);
    canvas.dispatchEvent(new MouseEvent('pointercancel', { bubbles: true }));
    pointer('pointerup', 150, 150);
    expect(acts.at(-1)).toEqual({ kind: 'touch', phase: 'cancel' });
    expect(acts).toHaveLength(2);
  });

  it('sends keys with their modifiers and leaves bare modifier keys alone', () => {
    const { acts, canvas } = render();
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true }));
    const event = new KeyboardEvent('keydown', {
      key: 'A',
      code: 'KeyA',
      shiftKey: true,
      metaKey: true,
      cancelable: true,
    });
    canvas.dispatchEvent(event);
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter' }));
    expect(acts).toEqual([
      { kind: 'key', code: 'KeyA', modifiers: ['shift', 'meta'] },
      { kind: 'key', code: 'Enter' },
    ]);
    expect(event.defaultPrevented).toBe(true);
  });

  it('draws the body of the device around the screen and turns it with the device', () => {
    let resized: ((entries: { contentRect: { width: number; height: number } }[]) => void) | undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        readonly observe = vi.fn();
        readonly disconnect = vi.fn();
        constructor(callback: typeof resized) {
          resized = callback;
        }
      },
    );
    const { fixture, canvas } = render();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('[data-testid=mobile-device-bezel]')).toBeNull();
    fixture.componentRef.setInput('bezel', {
      image: 'iVBORw0KGgoBODY',
      width: 1000,
      height: 1400,
      screen: { x: 50, y: 40, width: 900, height: 1300 },
      radii: [10, 100, 100, 10],
      basis: null,
    });
    fixture.componentRef.setInput('rotation', 90);
    resized?.([{ contentRect: { width: 700, height: 600 } }]);
    fixture.detectChanges();
    const body = host.querySelector('[data-testid=mobile-device-body]') as HTMLElement;
    const bezel = host.querySelector('[data-testid=mobile-device-bezel]') as HTMLImageElement;
    expect(body.classList.contains('framed')).toBe(true);
    expect([body.style.width, body.style.height]).toEqual(['700px', '500px']);
    expect(bezel.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgoBODY');
    expect(bezel.style.rotate).toBe('90deg');
    expect([canvas.style.left, canvas.style.top, canvas.style.width, canvas.style.height]).toEqual([
      '4.286%',
      '5%',
      '92.857%',
      '90%',
    ]);
    vi.unstubAllGlobals();
  });

  it('folds the device around its hinge at an angle between shut and flat, and maps touches on either half', () => {
    let resized: ((entries: { contentRect: { width: number; height: number } }[]) => void) | undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        readonly observe = vi.fn();
        readonly disconnect = vi.fn();
        constructor(callback: typeof resized) {
          resized = callback;
        }
      },
    );
    const { fixture, acts } = render();
    const host = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('bezel', {
      image: 'iVBORw0KGgoBODY',
      width: 1400,
      height: 1000,
      screen: { x: 40, y: 40, width: 1320, height: 920 },
      radii: [40, 40, 40, 40],
      basis: null,
    });
    resized?.([{ contentRect: { width: 700, height: 600 } }]);
    const leaves = () => [...host.querySelectorAll<HTMLElement>('[data-testid=mobile-device-leaf]')];
    fixture.componentRef.setInput('angle', 180);
    fixture.detectChanges();
    expect(leaves()).toHaveLength(1);
    expect(leaves()[0].style.transform).toBe('');

    fixture.componentRef.setInput('angle', 90);
    fixture.detectChanges();
    const body = host.querySelector('[data-testid=mobile-device-body]') as HTMLElement;
    expect(body.classList.contains('folding')).toBe(true);
    expect(leaves().map((leaf) => [leaf.style.clipPath, leaf.style.transform])).toEqual([
      ['inset(0 50% 0 0)', 'rotateY(45deg)'],
      ['inset(0 0 0 50%)', 'rotateY(-45deg)'],
    ]);
    const mirror = host.querySelector('[data-testid=mobile-device-mirror]') as HTMLCanvasElement;
    Object.defineProperty(mirror, 'offsetWidth', { value: 400 });
    Object.defineProperty(mirror, 'offsetHeight', { value: 200 });
    const press = new MouseEvent('pointerdown', { button: 0, bubbles: true });
    Object.defineProperty(press, 'offsetX', { value: 300 });
    Object.defineProperty(press, 'offsetY', { value: 50 });
    mirror.dispatchEvent(press);
    expect(acts.at(-1)).toMatchObject({ kind: 'touch', phase: 'start', x: 0.75, y: 0.25 });

    fixture.componentRef.setInput('rotation', 90);
    fixture.detectChanges();
    expect(leaves().map((leaf) => leaf.style.transform)).toEqual(['rotateX(-45deg)', 'rotateX(45deg)']);
    vi.unstubAllGlobals();
  });

  it('takes no input while pi operates the device', () => {
    const { acts, pointer, canvas } = render(true);
    pointer('pointerdown', 150, 150);
    pointer('pointerup', 150, 150);
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA' }));
    expect(acts).toEqual([]);
    expect(canvas.classList.contains('locked')).toBe(true);
  });
});
