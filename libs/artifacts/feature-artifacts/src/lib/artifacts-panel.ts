import { Language } from '@pi-kit/i18n';
import { TranslocoPipe } from '@pi-kit/i18n';
import { NgComponentOutlet } from '@angular/common';
import {
  Component,
  ElementRef,
  NgZone,
  type Type,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ARTIFACT_VIEWS, BrowserStore } from '@pi-kit/artifacts/data';
import { PkIcon, PkSegmented, PkTip, type PkSegmentOption } from '@pi-kit/design-system';
import { UiStore } from '@pi-kit/data-access';
import { ThreadsStore } from '@pi-kit/threads/api';
import { BrowserTools } from './browser-tools';
import { IframePreviewPanel } from './iframe-preview-panel';

/**
 * The Artifacts panel: the browser the agent shares with the user. It draws the back, forward, reload and address toolbar over a
 * viewport and the `BrowserTools` footer, and in the desktop app places the native browser view over that viewport, moving it as the
 * panel resizes and hiding it while a dialog, the palette or a panel resize is in the way. The page state comes from `BrowserStore`.
 */
@Component({
  selector: 'pk-artifacts-panel',
  providers: [BrowserStore],
  imports: [BrowserTools, IframePreviewPanel, NgComponentOutlet, PkIcon, PkSegmented, PkTip, TranslocoPipe],
  host: {
    class: 'pk-panel',
    '[attr.aria-label]': "i18n.t('artifacts.artifactsPanel.artifacts')",
    '[class.expanded]': 'expanded()',
    '[hidden]': '!visible()',
  },
  template: `
    <div class="pk-bar gap-2">
      <span class="font-medium">{{ 'artifacts.artifactsPanel.artifacts' | transloco }}</span>
      @if (offered().length > 0) {
        <pk-segmented
          size="sm"
          data-testid="artifact-views"
          [iconsOnly]="!desktop"
          [label]="'artifacts.artifactsPanel.artifacts' | transloco"
          [options]="options()"
          [value]="current()?.id ?? browser"
          (valueChange)="viewId.set($event ?? browser)"
        />
      } @else {
        <span class="chip">{{
          (desktop ? 'artifacts.artifactsPanel.browser' : 'artifacts.preview.heading') | transloco
        }}</span>
      }
      <button
        type="button"
        class="btn btn-ghost btn-sm btn-square ml-auto"
        [attr.aria-pressed]="expanded()"
        [attr.aria-label]="
          (expanded() ? 'artifacts.artifactsPanel.shrink' : 'artifacts.artifactsPanel.expand') | transloco
        "
        [pkTip]="(expanded() ? 'artifacts.artifactsPanel.shrink' : 'artifacts.artifactsPanel.expand') | transloco"
        (click)="expanded.set(!expanded())"
      >
        <pk-icon [name]="expanded() ? 'minimize' : 'maximize'" />
      </button>
      <button
        type="button"
        class="btn btn-ghost btn-sm btn-square"
        [attr.aria-label]="
          (desktop ? 'artifacts.artifactsPanel.closeArtifacts' : 'artifacts.preview.backToChat') | transloco
        "
        [pkTip]="(desktop ? 'artifacts.artifactsPanel.closeArtifacts' : 'artifacts.preview.backToChat') | transloco"
        (click)="bus.closePanel()"
      >
        <pk-icon name="close" />
      </button>
    </div>
    @if (current()) {
      @if (component(); as loaded) {
        <ng-container *ngComponentOutlet="loaded; inputs: { visible: shown() }" />
      }
    } @else if (desktop) {
      <form class="browser-toolbar" (submit)="navigate($event)">
        <button
          type="button"
          class="btn btn-ghost btn-sm btn-square"
          [attr.aria-label]="'artifacts.artifactsPanel.browserBack' | transloco"
          [disabled]="!store.page()?.canGoBack || store.busy()"
          (click)="store.act({ action: 'back' })"
        >
          <pk-icon name="back" />
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-sm btn-square"
          [attr.aria-label]="'artifacts.artifactsPanel.browserForward' | transloco"
          [disabled]="!store.page()?.canGoForward || store.busy()"
          (click)="store.act({ action: 'forward' })"
        >
          <pk-icon name="forward" />
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-sm btn-square"
          [attr.aria-label]="'artifacts.artifactsPanel.reloadBrowser' | transloco"
          [disabled]="!store.page()?.open || store.busy()"
          (click)="store.act({ action: 'reload' })"
        >
          <pk-icon name="reload" />
        </button>
        <input
          class="input input-sm min-w-0 flex-1 mono"
          [attr.aria-label]="'artifacts.artifactsPanel.browserAddress' | transloco"
          [placeholder]="'artifacts.artifactsPanel.httpLocalhost3000' | transloco"
          [value]="address()"
          (input)="address.set($any($event.target).value)"
          [disabled]="!store.page()?.available"
        />
        <button
          type="submit"
          class="btn btn-sm"
          [disabled]="!address().trim() || store.busy() || !store.page()?.available"
        >
          {{ 'artifacts.artifactsPanel.go' | transloco }}
        </button>
      </form>
      @if (store.page()?.available) {
        <pk-browser-tools />
      }
      @if (store.error() || store.page()?.error; as error) {
        <p role="alert" class="text-error text-sm px-3 py-2">{{ error }}</p>
      }
      @if (store.page()?.loading || store.busy()) {
        <progress
          class="progress progress-primary h-0.5 w-full"
          [attr.aria-label]="'artifacts.artifactsPanel.browserLoading' | transloco"
        ></progress>
      }
      <div #viewport class="browser-viewport" data-testid="browser-viewport">
        @if (!store.threadId()) {
          <p>{{ 'artifacts.artifactsPanel.selectAChatToOpenItsBrowser' | transloco }}</p>
        } @else if (store.page()?.available === false || !desktop) {
          <p>{{ 'artifacts.artifactsPanel.theBrowserArtifactIsAvailableInThe' | transloco }}</p>
        } @else if (!store.page()?.open) {
          <div class="text-center max-w-sm p-6">
            <h2 class="font-medium mb-2">{{ 'artifacts.artifactsPanel.previewYourWebProject' | transloco }}</h2>
            <p>
              {{ 'artifacts.artifactsPanel.startItsDevelopmentServerThenEnterThe' | transloco }}
            </p>
          </div>
        } @else if (suspended()) {
          <p>{{ 'artifacts.artifactsPanel.browserHiddenWhileADialogIsOpen' | transloco }}</p>
        } @else if (resizing()) {
          <p>{{ 'artifacts.artifactsPanel.releaseToPreviewAtThisWidth' | transloco }}</p>
        }
      </div>
      <div class="browser-footer">
        <span class="truncate">{{
          store.page()?.title || ('artifacts.artifactsPanel.browserSharedWithThisChat' | transloco)
        }}</span>
        @if (store.page()?.open) {
          <button
            type="button"
            class="btn btn-ghost btn-xs shrink-0"
            [disabled]="store.busy()"
            (click)="store.act({ action: 'close' })"
          >
            {{ 'artifacts.artifactsPanel.closePage' | transloco }}
          </button>
        }
      </div>
    } @else {
      <pk-iframe-preview-panel [visible]="shown()" />
    }
    @if (!current()) {
      <label class="auto-open">
        <input
          type="checkbox"
          class="checkbox checkbox-xs"
          data-testid="preview-auto-open"
          [checked]="bus.previewAutoOpen() === 'always'"
          (change)="bus.setPreviewAutoOpen($any($event.target).checked ? 'always' : 'never')"
        />
        <span>{{ 'artifacts.preview.autoOpen' | transloco }}</span>
      </label>
    }
  `,
  styles: `
    :host {
      min-width: 0;
    }
    :host([hidden]) {
      display: none !important;
    }
    :host(.expanded) {
      position: fixed;
      inset: 0 0 var(--pk-status) 0;
      width: auto;
      z-index: 35;
    }
    .browser-toolbar {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 8px;
      background: var(--color-base-200);
      border-bottom: 1px solid var(--color-base-300);
    }
    .browser-viewport {
      flex: 1;
      min-height: 0;
      display: grid;
      place-items: center;
      overflow: hidden;
      color: var(--pk-muted);
    }
    .browser-footer {
      display: flex;
      align-items: center;
      gap: 8px;
      justify-content: space-between;
      min-height: 32px;
      padding: 4px 12px;
      font-size: 12px;
      color: var(--pk-muted);
      border-top: 1px solid var(--color-base-300);
    }
    .auto-open {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      font-size: 12px;
      color: var(--pk-muted);
      border-top: 1px solid var(--color-base-300);
      cursor: pointer;
    }
    .auto-open .checkbox {
      --radius-selector: 0.25rem;
    }
  `,
})
export class ArtifactsPanel {
  protected readonly i18n = inject(Language);
  readonly refreshMs = input(750);
  readonly visible = input(true);
  readonly suspended = input(false);
  readonly resizing = input(false);
  protected readonly store = inject(BrowserStore);
  protected readonly bus = inject(UiStore);
  protected readonly expanded = signal(false);
  protected readonly desktop = !!window.piKit?.setBrowserViewport;
  private readonly pageUrl = computed(() => this.store.page()?.url ?? '');
  protected readonly address = linkedSignal(() => this.pageUrl());
  private readonly views = inject(ARTIFACT_VIEWS, { optional: true }) ?? [];
  protected readonly browser = 'browser';
  protected readonly viewId = signal<string>(this.browser);
  protected readonly shown = computed(() => this.visible() && !this.suspended());
  protected readonly offered = computed(() => this.views.filter((candidate) => candidate.visible()));
  protected readonly current = computed(() => this.offered().find((candidate) => candidate.id === this.viewId()));
  protected readonly component = signal<Type<unknown> | undefined>(undefined);
  protected readonly options = computed<PkSegmentOption[]>(() => [
    { value: this.browser, label: this.i18n.t('artifacts.artifactsPanel.browser'), icon: 'browser' },
    ...this.offered().map((candidate) => ({
      value: candidate.id,
      label: this.i18n.t(candidate.label),
      ...(candidate.icon ? { icon: candidate.icon } : {}),
      testId: `artifact-view-${candidate.id}`,
    })),
  ]);
  private readonly showBrowser = computed(
    () => this.visible() && !this.current() && !!this.store.page()?.open && !this.suspended() && !this.resizing(),
  );
  private readonly threads = inject(ThreadsStore);
  private readonly zone = inject(NgZone);
  private readonly viewport = viewChild<ElementRef<HTMLDivElement>>('viewport');
  private readonly owner = crypto.randomUUID();

