import { Component, booleanAttribute, input } from '@angular/core';
import { PkIcon } from './icon';
import type { PkIconName } from './icon-names';
import { PkTip } from './tooltip';

@Component({
  selector: 'pk-icon-button',
  imports: [PkIcon, PkTip],
  template: `
    <button
      type="button"
      class="btn btn-ghost btn-sm"
      [class.btn-square]="shape() === 'square'"
      [class.btn-circle]="shape() === 'circle'"
      [class.btn-active]="active()"
      [attr.aria-label]="label()"
      [attr.aria-expanded]="expanded() ?? null"
      [attr.data-testid]="testId() ?? null"
      [pkTip]="tip() ?? label()"
      [disabled]="disabled()"
    >
      <pk-icon [name]="icon()" />
    </button>
  `,
  styles: `
    :host {
      display: inline-flex;
    }
  `,
})
export class PkIconButton {
  readonly icon = input.required<PkIconName>();
  readonly label = input.required<string>();
  readonly tip = input<string>();
  readonly shape = input<'square' | 'circle'>('square');
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly active = input(false, { transform: booleanAttribute });
  readonly expanded = input<boolean>();
  readonly testId = input<string>();
}
