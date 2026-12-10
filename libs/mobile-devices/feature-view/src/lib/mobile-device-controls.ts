import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { PkIconButton, PkSegmented, PkSlider, type PkIconName, type PkSegmentOption } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { MobileDeviceSession } from '@pi-kit/mobile-devices/data';
import { MOBILE_DEVICE_FLAT_ANGLE } from '@pi-kit/protocol';

@Component({
  selector: 'pk-mobile-device-controls',
  imports: [PkIconButton, PkSegmented, PkSlider, TranslocoPipe],
  template: `
    @if (hinged() && hingeOpen()) {
      <div
        class="devices-pill devices-hinge"
        role="group"
        data-testid="mobile-device-hinge-panel"
        [attr.aria-label]="'mobileDevices.view.opening' | transloco"
        (keydown.escape)="hingeOpen.set(false)"
      >
        <pk-icon-button
          icon="device-folded"
          shape="circle"
          testId="mobile-device-posture-closed"
          [label]="'mobileDevices.view.folded' | transloco"
          [disabled]="hingeLocked()"
          (click)="session.bend(shut)"
        />
        <pk-slider
          testId="mobile-device-hinge"
          [label]="'mobileDevices.view.opening' | transloco"
          [value]="openingPercent()"
          [disabled]="hingeLocked()"
          (valueChange)="widen($event)"
        />
        <pk-icon-button
          icon="device-unfolded"
          shape="circle"
          testId="mobile-device-posture-open"
          [label]="'mobileDevices.view.unfolded' | transloco"
          [disabled]="hingeLocked()"
          (click)="session.bend(flat)"
        />
        <span class="devices-hinge-value" data-testid="mobile-device-hinge-value">{{ openingPercent() }} %</span>
      </div>
    }
    <div
      class="devices-pill"
      role="toolbar"
      data-testid="mobile-device-controls"
      [attr.aria-label]="'mobileDevices.view.controls' | transloco"
    >
      <pk-icon-button
        icon="home"
        shape="circle"
        [label]="'mobileDevices.view.home' | transloco"
        [disabled]="session.locked()"
        (click)="session.send({ kind: 'button', name: 'home' })"
      />
      <pk-icon-button
        icon="lock"
        shape="circle"
        [label]="'mobileDevices.view.lock' | transloco"
        [disabled]="session.locked()"
        (click)="session.send({ kind: 'button', name: 'lock' })"
      />
      @if (rotatable()) {
        <span class="devices-rule"></span>
        <pk-icon-button
          icon="rotate-left"
          shape="circle"
          testId="mobile-device-rotate-left"
          [label]="'mobileDevices.view.rotateLeft' | transloco"
          [disabled]="session.locked()"
          (click)="session.rotate('counterclockwise')"
        />
        <pk-icon-button
          icon="rotate-right"
          shape="circle"
          testId="mobile-device-rotate-right"
          [label]="'mobileDevices.view.rotateRight' | transloco"
          [disabled]="session.locked()"
          (click)="session.rotate('clockwise')"
        />
      }
      @if (hinged()) {
        <span class="devices-rule"></span>
        <pk-icon-button
          shape="circle"
          testId="mobile-device-hinge-toggle"
          [icon]="poseIcon()"
          [label]="'mobileDevices.view.opening' | transloco"
          [tip]="('mobileDevices.view.opening' | transloco) + ' · ' + openingPercent() + ' %'"
          [active]="hingeOpen()"
          [expanded]="hingeOpen()"
          [disabled]="session.locked()"
          (click)="hingeOpen.set(!hingeOpen())"
        />
      } @else if (postureOptions().length > 1) {
        <span class="devices-rule"></span>
        <pk-segmented
          size="sm"
          data-testid="mobile-device-postures"
          [label]="'mobileDevices.view.fold' | transloco"
          [options]="postureOptions()"
          [value]="session.pendingPosture() ?? session.postures().current ?? undefined"
          (valueChange)="$event && session.fold($event)"
        />
      }
      <span class="devices-rule"></span>
      <pk-icon-button
        icon="stop"
        shape="circle"
        testId="mobile-device-stop"
        [label]="'mobileDevices.view.stop' | transloco"
        [tip]="'mobileDevices.view.stopHint' | transloco"
        (click)="stopped.emit()"
      />
    </div>
  `,
  styles: `
    :host {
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
  `,
})
export class MobileDeviceControls {
  readonly rotatable = input(false);
  readonly stopped = output<void>();
  protected readonly session = inject(MobileDeviceSession);
  protected readonly shut = 0;
  protected readonly flat = MOBILE_DEVICE_FLAT_ANGLE;
  protected readonly hingeOpen = signal(false);
  protected readonly hinged = computed(() => this.session.postures().angle !== null);
  protected readonly hingeLocked = computed(() => this.session.locked() || this.session.pendingPosture() !== undefined);
  private readonly angle = computed(() => this.session.pendingAngle() ?? this.session.postures().angle ?? this.shut);
  protected readonly openingPercent = computed(() => Math.round((this.angle() / this.flat) * 100));
  protected readonly poseIcon = computed<PkIconName>(() => {
    if (this.angle() <= this.shut) return 'device-folded';
    return this.angle() >= this.flat ? 'device-unfolded' : 'device-half-open';
  });
  protected readonly postureOptions = computed<PkSegmentOption[]>(() => {
    const disabled = this.hingeLocked() || this.session.pendingAngle() !== undefined;
    return this.session.postures().postures.map((posture) => ({
      value: posture.id,
      label: posture.label,
      disabled,
      testId: `mobile-device-posture-${posture.id}`,
    }));
  });

  constructor() {
    effect(() => {
      if (!this.hinged()) this.hingeOpen.set(false);
    });
  }

  protected widen(percent: number): void {
    this.session.bend(Math.round((percent / 100) * this.flat));
  }
}
