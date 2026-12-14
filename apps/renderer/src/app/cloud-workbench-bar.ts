import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  afterNextRender,
  inject,
  input,
  output,
  viewChild,
  effect,
  DestroyRef,
} from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { EnvironmentsStore, usesThreadDrawer } from '@pi-kit/data-access';
import { PkIcon } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { MachineDirectory } from '@pi-kit/threads/api';

/** One persistent sidebar. The conversation belongs to a host-scoped browser frame or a desktop view. */
@Component({
  selector: 'pk-cloud-workbench-bar',
  imports: [PkIcon, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header>
      <label
        for="t-threads"
        class="btn btn-ghost btn-sm btn-square pk-only-sm"
        [attr.aria-label]="'shell.app.threads' | transloco"
        ><pk-icon name="sidebar" size="18"
      /></label>
      <button
        class="btn btn-ghost btn-sm btn-square pk-only-wide"
        type="button"
        [attr.aria-label]="sidebarLabel()"
        [title]="sidebarLabel()"
        (click)="toggleSidebar.emit()"
      >
        <pk-icon name="sidebar" size="18" />
      </button>
      <pk-icon name="monitor" size="16" />
      <strong class="truncate" data-testid="cloud-active">{{ machine().name }}</strong>
      <span class="team truncate text-muted">{{ machine().teamName }}</span>
      <button
        type="button"
        class="btn btn-ghost btn-sm ml-auto min-w-0"
        data-testid="cloud-return"
        (click)="directory.back()"
      >
        <pk-icon name="back" size="16" />
        <span class="truncate">{{
          'environments.projects.backToEntry'
            | transloco
              : {
                  name:
                    (env.context.remote ? env.ownerName() : directory.entryName() || env.ownerName()) ||
                    ('environments.switch.thisComputer' | transloco),
                }
        }}</span>
      </button>
    </header>
    <div #viewport class="flex items-center justify-center gap-2 min-h-0 text-muted">
      @if (directory.browser || machine().peer) {
        <iframe
          #pane
          data-testid="cloud-thread-pane"
          [src]="source()"
          [title]="machine().name"
          (load)="checkPane(pane)"
        ></iframe>
      } @else if (!suspended()) {
        <span class="loading loading-spinner loading-sm"></span>
        {{ 'settings.remoteAccessSection.cloudLink.connecting' | transloco }}
      }
    </div>
  `,
  styles: `
    :host {
      grid-column: 2/-1;
      grid-row: 1/-1;
      display: grid;
      grid-template-rows: 40px minmax(0, 1fr);
      min-width: 0;
      background: var(--pk-desk);
      font-size: 13px;
    }
    header {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      padding-inline: 8px;
      border-bottom: 1px solid var(--color-base-300);
    }
    iframe {
      display: block;
      width: 100%;
      height: 100%;
      border: 0;
    }
    .team {
      font-size: 12px;
    }
    @media (max-width: 650px) {
      .team {
        display: none;
      }
    }
  `,
})
export class CloudWorkbenchBar {
  readonly machine = input.required<{ peer?: true; host: string; name: string; teamName: string; thread?: string }>();
  readonly suspended = input.required<boolean>();
  readonly drawer = input.required<HTMLInputElement>();
  readonly sidebarLabel = input.required<string>();
  readonly toggleSidebar = output<void>();
  protected readonly env = inject(EnvironmentsStore);
  protected readonly directory = inject(MachineDirectory);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly language = inject(Language);
  // Only the fragment changes between threads on one machine. The host URL fixes the
  // backend for that document, so switching machines cannot reuse another host's API.
  protected readonly source = computed(() => {
    const { host, thread, peer } = this.machine();
    const url = new URL(peer ? '/peer-pane' : '/workbench/' + encodeURIComponent(host), location.href);
    if (peer) url.searchParams.set('peer', host);
    url.searchParams.set('pane', 'thread');
    url.searchParams.set('lang', this.language.code());
    if (thread) url.hash = new URLSearchParams({ thread }).toString();
    return this.sanitizer.bypassSecurityTrustResourceUrl(url.href);
  });
  protected checkPane(pane: HTMLIFrameElement): void {
    const doc = pane.contentDocument;
    if (doc?.URL === 'about:blank') return;
    if (this.machine().peer) {
      if (!doc?.querySelector('pk-root') || new URL(doc.URL).searchParams.get('peer') !== this.machine().host)
        this.directory.paneUnavailable();
      return;
    }
    if (doc?.querySelector('meta[name="pi-kit-cloud-host"]')?.getAttribute('content') !== this.machine().host)
      this.directory.paneUnavailable();
  }
  private readonly viewport = viewChild.required<ElementRef<HTMLElement>>('viewport');
  constructor() {
    effect(() => {
      this.machine();
      this.drawer().checked = false;
    });
    if (this.directory.browser) return;
    const destroy = inject(DestroyRef);
    const layout = () => {
      if (this.machine().peer) return;
      const { x, y, width, height } = this.viewport().nativeElement.getBoundingClientRect();
      const hidden =
        this.suspended() ||
        (this.drawer().checked && usesThreadDrawer()) ||
        !!document.querySelector('dialog[open], details.dropdown[open]:not(pk-thread-sidebar details)');
      void window.piKit?.setCloudViewport?.(this.machine().host, hidden ? null : { x, y, width, height });
    };
    effect(() => {
      this.suspended();
      this.machine();
      queueMicrotask(() => {
        if (!destroy.destroyed) layout();
      });
    });
    afterNextRender(() => {
      const drawer = this.drawer();
      const resize = new ResizeObserver(layout);
      resize.observe(this.viewport().nativeElement);
      const menus = new MutationObserver((records) => {
        if (
          records.some(
            (record) =>
              record.type === 'attributes' ||
              [...record.addedNodes, ...record.removedNodes].some((el) => el instanceof HTMLDialogElement),
          )
        )
          layout();
      });
      menus.observe(document.body, { attributes: true, childList: true, subtree: true, attributeFilter: ['open'] });
      drawer.addEventListener('change', layout);
      destroy.onDestroy(() => {
        resize.disconnect();
        menus.disconnect();
        drawer.removeEventListener('change', layout);
      });
    });
  }
}
