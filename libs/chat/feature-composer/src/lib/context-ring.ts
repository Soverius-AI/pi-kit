import { TranslocoPipe } from '@pi-kit/i18n';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { CdkConnectedOverlay, CdkOverlayOrigin, type ConnectedPosition } from '@angular/cdk/overlay';
import { formatCost } from '@pi-kit/ui';
import { ChatStore, ChatTree, UsageStore } from '@pi-kit/chat/data';
import { PkIcon, PkSafeOverlay } from '@pi-kit/design-system';

/**
 * The context ring of the composer toolbar (doc/docs/design-system.md, "Composer"): a 32px disc with a 20px gauge that is muted below 70 %, warning
 * from 70 % and error from 90 %. Clicking it opens the usage popover (the fill, where pi compacts, cost by model, cache hit, and links to the
 * usage dialog and "Compact now"); `UsageStore` has the popover's state, `ChatStore.meter` the numbers of the ring. It keeps the old meter
 * bar's test id (`context-meter`) and its `data-level`, which the e2e tests read.
 */
@Component({
  styleUrl: './context-ring.css',
  imports: [TranslocoPipe, PkIcon, PkSafeOverlay, CdkConnectedOverlay, CdkOverlayOrigin],
  selector: 'pk-context-ring',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'relative inline-flex',
    '(document:click)': 'onDocumentClick($event)',
    '(keydown.escape)': 'onEscape($event)',
  },
  template: `
    @let m = chat.meter();
    <button
      #trigger
      cdkOverlayOrigin
      #origin="cdkOverlayOrigin"
      type="button"
      class="pk-ring"
      data-testid="context-meter"
      aria-haspopup="dialog"
      [attr.aria-expanded]="usage.open()"
      [attr.data-level]="m?.level ?? 'ok'"
      [attr.aria-label]="m?.aria ?? ('chat.contextRing.contextSizeUnknownOpensUsage' | transloco)"
      [disabled]="!chat.threadId()"
      [title]="
        m
          ? m.aria.replace(' Opens usage.', '') +
            ('chat.contextRing.countsTheSystemPromptToolDefinitionsSkills' | transloco)
          : ('chat.contextRing.theContextWindowIsNotKnownYet' | transloco)
      "
      (click)="usage.toggle()"
    >
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <circle class="disc" cx="10" cy="10" r="10" />
        <circle class="track" cx="10" cy="10" r="6.25" />
        <circle
          class="arc"
          cx="10"
          cy="10"
          r="6.25"
          pathLength="100"
          [attr.stroke-dasharray]="(m?.percent ?? 0) + ' 100'"
        />
      </svg>
      <span class="sr">{{ m?.text ?? ('chat.contextRing.contextSizeUnknown' | transloco) }}</span>
    </button>
    @if (m) {
      <ng-template
        cdkConnectedOverlay
        [cdkConnectedOverlayOrigin]="origin"
        [cdkConnectedOverlayOpen]="usage.open()"
        [cdkConnectedOverlayPositions]="positions"
        [cdkConnectedOverlayViewportMargin]="16"
        [cdkConnectedOverlayPush]="true"
        [cdkConnectedOverlayHasBackdrop]="true"
        [cdkConnectedOverlayDisableClose]="true"
        cdkConnectedOverlayPanelClass="pk-composer-overlay"
        cdkConnectedOverlayBackdropClass="cdk-overlay-transparent-backdrop"
        (backdropClick)="usage.close()"
        (overlayKeydown)="$event.key === 'Escape' && onEscape($event)"
        (detach)="usage.close()"
      >
        <div
          #popup
          pkSafeOverlay
          class="pk-usage-pop"
          role="dialog"
          [attr.aria-label]="'chat.contextRing.contextWindow' | transloco"
          data-testid="usage-popover"
        >
          <div class="hd">
            <b>{{ m.headline }}</b>
            <span class="muted">{{ m.tokens }}</span>
          </div>
          <div class="bar">
            <span class="fill" [style.width.%]="m.percent"></span>
            @if (m.tick !== undefined) {
              <span
                class="tick"
                [style.left.%]="m.tick"
                [title]="('chat.contextRing.piCompactsAt' | transloco) + m.compactsAt"
              ></span>
            }
          </div>
          <dl class="kv">
            <dt>{{ 'chat.contextRing.compactsAt' | transloco }}</dt>
            <dd>{{ m.compactsAt ?? ('chat.contextRing.autoCompactionIsOff' | transloco) }}</dd>
            <dt>{{ 'chat.contextRing.thisThread' | transloco }}</dt>
            <dd>
              {{ cost(chat.totalCost()) }}, {{ chat.totalTurns() }}
              {{
                chat.totalTurns() === 1 ? ('chat.contextRing.turn' | transloco) : ('chat.contextRing.turns' | transloco)
              }}
            </dd>
            @for (row of usage.models(); track row.key) {
              <dt class="sub">{{ row.model }}</dt>
              <dd>{{ row.free ? ('chat.contextRing.free' | transloco) : cost(row.cost) }}</dd>
            }
            <dt>{{ 'chat.contextRing.cacheHit' | transloco }}</dt>
            <dd>{{ usage.cacheHit() ?? (usage.loading() ? '…' : ('chat.contextRing.noneYet' | transloco)) }}</dd>
          </dl>
          @if (m.tick !== undefined) {
            @let custom = chat.stats()?.compactionPercent;
            @let threshold = draft() ?? custom ?? rounded(m.tick);
            <div class="threshold">
              <div class="threshold-heading">
                <label for="thread-compaction">{{ 'chat.contextRing.threadThreshold' | transloco }}</label>
                @if (custom !== undefined) {
                  <button
                    type="button"
                    class="reset"
                    data-testid="compaction-default"
                    [disabled]="usage.saving()"
                    (click)="save(null)"
                  >
                    {{ 'chat.contextRing.useDefault' | transloco }}
                  </button>
                }
              </div>
              <div class="threshold-controls">
                <input
                  #slider
                  type="range"
                  min="1"
                  max="99"
                  step="1"
                  [value]="threshold"
                  [attr.aria-label]="'chat.contextRing.threadThreshold' | transloco"
                  [attr.aria-valuetext]="threshold + '%'"
                  [disabled]="usage.saving()"
                  (input)="draft.set(slider.valueAsNumber)"
                  (change)="save(slider.valueAsNumber)"
                />
                <div class="percentage" dir="ltr">
                  <input
                    #field
                    id="thread-compaction"
                    data-testid="compaction-percent"
                    type="number"
                    inputmode="numeric"
                    min="1"
                    max="99"
                    required
                    [value]="threshold"
                    [readOnly]="usage.saving()"
                    (keydown.enter)="$event.preventDefault(); field.blur()"
                    (change)="edit(field, threshold)"
                  />
                  <span>%</span>
                </div>
              </div>
            </div>
          }
          <div class="usage-actions">
            <button type="button" data-testid="usage-by-turn" (click)="usage.openDialog()">
              <pk-icon name="clock" size="16" />
              {{ 'chat.contextRing.usageByTurn' | transloco }}
              <pk-icon class="next" name="chevron-right" size="14" />
            </button>
            <button type="button" data-testid="inspect-context" (click)="inspect()">
              <pk-icon name="inspect" size="16" />
              {{ 'chat.contextRing.inspectContext' | transloco }}
              <pk-icon class="next" name="chevron-right" size="14" />
            </button>
            <button
              type="button"
              class="compact"
              data-testid="compact-now"
              [disabled]="chat.running()"
              [title]="
                chat.running()
                  ? ('chat.contextRing.piCanCompactBetweenTurnsNotDuring' | transloco)
                  : ('chat.contextRing.summariseTheOlderPartOfTheConversation' | transloco)
              "
              (click)="usage.compactNow()"
            >
              <pk-icon name="minimize" size="16" />
              {{ 'chat.contextRing.compactNow' | transloco }}
            </button>
          </div>
        </div>
      </ng-template>
    }
  `,
})
export class ContextRing {
  protected readonly chat = inject(ChatStore);
  protected readonly usage = inject(UsageStore);
  private readonly tree = inject(ChatTree);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly popup = viewChild<ElementRef<HTMLElement>>('popup');
  private readonly trigger = viewChild<ElementRef<HTMLButtonElement>>('trigger');
  protected readonly positions: ConnectedPosition[] = [
    { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -8 },
    { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 8 },
  ];

