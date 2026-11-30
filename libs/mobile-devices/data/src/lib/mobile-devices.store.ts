import { Injectable, computed, inject, signal } from '@angular/core';
import {
  ApiClient,
  EntryApiClient,
  WORKBENCH,
  errorMessage,
  isDeviceConnection,
  mobileDevicesList,
  mobileDevicesStateSet,
  mobileDevicesStateState,
  unwrap,
} from '@pi-kit/api';
import type { MobileDevice, MobileDevicesState, SetMobileDevices } from '@pi-kit/protocol';

@Injectable({ providedIn: 'root' })
export class MobileDevicesStore {
  static readonly POLL_MS = 1000;
  private readonly api = inject(ApiClient);
  private readonly entry = inject(EntryApiClient);
  readonly remote = inject(WORKBENCH).remote;
  private readonly guest = this.remote || isDeviceConnection();
  readonly state = signal<MobileDevicesState | undefined>(undefined);
  readonly own = this.remote ? signal<MobileDevicesState | undefined>(undefined) : this.state;
  readonly devices = signal<MobileDevice[]>([]);
  readonly busy = signal(false);
  readonly listing = signal(false);
  readonly error = signal<string | undefined>(undefined);
  readonly ownError = signal<string | undefined>(undefined);
  readonly enabled = computed(() => this.state()?.enabled === true);
  readonly installing = computed(() => this.enabled() && this.state()?.runtime.status === 'installing');
  readonly ready = computed(() => this.enabled() && this.state()?.runtime.status === 'ready');
  readonly ownInstalling = computed(() => this.own()?.enabled === true && this.own()?.runtime.status === 'installing');

  async load(): Promise<void> {
    try {
      this.state.set(await unwrap(mobileDevicesStateState({ client: this.api.client })));
      this.error.set(undefined);
    } catch (error) {
      if (this.guest) this.state.set(undefined);
      else this.error.set(errorMessage(error));
    }
  }

  async loadOwn(): Promise<void> {
    try {
      this.own.set(await unwrap(mobileDevicesStateState({ client: this.entry.client })));
      this.ownError.set(undefined);
    } catch (error) {
      this.ownError.set(errorMessage(error));
    }
  }

  async set(change: SetMobileDevices): Promise<void> {
    this.busy.set(true);
    try {
      this.own.set(await unwrap(mobileDevicesStateSet({ client: this.entry.client, body: change })));
      this.ownError.set(undefined);
      if (!this.enabled()) this.devices.set([]);
    } catch (error) {
      this.ownError.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

  async loadDevices(): Promise<boolean> {
    if (!this.ready()) return false;
    this.listing.set(true);
    try {
      this.devices.set(await unwrap(mobileDevicesList({ client: this.api.client })));
      this.error.set(undefined);
      return true;
    } catch (error) {
      this.error.set(errorMessage(error));
      return false;
    } finally {
      this.listing.set(false);
    }
  }
}
