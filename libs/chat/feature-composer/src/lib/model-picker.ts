import { CdkTrapFocus } from '@angular/cdk/a11y';
import { Language } from '@pi-kit/i18n';
import { TranslocoPipe } from '@pi-kit/i18n';
import { NgTemplateOutlet } from '@angular/common';
import { CdkConnectedOverlay, type ConnectedPosition } from '@angular/cdk/overlay';
import {
  Component,
  ElementRef,
  NgZone,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ChatStore } from '@pi-kit/chat/data';
import { EffortControl, effortPositions } from './effort-control';
import { ModelPanel } from '@pi-kit/ui';
import { PkSelectTrigger } from '@pi-kit/design-system';
import { effortTip } from '@pi-kit/chat/util';
import { ProviderUsageStore, UiStore } from '@pi-kit/data-access';
import type { ModelInfo } from '@pi-kit/protocol';

/** Independent model and effort popovers; slider stops come from the active model. */
@Component({
  selector: 'pk-model-picker',
  imports: [
    EffortControl,
    ModelPanel,
    NgTemplateOutlet,
    CdkTrapFocus,
    CdkConnectedOverlay,
    TranslocoPipe,
    PkSelectTrigger,
  ],
  host: {
    '[class]': 'placement() === "composer" ? "contents" : "relative block"',
    '(document:click)': 'onDocumentClick($event)',
    '(keydown.escape)': 'onEscape($event)',
    '(window:focus)': 'refreshUsage()',
  },
  template: `
    @if (placement() === 'composer') {
      <div class="pk-chip">
        <button
          pkSelectTrigger
          class="btn btn-ghost btn-sm"
          aria-haspopup="dialog"
          [attr.aria-expanded]="open()"
          [attr.aria-label]="'chat.modelPicker.model' | transloco"
          [title]="'chat.modelPicker.modelMSwitchesToTheNextPinned' | transloco"
          #modelTrigger
          data-testid="model-chip"
          (click)="toggle()"
        >
          <span leading class="dot" aria-hidden="true"></span>
          <span class="mono">{{ session.model()?.id ?? ('chat.modelPicker.noModel' | transloco) }}</span>
        </button>
      </div>
      <ng-container *ngTemplateOutlet="effortControl" />
    } @else if (session.stats(); as stats) {
      <button
        pkSelectTrigger
        class="btn btn-sm"
        [class.btn-ghost]="!open()"
        [class.btn-active]="open()"
        aria-haspopup="dialog"
        [attr.aria-expanded]="open()"
        [title]="'chat.modelPicker.modelForTheNextMessage' | transloco"
        #modelTrigger
        data-testid="header-model"
        (click)="toggle()"
      >
        <span leading class="w-2 h-2 rounded-full bg-primary" aria-hidden="true"></span>
        <span class="mono">{{ stats.model?.id ?? ('chat.modelPicker.noModel' | transloco) }}</span>
      </button>
      <ng-container *ngTemplateOutlet="effortControl" />
    }
    @if (modelTrigger(); as origin) {
      <ng-template
        cdkConnectedOverlay
        [cdkConnectedOverlayOrigin]="origin"
        [cdkConnectedOverlayOpen]="open()"
        [cdkConnectedOverlayPositions]="modelPositions()"
        [cdkConnectedOverlayViewportMargin]="16"
        [cdkConnectedOverlayPush]="true"
        [cdkConnectedOverlayHasBackdrop]="true"
        [cdkConnectedOverlayDisableClose]="true"
        cdkConnectedOverlayPanelClass="pk-model-overlay"
        cdkConnectedOverlayBackdropClass="cdk-overlay-transparent-backdrop"
        (backdropClick)="close(false)"
        (overlayKeydown)="$event.key === 'Escape' && onEscape($event)"
        (detach)="close(false)"
      >
        <div #modelPopup pkSafeOverlay cdkTrapFocus><ng-container *ngTemplateOutlet="panel" /></div>
      </ng-template>
    }
    <ng-template #effortControl>
      <pk-effort-control
        [placement]="placement()"
        [open]="effortOpen()"
        [titleText]="effortTitle()"
        [levels]="session.levels()"
        [level]="selectedEffort()"
        [adjustable]="effortAdjustable()"
        (opened)="showEffort()"
        (closed)="closeEffort()"
        (preview)="previewEffort($event)"
        (commit)="commitEffort()"
      />
    </ng-template>
    <ng-template #panel>
      <pk-model-panel
        [models]="models()"
        [providers]="session.modelProviders()"
        [pinned]="session.pinned()"
        [current]="session.model()"
        [usage]="usageStore.usage()"
        [error]="session.modelError()"
        [running]="session.running()"
        [placement]="placement() === 'composer' ? 'up' : 'down'"
        (pick)="choose($event)"
        (togglePin)="session.togglePinnedModel($event)"
        (manage)="manage()"
        (dismiss)="close()"
      />
    </ng-template>
  `,
  styles: `
    :host {
      align-items: center;
      gap: 8px;
    }
    :host(.relative) {
      display: flex;
      min-width: 0;
    }
    [data-testid='header-model'] {
      min-width: 0;
      flex-shrink: 1;
    }
  `,
})
export class ModelPicker {
  protected readonly i18n = inject(Language);
  readonly usageRefreshMs = input(60_000);
  readonly placement = input<'composer' | 'header'>('composer');

