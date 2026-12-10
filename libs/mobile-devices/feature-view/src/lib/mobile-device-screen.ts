import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import type { MobileDeviceFrame } from '@pi-kit/mobile-devices/data';
import {
  MOBILE_DEVICE_FLAT_ANGLE,
  type MobileDeviceBezel,
  type MobileDeviceInput,
  type MobileDeviceRotation,
} from '@pi-kit/protocol';
import { BezelLayout, type BezelBox } from './bezel-layout';
import { DeviceScreenRenderer } from './device-screen-renderer';

@Component({
  selector: 'pk-mobile-device-screen',
  template: `
    <div
      class="device"
      data-testid="mobile-device-body"
      [class.framed]="!!frame()"
      [class.folding]="!!fold()"
      [style.width.px]="frame()?.width"
      [style.height.px]="frame()?.height"
    >
      <div
        class="leaf"
        data-testid="mobile-device-leaf"
        [style.clip-path]="fold()?.first?.clip"
        [style.transform]="fold()?.first?.transform"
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
      @if (fold(); as fold) {
        @if (frame(); as frame) {
          <div
            class="leaf"
            data-testid="mobile-device-leaf"
            [style.clip-path]="fold.second.clip"
            [style.transform]="fold.second.transform"
            [style.filter]="fold.second.shade"
          >
            <img
              class="bezel"
              alt=""
              draggable="false"
              [src]="frame.image"
              [style.width.%]="frame.art.width"
              [style.height.%]="frame.art.height"
              [style.rotate.deg]="rotation()"
            />
            <canvas
              #mirror
              aria-hidden="true"
              data-testid="mobile-device-mirror"
              [class.locked]="locked()"
              [style.left.%]="frame.screen.left"
              [style.top.%]="frame.screen.top"
              [style.width.%]="frame.screen.width"
              [style.height.%]="frame.screen.height"
              [style.border-radius]="frame.corners"
              (pointerdown)="down($event)"
              (pointermove)="move($event)"
              (pointerup)="up($event)"
              (pointercancel)="cancel()"
              (contextmenu)="$event.preventDefault()"
            ></canvas>
          </div>
        }
      }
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
    .leaf {
      display: contents;
    }
    .framed .leaf {
      display: block;
      position: absolute;
      inset: 0;
      transform-origin: 50% 50%;
      backface-visibility: hidden;
      transition: transform 120ms ease-out;
    }
    .device.folding {
      perspective: 2400px;
      transform-style: preserve-3d;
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
  readonly angle = input<number | null>(null);
  readonly act = output<MobileDeviceInput>();
  readonly rendered = output<number>();
  readonly failed = output<string>();
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('screen');
  private readonly mirror = viewChild<ElementRef<HTMLCanvasElement>>('mirror');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly box = signal<BezelBox>({ width: 0, height: 0 });
  protected readonly frame = computed(() => {
    const bezel = this.bezel();
    return bezel ? BezelLayout.of(bezel, this.rotation(), this.box()) : undefined;
  });
  protected readonly fold = computed(() => {
    const frame = this.frame();
    const angle = this.angle();
    if (!frame || angle === null || angle <= 0 || angle >= MOBILE_DEVICE_FLAT_ANGLE) return undefined;
    const tilt = (MOBILE_DEVICE_FLAT_ANGLE - angle) / 2;
    const across = frame.width >= frame.height;
    const axis = across ? 'rotateY' : 'rotateX';
    const shade = 1 - 0.2 * Math.sin((tilt * Math.PI) / 180);
    return {
      first: {
        clip: across ? 'inset(0 50% 0 0)' : 'inset(0 0 50% 0)',
        transform: `${axis}(${across ? tilt : -tilt}deg)`,
      },
      second: {
        clip: across ? 'inset(0 0 0 50%)' : 'inset(50% 0 0 0)',
        transform: `${axis}(${across ? -tilt : tilt}deg)`,
        shade: `brightness(${Math.round(shade * 1000) / 1000})`,
      },
    };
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
        (sequence) => {
          this.copy();
          this.rendered.emit(sequence);
        },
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
    afterRenderEffect(() => {
      if (this.mirror()) this.copy();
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
    (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
    this.canvas().nativeElement.focus();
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
    if (this.fold()) {
      const target = event.target as HTMLElement;
      return {
        x: Math.min(1, Math.max(0, target.offsetWidth > 0 ? event.offsetX / target.offsetWidth : 0)),
        y: Math.min(1, Math.max(0, target.offsetHeight > 0 ? event.offsetY / target.offsetHeight : 0)),
      };
    }
    const bounds = this.canvas().nativeElement.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, bounds.width > 0 ? (event.clientX - bounds.left) / bounds.width : 0)),
      y: Math.min(1, Math.max(0, bounds.height > 0 ? (event.clientY - bounds.top) / bounds.height : 0)),
    };
  }

  private copy(): void {
    const target = this.mirror()?.nativeElement;
    const source = this.canvas().nativeElement;
    if (!target || source.width === 0 || source.height === 0) return;
    if (target.width !== source.width) target.width = source.width;
    if (target.height !== source.height) target.height = source.height;
    target.getContext('2d')?.drawImage(source, 0, 0);
  }

  private elapsed(event: PointerEvent): number {
    const afterMs = Math.min(1000, Math.max(0, Math.round(event.timeStamp - this.lastAt)));
    this.lastAt = event.timeStamp;
    return afterMs;
  }
}