  /** "Inspect the context": the Session panel's inspector, with the popover closed. */
  protected inspect(): void {
    this.usage.close();
    this.tree.showContext();
  }
  protected readonly cost = formatCost;
  protected readonly draft = signal<number | undefined>(undefined);
  protected readonly rounded = (percent: number): number => Math.max(1, Math.min(99, Math.round(percent)));

  protected edit(field: HTMLInputElement, threshold: number): void {
    if (field.validity.valid) void this.save(field.valueAsNumber);
    else field.valueAsNumber = threshold;
  }

  protected async save(percent: number | null): Promise<void> {
    this.draft.set(percent ?? undefined);
    await this.usage.setCompaction(percent);
    this.draft.set(undefined);
  }

  constructor() {
    // Another thread: an open popover closes (it would otherwise open again on coming back to the thread it was opened for).
    effect(() => {
      this.chat.threadId();
      this.draft.set(undefined);
      untracked(() => this.usage.close());
    });
  }

  protected onDocumentClick(event: Event): void {
    if (
      this.usage.open() &&
      !this.host.nativeElement.contains(event.target as Node) &&
      !this.popup()?.nativeElement.contains(event.target as Node)
    )
      this.usage.close();
  }

  protected onEscape(event: Event): void {
    if (!this.usage.open()) return;
    // The shell stops a run on Esc unless something else took the key.
    event.preventDefault();
    this.usage.close();
    queueMicrotask(() => this.trigger()?.nativeElement.focus({ preventScroll: true }));
  }
}
