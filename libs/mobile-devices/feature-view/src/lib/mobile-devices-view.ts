import { Component, DestroyRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { UiStore } from '@pi-kit/data-access';
import { PkEmptyState, PkIcon, PkSegmented, PkTip, type PkIconName, type PkSegmentOption } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { MobileDeviceSession, MobileDevicesStore, type MobileDeviceFrame } from '@pi-kit/mobile-devices/data';
import type { MobileDevice } from '@pi-kit/protocol';
import { DeviceScreenRenderer } from './device-screen-renderer';
import { MobileDeviceScreen } from './mobile-device-screen';

@Component({
  selector: 'pk-mobile-devices-view',
  providers: [MobileDeviceSession],
  imports: [MobileDeviceScreen, PkEmptyState, PkIcon, PkSegmented, PkTip, TranslocoPipe],
  host: { class: 'pk-mobile-devices-view', 'data-testid': 'mobile-devices-view' },
  template: `
    @if (store.ready()) {
      <div class="devices-bar">
        <select
          class="select select-sm min-w-24 flex-1"
          data-testid="mobile-device-picker"
          [attr.aria-label]="'mobileDevices.view.device' | transloco"
          [disabled]="active()"
          (change)="selected.set($any($event.target).value)"
        >
          @for (device of store.devices(); track device.id) {
            <option [value]="device.id" [selected]="device.id === chosen()?.id">
              {{ device.name }}{{ device.osVersion ? ' · ' + device.osVersion : '' }}
              {{ device.status === 'booted' ? ('mobileDevices.view.running' | transloco) : '' }}
            </option>
          }
        </select>
        @if (!active()) {
          <button
            type="button"
            class="btn btn-ghost btn-sm btn-square"
            [attr.aria-label]="'mobileDevices.view.refresh' | transloco"
            [pkTip]="'mobileDevices.view.refresh' | transloco"
            [disabled]="store.listing()"
            (click)="store.loadDevices()"
          >
            <pk-icon name="refresh" />
          </button>
          <button
            type="button"
            class="btn btn-sm btn-primary"
            data-testid="mobile-device-start"
            [disabled]="!chosen()"
            (click)="start()"
          >
            {{ 'mobileDevices.view.start' | transloco }}
          </button>
        }
      </div>
    }
    @if (byAgent()) {
      <p class="devices-note" role="status" data-testid="mobile-device-agent">
        {{ 'mobileDevices.view.piIsDriving' | transloco }}
      </p>
    }
    @if (session.error() || store.error(); as error) {
      <p class="devices-note text-error" role="alert">{{ error }}</p>
    }
    <div class="devices-stage">
      @if (!store.state()) {
        <span class="loading loading-spinner loading-sm"></span>
      } @else if (!store.state()?.installed) {
        <pk-empty-state
          icon="warning"
          [heading]="'mobileDevices.view.notInstalled' | transloco"
          [text]="'mobileDevices.view.notInstalledHint' | transloco"
        />
      } @else if (!store.enabled()) {
        <pk-empty-state
          icon="settings-mobile-devices"
          [heading]="'mobileDevices.view.off' | transloco"
          [text]="'mobileDevices.view.offHint' | transloco"
        >
          <button
            actions
            type="button"
            class="btn btn-sm"
            data-testid="mobile-devices-open-settings"
            (click)="settings()"
          >
            {{ 'mobileDevices.view.openSettings' | transloco }}
          </button>
        </pk-empty-state>
      } @else if (store.state()?.runtime?.status === 'failed') {
        <pk-empty-state
          icon="warning"
          [heading]="'mobileDevices.view.runtimeFailed' | transloco"
          [text]="store.state()?.runtime?.error ?? ''"
        />
      } @else if (!store.ready()) {
        <div class="text-center">
          <span class="loading loading-spinner loading-sm"></span>
          <p class="mt-2" data-testid="mobile-devices-installing">
            {{
              'mobileDevices.view.installing'
                | transloco: { value1: store.state()?.runtime?.done ?? 0, value2: store.state()?.runtime?.total ?? 0 }
            }}
          </p>
        </div>
      } @else if (!supported) {
        <pk-empty-state icon="warning" [heading]="'mobileDevices.view.noDecoder' | transloco" />
      } @else if (active()) {
        <pk-mobile-device-screen
          [class.waiting]="!live()"
          [label]="'mobileDevices.view.screenOf' | transloco: { value1: chosen()?.name ?? '' }"
          [locked]="byAgent()"
          [rotation]="session.postures().rotation"
          (act)="session.send($event)"
          (rendered)="session.rendered($event)"
          (failed)="session.error.set($event)"
        />
        @if (!live()) {
          <div class="devices-overlay" data-testid="mobile-device-starting">
            <span class="loading loading-spinner loading-sm"></span>
            <p class="mt-2">{{ 'mobileDevices.view.starting' | transloco: { value1: chosen()?.name ?? '' } }}</p>
          </div>
        }
      } @else if (store.devices().length === 0 && !store.listing()) {
        <pk-empty-state
          icon="settings-mobile-devices"
          [heading]="'mobileDevices.view.noDevices' | transloco"
          [text]="'mobileDevices.view.noDevicesHint' | transloco"
        />
      } @else {
        <pk-empty-state
          icon="settings-mobile-devices"
          [heading]="'mobileDevices.view.pick' | transloco"
          [text]="'mobileDevices.view.pickHint' | transloco"
        />
      }
    </div>
    @if (active()) {
      <div class="devices-footer">
        @if (hinged() && hingeOpen()) {
          <div
            class="devices-pill devices-hinge"
            role="group"
            data-testid="mobile-device-hinge-panel"
            [attr.aria-label]="'mobileDevices.view.opening' | transloco"
            (keydown.escape)="hingeOpen.set(false)"
          >
            <button
              type="button"
              class="btn btn-ghost btn-sm btn-circle"
              data-testid="mobile-device-posture-closed"
              [attr.aria-label]="'mobileDevices.view.folded' | transloco"
              [pkTip]="'mobileDevices.view.folded' | transloco"
              [disabled]="hingeLocked()"
              (click)="session.bend(0)"
            >
              <pk-icon name="device-folded" />
            </button>
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              data-testid="mobile-device-hinge"
              [attr.aria-label]="'mobileDevices.view.opening' | transloco"
              [style.--fill]="opening() + '%'"
              [value]="opening()"
              [disabled]="hingeLocked()"
              (input)="widen($any($event.target).valueAsNumber)"
            />
            <button
              type="button"
              class="btn btn-ghost btn-sm btn-circle"
              data-testid="mobile-device-posture-open"
              [attr.aria-label]="'mobileDevices.view.unfolded' | transloco"
              [pkTip]="'mobileDevices.view.unfolded' | transloco"
              [disabled]="hingeLocked()"
              (click)="session.bend(flat)"
            >
              <pk-icon name="device-unfolded" />
            </button>
            <span class="devices-hinge-value" data-testid="mobile-device-hinge-value">{{ opening() }} %</span>
          </div>
        }
        <div
          class="devices-pill"
          role="toolbar"
          data-testid="mobile-device-controls"
          [attr.aria-label]="'mobileDevices.view.controls' | transloco"
        >
          <button
            type="button"
            class="btn btn-ghost btn-sm btn-circle"
            [attr.aria-label]="'mobileDevices.view.home' | transloco"
            [pkTip]="'mobileDevices.view.home' | transloco"
            [disabled]="!live() || byAgent()"
            (click)="session.send({ kind: 'button', name: 'home' })"
          >
            <pk-icon name="home" />
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-sm btn-circle"
            [attr.aria-label]="'mobileDevices.view.lock' | transloco"
            [pkTip]="'mobileDevices.view.lock' | transloco"
            [disabled]="!live() || byAgent()"
            (click)="session.send({ kind: 'button', name: 'lock' })"
          >
            <pk-icon name="lock" />
          </button>
          @if (hinged()) {
            <span class="devices-rule"></span>
            <button
              type="button"
              class="btn btn-ghost btn-sm btn-circle"
              data-testid="mobile-device-hinge-toggle"
              [class.btn-active]="hingeOpen()"
              [attr.aria-expanded]="hingeOpen()"
              [attr.aria-label]="'mobileDevices.view.opening' | transloco"
              [pkTip]="('mobileDevices.view.opening' | transloco) + ' · ' + opening() + ' %'"
              [disabled]="!live() || byAgent()"
              (click)="hingeOpen.set(!hingeOpen())"
            >
              <pk-icon [name]="poseIcon()" />
            </button>
          } @else if (poses().length > 1) {
            <span class="devices-rule"></span>
            <pk-segmented
              size="sm"
              data-testid="mobile-device-postures"
              [label]="'mobileDevices.view.fold' | transloco"
              [options]="poses()"
              [value]="session.folding() ?? session.postures().current ?? undefined"
              (valueChange)="$event && session.fold($event)"
            />
          }
          <span class="devices-rule"></span>
          <button
            type="button"
            class="btn btn-ghost btn-sm btn-circle"
            data-testid="mobile-device-stop"
            [attr.aria-label]="'mobileDevices.view.stop' | transloco"
            [pkTip]="'mobileDevices.view.stopHint' | transloco"
            (click)="stop()"
          >
            <pk-icon name="stop" />
          </button>
        </div>
      </div>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-height: 0;
      min-width: 0;
    }
    .devices-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      padding: 8px;
      background: var(--color-base-200);
      border-bottom: 1px solid var(--color-base-300);
    }
    .devices-note {
      padding: 6px 12px;
      font-size: 12px;
      color: var(--pk-muted);
      border-bottom: 1px solid var(--color-base-300);
    }
    .devices-stage {
      position: relative;
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template: minmax(0, 1fr) / minmax(0, 1fr);
      place-items: center;
      padding: 12px;
      overflow: hidden;
      color: var(--pk-muted);
    }
    .devices-overlay {
      position: absolute;
      inset: 0;
      display: grid;
      place-content: center;
      justify-items: center;
      text-align: center;
    }
    pk-mobile-device-screen.waiting {
      visibility: hidden;
    }
    .devices-footer {
      position: relative;
      display: flex;
      justify-content: center;
      padding: 0 12px 12px;
    }
    .devices-pill {
      display: flex;
      align-items: center;
      gap: 2px;
      max-width: 100%;
      padding: 4px;
      border-radius: 999px;
      background: var(--color-base-200);
      border: 1px solid var(--color-base-300);
      box-shadow: 0 6px 20px rgb(0 0 0 / 0.22);
    }
    .devices-rule {
      width: 1px;
      height: 18px;
      margin: 0 4px;
      background: var(--color-base-300);
    }
    .devices-hinge {
      position: absolute;
      z-index: 2;
      bottom: calc(100% + 8px);
      left: 50%;
      translate: -50% 0;
      max-width: calc(100% - 24px);
      gap: 4px;
      padding-right: 14px;
    }
    .devices-hinge-value {
      flex: none;
      white-space: nowrap;
      min-width: 5ch;
      text-align: right;
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      color: var(--pk-muted);
    }
    .devices-hinge input {
      appearance: none;
      flex: 1 1 160px;
      min-width: 72px;
      width: 160px;
      height: 24px;
      margin: 0;
      background: transparent;
      cursor: pointer;
    }
    .devices-hinge input:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }
    .devices-hinge input::-webkit-slider-runnable-track {
      height: 4px;
      border-radius: 2px;
      background: linear-gradient(
        to right,
        var(--color-base-content) var(--fill, 0%),
        var(--color-base-300) var(--fill, 0%)
      );
    }
    .devices-hinge input::-webkit-slider-thumb {
      appearance: none;
      width: 14px;
      height: 14px;
      margin-top: -5px;
      border-radius: 50%;
      background: var(--color-base-content);
      box-shadow: 0 0 0 3px var(--color-base-200);
    }
    .devices-hinge input::-moz-range-track {
      height: 4px;
      border-radius: 2px;
      background: var(--color-base-300);
    }
    .devices-hinge input::-moz-range-progress {
      height: 4px;
      border-radius: 2px;
      background: var(--color-base-content);
    }
    .devices-hinge input::-moz-range-thumb {
      width: 14px;
      height: 14px;
      border: 0;
      border-radius: 50%;
      background: var(--color-base-content);
    }
    .devices-hinge input:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
      border-radius: 999px;
    }
  `,
})
export class MobileDevicesView {
  private static readonly POLL_MS = 1000;
  private static readonly FLAT_DEGREES = 180;
  readonly visible = input(true);
  protected readonly store = inject(MobileDevicesStore);
  protected readonly session = inject(MobileDeviceSession);
  private readonly ui = inject(UiStore);
  protected readonly supported = DeviceScreenRenderer.supported();
  protected readonly selected = signal<string | undefined>(undefined);
  protected readonly chosen = computed<MobileDevice | undefined>(() => {
    const devices = this.store.devices();
    return devices.find((device) => device.id === this.selected()) ?? devices[0];
  });
  protected readonly active = computed(() => this.session.status() === 'starting' || this.session.status() === 'live');
  protected readonly live = computed(() => this.session.status() === 'live');
  protected readonly byAgent = computed(() => this.session.driver() === 'agent');
  protected readonly held = computed(
    () =>
      !this.live() || this.byAgent() || this.session.folding() !== undefined || this.session.bending() !== undefined,
  );
  protected readonly hinged = computed(() => this.session.postures().angle !== null);
  protected readonly opening = computed(() => {
    const angle = this.session.bending() ?? this.session.postures().angle ?? 0;
    return Math.round((angle / MobileDevicesView.FLAT_DEGREES) * 100);
  });
  protected readonly flat = MobileDevicesView.FLAT_DEGREES;
  protected readonly hingeOpen = signal(false);
  protected readonly hingeLocked = computed(
    () => !this.live() || this.byAgent() || this.session.folding() !== undefined,
  );
  protected readonly poseIcon = computed<PkIconName>(() => {
    const angle = this.session.bending() ?? this.session.postures().angle ?? 0;
    if (angle <= 0) return 'device-folded';
    return angle >= MobileDevicesView.FLAT_DEGREES ? 'device-unfolded' : 'device-half-open';
  });
  protected readonly poses = computed<PkSegmentOption[]>(() => {
    const disabled = this.held();
    return this.session.postures().postures.map((posture) => ({
      value: posture.id,
      label: posture.label,
      disabled,
      testId: `mobile-device-posture-${posture.id}`,
    }));
  });
  private readonly screen = viewChild(MobileDeviceScreen);
  private resume: string | undefined;
  private adopted = false;
  private early: MobileDeviceFrame[] = [];

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      untracked(() => void this.store.load());
    });
    effect(() => {
      if (!this.visible() || !this.store.ready()) return;
      untracked(() => void this.store.loadDevices().then((loaded) => loaded && this.adopt()));
    });
    inject(DestroyRef).onDestroy(() => (this.adopted = true));
    effect((onCleanup) => {
      if (!this.visible() || !this.store.installing()) return;
      const poll = setInterval(() => void this.store.load(), MobileDevicesView.POLL_MS);
      onCleanup(() => clearInterval(poll));
    });
    effect(() => {
      const visible = this.visible();
      untracked(() => {
        if (!visible && this.active()) {
          this.resume = this.session.deviceId();
          this.session.close();
        } else if (visible && this.resume) {
          const deviceId = this.resume;
          this.resume = undefined;
          this.open(deviceId);
        }
      });
    });
    effect(() => {
      const screen = this.screen();
      if (screen) for (const frame of this.early.splice(0)) screen.push(frame);
    });
    effect(() => {
      if (!this.active() || !this.hinged()) this.hingeOpen.set(false);
    });
    effect(() => {
      if (this.store.enabled() || !untracked(() => this.active())) return;
      untracked(() => this.session.close());
    });
  }

  protected start(): void {
    const device = this.chosen();
    if (device) this.open(device.id);
  }

  protected async stop(): Promise<void> {
    await this.session.release();
    await this.store.loadDevices();
  }

  protected widen(percent: number): void {
    this.session.bend(Math.round((percent / 100) * MobileDevicesView.FLAT_DEGREES));
  }

  private adopt(): void {
    if (this.adopted) return;
    this.adopted = true;
    const held = this.store.devices().find((device) => device.held);
    if (held && this.supported && this.visible() && !this.resume && this.session.status() === 'idle')
      this.open(held.id);
  }

  protected settings(): void {
    this.ui.openSettings('mobile-devices');
  }

  private open(deviceId: string): void {
    this.selected.set(deviceId);
    this.early = [];
    this.screen()?.reset();
    this.session.open(deviceId, (frame) => {
      const screen = this.screen();
      if (screen) screen.push(frame);
      else this.early.push(frame);
    });
  }
}
