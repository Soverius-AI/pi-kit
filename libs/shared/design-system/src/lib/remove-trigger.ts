import { Component, input, output } from '@angular/core';
import { PkIcon } from './icon';
import { PkTip } from './tooltip';

@Component({
  selector: 'pk-remove-trigger',
  imports: [PkIcon, PkTip],
  host: { style: 'display: inline-flex; flex: none' },
  template: `
    <button
      type="button"
      class="btn btn-sm btn-square btn-ghost pk-remove-trigger"
      [attr.aria-label]="label()"
      [pkTip]="label()"
      [disabled]="disabled()"
      (click)="pressed.emit()"
    >
      <pk-icon name="trash" />
    </button>
  `,
})
export class PkRemoveTrigger {
  readonly label = input.required<string>();
  readonly disabled = input(false);
  readonly pressed = output();
}
