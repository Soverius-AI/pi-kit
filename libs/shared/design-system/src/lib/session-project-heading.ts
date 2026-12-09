import { Component, input } from '@angular/core';
import type { PkAvatarHue } from './avatar';

@Component({
  // eslint-disable-next-line @angular-eslint/component-selector -- Preserve the caller's heading or interactive row semantics.
  selector: '[pkSessionProjectHeading]',
  host: { class: 'pk-project-head' },
  template: `
    <ng-content select="[projectStart]" />
    <span class="pk-ptile" [attr.data-hue]="hue()" aria-hidden="true">{{ letter() }}</span>
    <span class="name">{{ label() }}</span>
    <ng-content />
  `,
})
export class PkSessionProjectHeading {
  readonly label = input.required<string>();
  readonly letter = input.required<string>();
  readonly hue = input.required<PkAvatarHue>();
}
