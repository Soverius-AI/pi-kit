import { Component, DestroyRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { UiStore } from '@pi-kit/data-access';
import { PkEmptyState, PkIconButton } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { MobileDeviceSession, MobileDevicesStore, type MobileDeviceFrame } from '@pi-kit/mobile-devices/data';
import type { MobileDevice } from '@pi-kit/protocol';
import { DeviceScreenRenderer } from './device-screen-renderer';
import { MobileDeviceControls } from './mobile-device-controls';
import { MobileDeviceScreen } from './mobile-device-screen';

@Component({
  selector: 'pk-mobile-devices-view',
  providers: [MobileDeviceSession],
  imports: [MobileDeviceControls, MobileDeviceScreen, PkEmptyState, PkIconButton, TranslocoPipe],
  template: `
    @if (store.ready()) {
      <div class="devices-bar">
        <select
          class="select select-sm min-w-24 flex-1"
          data-testid="mobile-device-picker"
          [attr.aria-label]="'mobileDevices.view.device' | transloco"
          [disabled]="active()"
          (change)="selectedId.set($any($event.target).value)"
        >
          @for (device of store.devices(); track device.id) {
            <option [value]="device.id" [selected]="device.id === selectedDevice()?.id">
              {{ device.name }}{{ device.osVersion ? ' · ' + device.osVersion : '' }}
              {{ device.status === 'booted' ? ('mobileDevices.view.running' | transloco) : '' }}
            </option>
          }
        </select>
        @if (!active()) {
          <pk-icon-button
            icon="refresh"
            [label]="'mobileDevices.view.refresh' | transloco"
            [disabled]="store.listing()"
            (click)="store.loadDevices()"
          />
          <button
            type="button"
            class="btn btn-sm btn-primary"
            data-testid="mobile-device-start"
            [disabled]="!selectedDevice()"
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
            (click)="openSettings()"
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
          [class.waiting]="!session.live()"
          [label]="'mobileDevices.view.screenOf' | transloco: { value1: selectedDevice()?.name ?? '' }"
          [locked]="byAgent()"
          [rotation]="session.postures().rotation"
          [bezel]="session.bezel()"
          [angle]="foldAngle()"
          (act)="session.send($event)"
          (rendered)="session.rendered($event)"
          (failed)="session.error.set($event)"
        />
        @if (!session.live()) {
          <div class="devices-overlay" data-testid="mobile-device-starting">
            <span class="loading loading-spinner loading-sm"></span>
            <p class="mt-2">
              {{ 'mobileDevices.view.starting' | transloco: { value1: selectedDevice()?.name ?? '' } }}
            </p>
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
      <pk-mobile-device-controls [rotatable]="selectedDevice()?.platform === 'ios'" (stopped)="stop()" />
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
  `,
})
export class MobileDevicesView {
  readonly visible = input(true);
  protected readonly store = inject(MobileDevicesStore);
  protected readonly session = inject(MobileDeviceSession);
  private readonly ui = inject(UiStore);
  protected readonly supported = DeviceScreenRenderer.supported();
  protected readonly selectedId = signal<string | undefined>(undefined);
  protected readonly selectedDevice = computed<MobileDevice | undefined>(() => {
    const devices = this.store.devices();
    return devices.find((device) => device.id === this.selectedId()) ?? devices[0];
  });
  protected readonly active = computed(() => this.session.status() === 'starting' || this.session.live());
  protected readonly byAgent = computed(() => this.session.driver() === 'agent');
  protected readonly foldAngle = computed(() =>
    this.session.postures().current === 'closed'
      ? null
      : (this.session.pendingAngle() ?? this.session.postures().angle),
  );
  private readonly screen = viewChild(MobileDeviceScreen);
  private resumeDeviceId: string | undefined;
  private adopted = false;
  private destroyed = false;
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
    inject(DestroyRef).onDestroy(() => (this.destroyed = true));
    effect((onCleanup) => {
      if (!this.visible() || !this.store.installing()) return;
      const poll = setInterval(() => void this.store.load(), MobileDevicesStore.POLL_MS);
      onCleanup(() => clearInterval(poll));
    });
    effect(() => {
      const visible = this.visible();
      untracked(() => {
        if (!visible && this.active()) {
          this.resumeDeviceId = this.session.deviceId();
          this.session.close();
        } else if (visible && this.resumeDeviceId) {
          const deviceId = this.resumeDeviceId;
          this.resumeDeviceId = undefined;
          this.open(deviceId);
        }
      });
    });
    effect(() => {
      const screen = this.screen();
      if (screen) for (const frame of this.early.splice(0)) screen.push(frame);
    });
    effect(() => {
      if (this.store.enabled() || !untracked(() => this.active())) return;
      untracked(() => this.session.close());
    });
  }

  protected start(): void {
    const device = this.selectedDevice();
    if (device) this.open(device.id);
  }

  protected async stop(): Promise<void> {
    await this.session.release();
    await this.store.loadDevices();
  }

  private adopt(): void {
    if (this.adopted || this.destroyed) return;
    this.adopted = true;
    const held = this.store.devices().find((device) => device.held);
    if (held && this.supported && this.visible() && !this.resumeDeviceId && this.session.status() === 'idle')
      this.open(held.id);
  }

  protected openSettings(): void {
    this.ui.openSettings('mobile-devices');
  }

  private open(deviceId: string): void {
    this.selectedId.set(deviceId);
    this.early = [];
    this.screen()?.reset();
    this.session.open(deviceId, (frame) => {
      const screen = this.screen();
      if (screen) screen.push(frame);
      else this.early.push(frame);
    });
  }
}