  protected readonly session = inject(ChatStore);
  protected readonly usageStore = inject(ProviderUsageStore);
  private readonly bus = inject(UiStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly zone = inject(NgZone);

  protected readonly open = signal(false);
  protected readonly modelTrigger = viewChild('modelTrigger', { read: ElementRef<HTMLButtonElement> });
  private readonly modelPopup = viewChild<ElementRef<HTMLElement>>('modelPopup');
  protected readonly modelPositions = computed<ConnectedPosition[]>(() => effortPositions(this.placement(), 'start'));
  private readonly effortOwner = computed(
    () => `${this.session.threadId()}/${this.session.model()?.provider}/${this.session.model()?.id}`,
  );
  protected readonly effortOpen = linkedSignal({ source: this.effortOwner, computation: () => false });
  // Equivalent stats/list refreshes do not reset an in-progress drag. A different thread, model, capability set or confirmed effort does.
  private readonly effortContext = computed(
    () =>
      `${this.session.threadId()}/${this.session.model()?.provider}/${this.session.model()?.id}:${this.session.levels().join(',')}:${this.session.effort()}`,
  );
  protected readonly selectedEffort = linkedSignal({
    source: this.effortContext,
    computation: () => this.session.effort(),
  });
  protected readonly effortAdjustable = computed(
    () => !!this.session.threadId() && !!this.session.modelInfo() && this.session.levels().length > 1,
  );
  protected readonly effortTitle = computed(() =>
    this.effortAdjustable()
      ? effortTip(this.i18n.t, this.selectedEffort())
      : `${this.session.model()?.id ?? this.i18n.t('chat.modelPicker.thisModel')} ${this.session.canThink() ? this.i18n.t('chat.modelPicker.hasNoAdjustableEffortLevels') : this.i18n.t('chat.modelPicker.doesNotThink')}`,
  );
  private effortChange = 0;
  private effortDraft = false;
  protected readonly models = computed(() => this.session.modelList()?.models ?? []);
  /** The providers worth asking for usage: a local server has an address, not a quota. */
  private readonly usageIds = computed(() =>
    this.session
      .modelProviders()
      .filter((p) => p.kind !== 'local')
      .map((p) => p.id),
  );

  constructor() {
    // Commands open the corresponding popover; requests from before this picker mounted are old news.
    let seen = this.bus.chipMenu()?.n ?? 0;
    effect(() => {
      const request = this.bus.chipMenu();
      if (!request || request.n <= seen) return;
      seen = request.n;
      if (untracked(() => this.placement()) !== 'composer') return;
      untracked(() => {
        if (request.menu === 'model') this.show();
        else this.showEffort();
      });
    });
    // While it is open the usage of the providers is asked for (the store does not ask twice inside half a minute) and then once a minute.
    effect((onCleanup) => {
      if (!this.open()) return;
      const ids = this.usageIds();
      untracked(() => void this.usageStore.refresh(ids));
      const interval = this.usageRefreshMs();
      const timer = this.zone.runOutsideAngular(() =>
        setInterval(() => void this.usageStore.refresh(ids, true), interval),
      );
      onCleanup(() => clearInterval(timer));
    });
  }

  protected toggle(): void {
    if (this.open()) this.close();
    else this.show();
  }

  protected async choose(model: ModelInfo): Promise<void> {
    this.close();
    await this.session.chooseModel(model);
  }

  protected previewEffort(index: number): void {
    const level = this.session.levels()[index];
    if (!this.effortAdjustable() || !level) return;
    this.effortChange++;
    this.effortDraft = true;
    this.selectedEffort.set(level);
  }

  protected async commitEffort(): Promise<void> {
    const level = this.selectedEffort();
    if (!this.effortAdjustable() || !this.session.levels().includes(level)) return;
    this.effortDraft = false;
    const version = ++this.effortChange;
    const context = this.effortContext();
    const saved = await this.session.setEffort(level);
    if (!saved && version === this.effortChange && context === this.effortContext())
      this.selectedEffort.set(this.session.effort());
  }

  protected closeEffort(): void {
    this.effortOpen.set(false);
    if (this.effortDraft) this.selectedEffort.set(this.session.effort());
    this.effortDraft = false;
  }

  protected showEffort(): void {
    if (!this.session.threadId()) return;
    this.open.set(false);
    this.effortOpen.set(true);
    void this.session.loadModels();
  }

  protected manage(): void {
    this.open.set(false);
    this.bus.openSettings('models');
  }

  protected close(restoreFocus = true): void {
    if (!this.open()) return;
    this.open.set(false);
    if (restoreFocus) this.bus.focusComposer();
  }

  protected refreshUsage(): void {
    if (this.open()) void this.usageStore.refresh(this.usageIds(), true);
  }

  protected onDocumentClick(event: Event): void {
    if (
      this.open() &&
      !this.host.nativeElement.contains(event.target as Node) &&
      !this.modelPopup()?.nativeElement.contains(event.target as Node)
    )
      this.open.set(false);
  }

  protected onEscape(event: Event): void {
    if (!this.open()) return;
    event.preventDefault();
    this.close();
  }

  private show(): void {
    if (!this.session.threadId()) return;
    this.closeEffort();
    this.open.set(true);
    void this.session.loadModels();
  }
}
