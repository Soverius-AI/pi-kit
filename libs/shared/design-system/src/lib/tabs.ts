import {
  ChangeDetectionStrategy,
  Component,
  Directive,
  ElementRef,
  afterRenderEffect,
  computed,
  contentChildren,
  forwardRef,
  inject,
  input,
  model,
  viewChildren,
} from '@angular/core';

/** Reveal restored and search-driven selections without moving focus out of the search field. */
@Directive({ selector: '[pkRevealTab]', host: { '(scroll)': 'updateEdges()' } })
export class PkRevealTab {
  readonly pkRevealTab = input.required<string | undefined>();
  private readonly list = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  constructor() {
    afterRenderEffect((onCleanup) => {
      this.pkRevealTab();
      const tab = this.list.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      const reveal = () => {
        if (tab && this.list.clientWidth) {
          const bounds = this.list.getBoundingClientRect();
          const item = tab.getBoundingClientRect();
          if (this.list.scrollWidth > this.list.clientWidth) {
            this.list.scrollLeft +=
              Math.min(0, item.left - bounds.left - 24) + Math.max(0, item.right - bounds.right + 24);
          }
          if (this.list.scrollHeight > this.list.clientHeight) {
            this.list.scrollTop += Math.min(0, item.top - bounds.top) + Math.max(0, item.bottom - bounds.bottom);
          }
        }
        this.updateEdges();
      };
      reveal();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(reveal);
      observer.observe(this.list);
      if (tab) observer.observe(tab);
      onCleanup(() => observer.disconnect());
    });
  }

  protected updateEdges(): void {
    const list = this.list;
    const max = list.scrollWidth - list.clientWidth;
    const left = getComputedStyle(list).direction === 'rtl' ? max + list.scrollLeft : list.scrollLeft;
    list.classList.toggle('pk-more-left', left > 1);
    list.classList.toggle('pk-more-right', left < max - 1);
  }
}

let nextTabsId = 0;

/** How the tab list is drawn: `segmented` (a pill track, the default) or `line` (an underline under the selected tab, for a page's own sections). */
export type PkTabsVariant = 'segmented' | 'line';

/** Segmented tabs with automatic keyboard activation. Project PkTabPanel children; their content
 * stays mounted so switching panels preserves form drafts and scroll positions. */
@Component({
  selector: 'pk-tabs',
  imports: [PkRevealTab],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'pk-tabs', '[class.pk-tabs-line]': "variant() === 'line'" },
  template: `
    <div class="pk-tab-list" role="tablist" [pkRevealTab]="selected()" [attr.aria-label]="label()">
      @for (panel of panels(); track panel.value()) {
        <button
          #tab
          type="button"
          role="tab"
          [id]="id + '-tab-' + panel.value()"
          [attr.aria-controls]="id + '-panel-' + panel.value()"
          [attr.aria-selected]="selected() === panel.value()"
          [tabIndex]="selected() === panel.value() ? 0 : -1"
          [disabled]="panel.disabled()"
          (click)="value.set(panel.value())"
          (keydown)="navigate($event, panel)"
        >
          {{ panel.label() }}
          @if (panel.count() !== undefined) {
            <span class="pk-tab-count">{{ panel.count() }}</span>
          }
        </button>
      }
    </div>
    <ng-content />
  `,
})
export class PkTabs {
  readonly label = input.required<string>();
  readonly variant = input<PkTabsVariant>('segmented');
  readonly value = model('');
  readonly id = `pk-tabs-${++nextTabsId}`;
  readonly panels = contentChildren<PkTabPanel>(forwardRef(() => PkTabPanel));
  readonly selected = computed(() => {
    const enabled = this.panels().filter((panel) => !panel.disabled());
    return (enabled.find((panel) => panel.value() === this.value()) ?? enabled[0])?.value();
  });
  private readonly buttons = viewChildren<ElementRef<HTMLButtonElement>>('tab');

  protected navigate(event: KeyboardEvent, current: PkTabPanel): void {
    const enabled = this.panels().filter((panel) => !panel.disabled());
    const index = enabled.indexOf(current);
    let next: PkTabPanel | undefined;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      const rtl = event.currentTarget instanceof HTMLElement && event.currentTarget.matches(':dir(rtl)');
      const step = (event.key === 'ArrowRight') !== rtl ? 1 : -1;
      next = enabled[(index + step + enabled.length) % enabled.length];
    } else if (event.key === 'Home') next = enabled[0];
    else if (event.key === 'End') next = enabled.at(-1);
    if (!next) return;
    event.preventDefault();
    this.value.set(next.value());
    const button = this.buttons().find((item) => item.nativeElement.id === `${this.id}-tab-${next.value()}`);
    button?.nativeElement.focus();
    button?.nativeElement.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }
}

/** One panel of `pk-tabs`: its `value`, `label` and optional `count` make the tab button; the content stays mounted
 * and is hidden while another tab is selected. */
@Component({
  selector: 'pk-tab-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'pk-tab-panel',
    role: 'tabpanel',
    tabindex: '0',
    '[id]': "tabs.id + '-panel-' + value()",
    '[attr.aria-labelledby]': "tabs.id + '-tab-' + value()",
    '[hidden]': 'tabs.selected() !== value()',
  },
  template: '<ng-content />',
})
export class PkTabPanel {
  readonly value = input.required<string>();
  readonly label = input.required<string>();
  readonly count = input<number>();
  readonly disabled = input(false);
  protected readonly tabs = inject(PkTabs);
}
