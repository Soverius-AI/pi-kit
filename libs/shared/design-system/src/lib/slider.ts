import { Component, booleanAttribute, computed, input, model } from '@angular/core';

@Component({
  selector: 'pk-slider',
  template: `
    <input
      type="range"
      [min]="min()"
      [max]="max()"
      [step]="step()"
      [value]="value()"
      [disabled]="disabled()"
      [attr.aria-label]="label()"
      [attr.data-testid]="testId() ?? null"
      [style.--fill]="fill()"
      (input)="value.set($any($event.target).valueAsNumber)"
    />
  `,
  styles: `
    :host {
      display: inline-flex;
      flex: 1 1 160px;
      width: 160px;
      min-width: 72px;
    }
    input {
      appearance: none;
      width: 100%;
      height: 24px;
      margin: 0;
      background: transparent;
      cursor: pointer;
    }
    input:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }
    input::-webkit-slider-runnable-track {
      height: 4px;
      border-radius: 2px;
      background: linear-gradient(
        to right,
        var(--color-base-content) var(--fill, 0%),
        var(--color-base-300) var(--fill, 0%)
      );
    }
    input::-webkit-slider-thumb {
      appearance: none;
      width: 14px;
      height: 14px;
      margin-top: -5px;
      border-radius: 50%;
      background: var(--color-base-content);
      box-shadow: 0 0 0 3px var(--color-base-200);
    }
    input::-moz-range-track {
      height: 4px;
      border-radius: 2px;
      background: var(--color-base-300);
    }
    input::-moz-range-progress {
      height: 4px;
      border-radius: 2px;
      background: var(--color-base-content);
    }
    input::-moz-range-thumb {
      width: 14px;
      height: 14px;
      border: 0;
      border-radius: 50%;
      background: var(--color-base-content);
    }
    input:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
      border-radius: 999px;
    }
  `,
})
export class PkSlider {
  readonly label = input.required<string>();
  readonly value = model(0);
  readonly min = input(0);
  readonly max = input(100);
  readonly step = input(1);
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly testId = input<string>();
  protected readonly fill = computed(() => {
    const span = this.max() - this.min();
    return `${span > 0 ? Math.round(((this.value() - this.min()) / span) * 100) : 0}%`;
  });
}
