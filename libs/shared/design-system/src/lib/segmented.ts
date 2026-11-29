import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  booleanAttribute,
  computed,
  inject,
  input,
  model,
  signal,
  viewChildren,
} from '@angular/core';
import { PkIcon } from './icon';
import type { PkIconName } from './icon-names';
import { PkTip } from './tooltip';

export interface PkSegmentOption {
  readonly value: string;
  readonly label: string;
  readonly icon?: PkIconName;
  readonly disabled?: boolean;
  readonly tip?: string;
  readonly disabledTip?: string;
  readonly ariaLabel?: string;
  readonly attention?: boolean;
  readonly testId?: string;
}

export type PkSegmentFit = 'full' | 'tight' | 'icons' | 'scroll';

@Component({
  selector: 'pk-segmented',
  imports: [PkIcon, PkTip],
  host: {
    class: 'pk-segmented',
    '[class.pk-segmented-fill]': 'fill()',
    '[attr.data-size]': 'size()',
    '[attr.data-fit]': 'fit()',
  },
  template: `
    <div
      class="pk-seg"
      [attr.role]="toggle() ? 'group' : 'radiogroup'"
      [attr.aria-label]="label() ?? null"
      [attr.aria-labelledby]="labelledBy() ?? null"
    >
      @for (option of options(); track option.value) {
        <span class="pk-segmented-item" [pkTip]="option.disabled ? (option.disabledTip ?? null) : null">
          <button
            #item
            type="button"
            [id]="id + '-' + option.value"
            [attr.role]="toggle() ? null : 'radio'"
            [attr.aria-checked]="toggle() ? null : option.value === value()"
            [attr.aria-pressed]="toggle() ? option.value === value() : null"
            [attr.aria-label]="option.ariaLabel ?? (fit() === 'icons' && option.icon ? option.label : null)"
            [attr.data-attention]="option.attention ? 'wait' : null"
            [attr.data-testid]="option.testId ?? null"
            [pkTip]="option.tip ?? (fit() === 'icons' || fit() === 'tight' ? option.label : null)"
            [tabIndex]="toggle() || option.value === focusable() ? 0 : -1"
            [disabled]="option.disabled ?? false"
            (click)="pick(option)"
            (keydown)="navigate($event, option)"
          >
            @if (option.icon) {
              <pk-icon [name]="option.icon" />
            }
            @if (fit() !== 'icons') {
              <span class="pk-segmented-label">{{ option.label }}</span>
            }
          </button>
        </span>
      }
    </div>
  `,
})
export class PkSegmented {
  readonly label = input<string>();
  readonly labelledBy = input<string>();
  readonly options = input.required<readonly PkSegmentOption[]>();
  readonly value = model<string | undefined>(undefined);
  readonly size = input<'xs' | 'sm' | 'md'>('md');
  readonly fill = input(false, { transform: booleanAttribute });
  readonly iconsOnly = input(false, { transform: booleanAttribute });
  readonly toggle = input(false, { transform: booleanAttribute });
  readonly clearable = input(false, { transform: booleanAttribute });
  private static nextId = 0;
  readonly id = `pk-segmented-${++PkSegmented.nextId}`;

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly changes = inject(ChangeDetectorRef);
  private readonly items = viewChildren<ElementRef<HTMLButtonElement>>('item');
  protected readonly width = signal(Number.POSITIVE_INFINITY);

  protected readonly fit = computed<PkSegmentFit>(() => {
    const options = this.options();
    const icons = options.every((option) => option.icon);
    const width = this.width();
    const count = Math.max(options.length, 1);
    if (this.iconsOnly() && icons) return 'icons';
    if (!this.fill() || width >= count * 88) return 'full';
    if (icons) return width >= count * 36 ? 'icons' : 'scroll';
    return width >= count * 56 ? 'tight' : 'scroll';
  });

  protected readonly focusable = computed(() => {
    const enabled = this.options().filter((option) => !option.disabled);
    return (enabled.find((option) => option.value === this.value()) ?? enabled[0])?.value;
  });

  constructor() {
    const destroy = inject(DestroyRef);
    afterNextRender(() => {
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(([entry]) => this.width.set(entry.contentRect.width));
      observer.observe(this.host.nativeElement);
      destroy.onDestroy(() => observer.disconnect());
    });
  }

  protected pick(option: PkSegmentOption): void {
    if (option.disabled) return;
    if (option.value === this.value()) {
      if (!this.clearable()) return;
      this.value.set(undefined);
    } else {
      this.value.set(option.value);
    }
    this.changes.detectChanges();
  }

  protected navigate(event: KeyboardEvent, current: PkSegmentOption): void {
    if (this.toggle()) return;
    const enabled = this.options().filter((option) => !option.disabled);
    const index = enabled.indexOf(current);
    let next: PkSegmentOption | undefined;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = enabled[(index + 1) % enabled.length];
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp')
      next = enabled[(index - 1 + enabled.length) % enabled.length];
    else if (event.key === 'Home') next = enabled[0];
    else if (event.key === 'End') next = enabled.at(-1);
    if (!next) return;
    event.preventDefault();
    this.pick(next);
    const button = this.items().find((item) => item.nativeElement.id === `${this.id}-${next.value}`);
    button?.nativeElement.focus();
    button?.nativeElement.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }
}