  constructor() {
    effect(() => {
      const current = this.current();
      this.component.set(undefined);
      if (!current) return;
      void current.load().then((loaded) => this.current() === current && this.component.set(loaded));
    });
    effect(() => {
      if (!this.desktop) return;
      const id = this.threads.selectedId() ?? undefined;
      const interval = this.refreshMs();
      untracked(() => this.zone.runOutsideAngular(() => this.store.watch(id, interval)));
    });
    effect((onCleanup) => {
      const bridge = window.piKit?.setBrowserViewport;
      const threadId = this.store.threadId();
      const element = this.viewport()?.nativeElement;
      const show = this.showBrowser();
      if (!bridge || !threadId || !element || !show) return;
      const position = (): void => {
        const { x, y, width, height } = element.getBoundingClientRect();
        void bridge({ owner: this.owner, threadId, bounds: { x, y, width, height } }).catch(() => undefined);
      };
      const resize = new ResizeObserver(position);
      resize.observe(element);
      const frame = requestAnimationFrame(position);
      window.addEventListener('resize', position);
      window.addEventListener('scroll', position, true);
      onCleanup(() => {
        resize.disconnect();
        cancelAnimationFrame(frame);
        window.removeEventListener('resize', position);
        window.removeEventListener('scroll', position, true);
        void bridge({ owner: this.owner, threadId, bounds: null }).catch(() => undefined);
      });
    });
  }

  protected navigate(event: Event): void {
    event.preventDefault();
    void this.store.act({ action: 'navigate', url: this.address().trim() });
  }
}
