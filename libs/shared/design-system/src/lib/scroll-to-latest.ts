import { Component, input, output } from '@angular/core';

@Component({
  selector: 'pk-scroll-to-latest',
  template: `
    <button type="button" class="btn btn-sm shadow-float" [attr.aria-label]="label()" (click)="pressed.emit()">
      {{ text() }}
    </button>
  `,
})
export class PkScrollToLatest {
  readonly label = input.required<string>();
  readonly text = input.required<string>();
  readonly pressed = output();
}
