import { type Provider, effect, inject, untracked } from '@angular/core';
import { ARTIFACT_VIEWS, type ArtifactView } from '@pi-kit/artifacts/data';
import { UiStore } from '@pi-kit/data-access';
import { MobileDevicesStore } from '@pi-kit/mobile-devices/api';

export class MobileDevicesArtifactView {
  static provider(): Provider {
    return { provide: ARTIFACT_VIEWS, multi: true, useFactory: () => MobileDevicesArtifactView.create() };
  }

  private static create(): ArtifactView {
    const devices = inject(MobileDevicesStore);
    const ui = inject(UiStore);
    effect(() => {
      if (ui.panel() === 'artifacts') untracked(() => void devices.load());
    });
    void devices.load();
    return {
      id: 'mobile-devices',
      label: 'mobileDevices.view.title',
      icon: 'settings-mobile-devices',
      visible: devices.enabled,
      load: () => import('@pi-kit/mobile-devices/feature-view').then((loaded) => loaded.MobileDevicesView),
    };
  }
}
