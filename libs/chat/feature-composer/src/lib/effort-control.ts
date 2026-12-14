import { CdkConnectedOverlay, CdkOverlayOrigin, type ConnectedPosition } from '@angular/cdk/overlay';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { FlaskIcon, effortFlask } from '@pi-kit/chat/ui';
import { EffortPanel } from '@pi-kit/chat/ui/effort';
import { PkIcon, PkSafeOverlay, PkTip } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';

type Placement = 'header' | 'composer' | 'acp';

export function effortPositions(placement: Placement, edge: 'start' | 'end'): ConnectedPosition[] {
  const above: ConnectedPosition = { originX: edge, overlayX: edge, originY: 'top', overlayY: 'bottom', offsetY: -8 };
  const below: ConnectedPosition = { originX: edge, overlayX: edge, originY: 'bottom', overlayY: 'top', offsetY: 8 };
  return placement === 'header' ? [below, above] : [above, below];
}

/** Both Pi and ACP supply the available stops and own how a selection is applied. */
@Component({
  selector: 'pk-effort-control',
  imports: [FlaskIcon, EffortPanel, CdkOverlayOrigin, CdkConnectedOverlay, PkSafeOverlay, PkTip, TranslocoPipe, PkIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './effort-control.css',
  host: { '[class.header]': "placement()==='header'", '[class.acp]': "placement()==='acp'" },
  template: `
    @let label = labels()?.get(level()) ?? ('common.effortValue.' + level() | transloco);
    <button
      #trigger
      type="button"
      class="effort-control"
      cdkOverlayOrigin
      #origin="cdkOverlayOrigin"
      [pkTip]="titleText()"
      [disabled]="disabled()"
      [attr.data-testid]="placement() + '-effort-control'"
      [attr.aria-label]="('chat.modelPicker.thinkingEffort' | transloco) + label"
      aria-haspopup="dialog"
      [attr.aria-expanded]="open()"
      (click)="open() ? close(trigger) : opened.emit()"
    >
      <pk-flask [level]="flask()" />
      <span class="effort-value">{{ label }}</span>
      @if (placement() === 'header') {
        <pk-icon name="chevron-down" size="14" />
      }
    </button>
    <ng-template
      cdkConnectedOverlay
      [cdkConnectedOverlayOrigin]="origin"
      [cdkConnectedOverlayOpen]="open()"
      [cdkConnectedOverlayPositions]="positions()"
      [cdkConnectedOverlayViewportMargin]="8"
      [cdkConnectedOverlayPush]="true"
      [cdkConnectedOverlayHasBackdrop]="true"
      [cdkConnectedOverlayDisableClose]="true"
      cdkConnectedOverlayBackdropClass="cdk-overlay-transparent-backdrop"
      (backdropClick)="closed.emit()"
      (overlayKeydown)="onKey($event, trigger)"
      (detach)="closed.emit()"
    >
      <div pkSafeOverlay>
        @defer (on immediate) {
          <pk-effort-panel
            [levels]="levels()"
            [labels]="labels()"
            [level]="level()"
            [adjustable]="adjustable() && !disabled()"
            [unavailable]="titleText()"
            [testId]="placement() + '-effort-slider'"
            (preview)="preview.emit($event)"
            (commit)="commit.emit()"
            (dismiss)="close(trigger)"
          />
        }
      </div>
    </ng-template>
  `,
})
export class EffortControl {
  readonly placement = input.required<Placement>();
  readonly levels = input.required<readonly string[]>();
  readonly level = input.required<string>();
  readonly labels = input<ReadonlyMap<string, string>>();
  readonly titleText = input.required<string>();
  readonly open = input.required<boolean>();
  readonly disabled = input(false);
  readonly adjustable = input(true);
  readonly opened = output<void>();
  readonly closed = output<void>();
  readonly preview = output<number>();
  readonly commit = output<void>();
  protected readonly flask = computed(() => effortFlask(this.level(), this.labels()?.get(this.level())));
  protected readonly positions = computed(() =>
    effortPositions(this.placement(), this.placement() === 'acp' ? 'start' : 'end'),
  );
  protected close(trigger: HTMLButtonElement) {
    this.closed.emit();
    queueMicrotask(() => trigger.focus());
  }
  protected onKey(event: KeyboardEvent, trigger: HTMLButtonElement) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    this.close(trigger);
  }
}
