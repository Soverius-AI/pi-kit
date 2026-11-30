import { Component, OnDestroy, OnInit, computed, inject } from '@angular/core';
import { TranslocoPipe } from '@pi-kit/i18n';
import { MobileDevicesStore } from '@pi-kit/mobile-devices/api';
import type { MobileDevicesRequirement } from '@pi-kit/protocol';
import { PkSetting } from '@pi-kit/settings/api';
import { SettingsStore } from '@pi-kit/settings/data';

@Component({
  selector: 'pk-mobile-devices-section',
  imports: [PkSetting, TranslocoPipe],
  template: `
    <div class="flex flex-col gap-5" data-testid="section-mobile-devices">
      @if (devices.ownError(); as error) {
        <div role="alert" class="alert alert-soft alert-error text-sm">
          <span>{{ error }}</span>
        </div>
      }
      @if (devices.own(); as s) {
        @if (!s.installed) {
          <div role="status" class="alert alert-soft alert-warning text-sm" data-testid="mobile-devices-not-installed">
            <span>{{ 'mobileDevices.settings.notInstalled' | transloco }}</span>
          </div>
        }
        @if (s.installed && !hostable() && !s.enabled) {
          <div role="status" class="alert alert-soft alert-info text-sm" data-testid="mobile-devices-cannot-host">
            <span>{{ 'mobileDevices.settings.cannotHost' | transloco }}</span>
          </div>
        }
        @if (settings.shows('mobile-devices', 'mobile-devices-share')) {
          <section class="pk-group" [attr.aria-label]="'mobileDevices.settings.title' | transloco">
            <header>
              <div>
                <h4>{{ 'mobileDevices.settings.title' | transloco }}</h4>
                <p>{{ 'mobileDevices.settings.download' | transloco }}</p>
              </div>
            </header>
            <div pkSetting="mobile-devices">
              <span
                chips
                class="chip"
                [class.ok]="s.enabled && s.runtime.status === 'ready'"
                [class.off]="!s.enabled"
                [class.err]="s.enabled && s.runtime.status === 'failed'"
                data-testid="mobile-devices-state"
                >{{ status() | transloco: { value1: s.runtime.done, value2: s.runtime.total } }}</span
              >
              <input
                type="checkbox"
                class="toggle toggle-primary"
                data-testid="mobile-devices-toggle"
                aria-labelledby="lbl-mobile-devices"
                aria-describedby="hint-mobile-devices"
                [checked]="s.enabled"
                [disabled]="devices.busy() || !s.installed || (!s.enabled && !hostable())"
                (change)="devices.set({ enabled: $any($event.target).checked })"
              />
              @if (s.enabled && s.runtime.status === 'failed') {
                <div sub class="mt-2 t-sm text-error" role="alert" data-testid="mobile-devices-runtime-error">
                  {{ s.runtime.error }}
                </div>
              }
            </div>
            @if (s.enabled) {
              <div pkSetting="mobile-devices-share">
                <input
                  type="checkbox"
                  class="toggle toggle-primary"
                  data-testid="mobile-devices-share"
                  aria-labelledby="lbl-mobile-devices-share"
                  aria-describedby="hint-mobile-devices-share"
                  [checked]="s.shareWithPeers"
                  [disabled]="devices.busy()"
                  (change)="devices.set({ shareWithPeers: $any($event.target).checked })"
                />
              </div>
            }
          </section>
        }
        @if (s.installed && settings.shows('mobile-devices-platforms')) {
          <section
            class="pk-group"
            [attr.aria-label]="'mobileDevices.settings.platforms' | transloco"
            data-testid="mobile-devices-platforms"
          >
            <header>
              <div>
                <h4>{{ 'mobileDevices.settings.platforms' | transloco }}</h4>
                <p>{{ 'mobileDevices.settings.platformsHint' | transloco }}</p>
              </div>
            </header>
            @for (row of platforms(); track row.id) {
              <div class="row" [attr.data-testid]="'mobile-devices-' + row.id">
                <div class="min-w-0 flex-1">
                  <div>{{ row.name | transloco }}</div>
                  @if (row.missing.length > 0) {
                    <div class="sub">
                      @for (requirement of row.missing; track requirement) {
                        <span>{{ 'mobileDevices.settings.needs.' + requirement | transloco }} </span>
                      }
                    </div>
                  }
                </div>
                <span class="chip" [class.ok]="row.supported" [class.off]="!row.supported">{{
                  (row.supported ? 'mobileDevices.settings.available' : 'mobileDevices.settings.unavailable')
                    | transloco
                }}</span>
              </div>
            }
          </section>
        }
      } @else if (!devices.ownError()) {
        <p class="t-sm">{{ 'mobileDevices.settings.asking' | transloco }}</p>
      }
    </div>
  `,
})
export class MobileDevicesSection implements OnInit, OnDestroy {
  private static readonly POLL_MS = 1000;
  protected readonly devices = inject(MobileDevicesStore);
  protected readonly settings = inject(SettingsStore);
  private poll: ReturnType<typeof setInterval> | undefined;
  protected readonly status = computed(() => {
    const state = this.devices.own();
    if (!state?.enabled) return 'mobileDevices.settings.off';
    if (state.runtime.status === 'ready') return 'mobileDevices.settings.on';
    if (state.runtime.status === 'failed') return 'mobileDevices.settings.failed';
    return 'mobileDevices.settings.installing';
  });
  protected readonly hostable = computed(() => {
    const support = this.devices.own()?.support;
    return support?.ios.supported === true || support?.android.supported === true;
  });
  protected readonly platforms = computed(() => {
    const support = this.devices.own()?.support;
    const row = (
      id: 'ios' | 'android',
      name: string,
    ): { id: string; name: string; supported: boolean; missing: MobileDevicesRequirement[] } => ({
      id,
      name,
      supported: support?.[id].supported === true,
      missing: support?.[id].missing ?? [],
    });
    return [row('ios', 'mobileDevices.settings.ios'), row('android', 'mobileDevices.settings.android')];
  });

  ngOnInit(): void {
    void this.devices.loadOwn();
    this.poll = setInterval(() => {
      if (this.devices.ownInstalling()) void this.devices.loadOwn();
    }, MobileDevicesSection.POLL_MS);
  }

  ngOnDestroy(): void {
    clearInterval(this.poll);
  }
}
