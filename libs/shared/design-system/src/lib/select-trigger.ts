import { ChangeDetectionStrategy, Component } from '@angular/core';
import { PkIcon } from './icon';

/** For pickers with a search panel or custom options. The host button owns focus and overlay bindings. */
@Component({
  // eslint-disable-next-line @angular-eslint/component-selector
  selector: 'button[pkSelectTrigger]',
  imports: [PkIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { type: 'button', class: 'pk-select-trigger' },
  template: `
    <ng-content select="[leading]" />
    <span class="pk-select-value" dir="auto"><ng-content /></span>
    <pk-icon name="chevron-down" class="chev" size="14" />
  `,
})
export class PkSelectTrigger {}
