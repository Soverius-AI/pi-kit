import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import type { MobileDeviceFrame } from '@pi-kit/mobile-devices/data';
import type { MobileDeviceBezel, MobileDeviceInput, MobileDeviceRotation } from '@pi-kit/protocol';
import { BezelLayout, type BezelBox } from './bezel-layout';
import { DeviceScreenRenderer } from './device-screen-renderer';

@Component({
  selector: 'pk-mobile-device-screen',
  template: `
    <div
      class="device"
      data-testid="mobile-device-body"
      [class.framed]="!!frame()"
      [style.width.px]="frame()?.width"
      [style.height.px]="frame()?.height"
    >
      @if (frame(); as frame) {
        <img
          class="bezel"
          alt=""
          draggable="false"
          data-testid="mobile-device-bezel"
          [src]="frame.image"
          [style.width.%]="frame.art.width"
          [style.height.%]="frame.art.height"
          [style.rotate.deg]="rotation()"
        />
      }
      <canvas
        #screen
        tabindex="0"
        data-testid="mobile-device-screen"
        [attr.aria-label]="label()"
        [class.locked]="locked()"
        [style.left.%]="frame()?.screen?.left"
        [style.top.%]="frame()?.screen?.top"
        [style.width.%]="frame()?.screen?.width"
        [style.height.%]="frame()?.screen?.height"
        [style.border-radius]="frame()?.corners"
        (pointerdown)="down($event)"
        (pointermove)="move($event)"
        (pointerup)="up($event)"
        (pointercancel)="cancel()"
        (keydown)="key($event)"
        (contextmenu)="$event.preventDefault()"
      ></canvas>
    </div>
  `,
  styles: `
    :host {
      display: grid;
      grid-template: minmax(0, 1fr) / minmax(0, 1fr);
      place-items: center;
      min-width: 0;
      min-height: 0;
      width: 100%;
      height: 100%;
    }
    .device {
      display: contents;
    }
    .device.framed {
      display: block;
      position: relative;
      flex: none;
    }
    .bezel {
      position: absolute;
      top: 50%;
      left: 50%;
      max-width: none;
      translate: -50% -50%;
      pointer-events: none;
      user-select: none;
      filter: drop-shadow(0 10px 24px rgb(0 0 0 / 0.28));
    }
    canvas {
      max-width: 100%;
      max-height: 100%;
      border-radius: 18px;
      box-shadow: 0 0 0 1px var(--color-base-300);
      touch-action: none;
      cursor: pointer;
      outline: none;
    }
    .framed canvas {
      position: absolute;
      max-width: none;
      max-height: none;
      box-shadow: none;
    }
    canvas:focus-visible,
    .framed canvas:focus-visible {
      box-shadow: 0 0 0 2px var(--color-primary);
    }
    canvas.locked {
      cursor: not-allowed;
    }
  `,
})
export class MobileDeviceScreen {
  private static readonly MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);
  readonly label = input.required<string>();
  readonly locked = input(false);
  readonly rotation = input<MobileDeviceRotation>(0);
  readonly bezel = input<MobileDeviceBezel | undefined>(undefined);
  readonly act = output<MobileDeviceInput>();
  readonly rendered = output<number>();
  readonly failed = output<string>();
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('screen');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly box = signal<BezelBox>({ width: 0, height: 0 });
  protected readonly frame = computed(() => {
    const bezel = this.bezel();
    return bezel ? BezelLayout.of(bezel, this.rotation(), this.box()) : undefined;
  });
  private watcher: ResizeObserver | undefined;
  private renderer: DeviceScreenRenderer | undefined;
  private pending: MobileDeviceFrame[] = [];
  private pressed = false;
  private lastAt = 0;

  constructor() {
    afterNextRender(() => {
      this.renderer = new DeviceScreenRenderer(
        this.canvas().nativeElement,
        (sequence) => this.rendered.emit(sequence),
        (message) => this.failed.emit(message),
      );
      this.renderer.rotation = this.rotation();
      for (const frame of this.pending.splice(0)) this.renderer.push(frame);
      if (typeof ResizeObserver !== 'function') return;
      this.watcher = new ResizeObserver(([entry]) => {
        if (entry) this.box.set({ width: entry.contentRect.width, height: entry.contentRect.height });
      });
      this.watcher.observe(this.host.nativeElement);
    });
    effect(() => {
      const rotation = this.rotation();
      if (this.renderer) this.renderer.rotation = rotation;
    });
    inject(DestroyRef).onDestroy(() => {
      this.watcher?.disconnect();
      this.renderer?.dispose();
    });
  }

  push(frame: MobileDeviceFrame): void {
    if (this.renderer) this.renderer.push(frame);
    else this.pending.push(frame);
  }

  reset(): void {
    this.pending = [];
    this.renderer?.reset();
  }

  protected down(event: PointerEvent): void {
    if (this.locked() || event.button !== 0) return;
    const canvas = this.canvas().nativeElement;
    canvas.setPointerCapture?.(event.pointerId);
    canvas.focus();
    this.pressed = true;
    this.lastAt = event.timeStamp;
    this.act.emit({ kind: 'touch', phase: 'start', ...this.point(event) });
  }

  protected move(event: PointerEvent): void {
    if (!this.pressed) return;
    this.act.emit({ kind: 'touch', phase: 'move', ...this.point(event), afterMs: this.elapsed(event) });
  }

  protected up(event: PointerEvent): void {
    if (!this.pressed) return;
    this.pressed = false;
    this.act.emit({ kind: 'touch', phase: 'end', ...this.point(event), afterMs: this.elapsed(event) });
  }

  protected cancel(): void {
    if (!this.pressed) return;
    this.pressed = false;
    this.act.emit({ kind: 'touch', phase: 'cancel' });
  }

  protected key(event: KeyboardEvent): void {
    if (this.locked() || MobileDeviceScreen.MODIFIER_KEYS.has(event.key) || !event.code) return;
    event.preventDefault();
    const modifiers = [
      event.ctrlKey ? ('ctrl' as const) : undefined,
      event.shiftKey ? ('shift' as const) : undefined,
      event.altKey ? ('alt' as const) : undefined,
      event.metaKey ? ('meta' as const) : undefined,
    ].filter((modifier) => modifier !== undefined);
    this.act.emit({ kind: 'key', code: event.code, ...(modifiers.length > 0 ? { modifiers } : {}) });
  }

  private point(event: PointerEvent): { x: number; y: number } {
    const bounds = this.canvas().nativeElement.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, bounds.width > 0 ? (event.clientX - bounds.left) / bounds.width : 0)),
      y: Math.min(1, Math.max(0, bounds.height > 0 ? (event.clientY - bounds.top) / bounds.height : 0)),
    };
  }

  private elapsed(event: PointerEvent): number {
    const afterMs = Math.min(1000, Math.max(0, Math.round(event.timeStamp - this.lastAt)));
    this.lastAt = event.timeStamp;
    return afterMs;
  }
}
