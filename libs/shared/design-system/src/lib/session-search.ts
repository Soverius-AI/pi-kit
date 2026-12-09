import { Component, ElementRef, input, model, viewChild } from '@angular/core';
import { PkIcon } from './icon';
import { PkTip } from './tooltip';

@Component({
  // eslint-disable-next-line @angular-eslint/component-selector -- The label is the search field: a click anywhere in it focuses the input.
  selector: 'label[pkSessionSearch]',
  imports: [PkIcon, PkTip],
  host: { class: 'pk-search' },
  template: `
    <pk-icon name="search" size="16" />
    <input
      #search
      type="search"
      [id]="for()"
      [placeholder]="label()"
      [attr.aria-label]="label()"
      [pkTip]="tip()"
      [value]="query()"
      (input)="query.set(search.value)"
    />
    <ng-content />
  `,
})
export class PkSessionSearch {
  readonly for = input.required<string>();
  readonly label = input.required<string>();
  readonly tip = input('');
  readonly query = model('');
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('search');

  focus(): void {
    this.field().nativeElement.focus();
  }
}
