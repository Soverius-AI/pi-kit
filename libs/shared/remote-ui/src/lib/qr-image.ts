import { Component, input, resource } from '@angular/core';

@Component({
  selector: 'pk-qr-image',
  template: `
    @if (image.hasValue()) {
      <img [src]="image.value()" [width]="size()" [height]="size()" [alt]="label()" />
    } @else if (image.error()) {
      <p role="status">{{ fallback() }}</p>
    } @else {
      <p role="status">{{ pending() }}</p>
    }
  `,
  styles: `
    img {
      display: block;
      max-inline-size: 100%;
      block-size: auto;
      margin-inline: auto;
    }
  `,
})
export class QrImage {
  readonly value = input.required<string>();
  readonly label = input.required<string>();
  readonly fallback = input.required<string>();
  readonly pending = input.required<string>();
  readonly size = input(256);

  protected readonly image = resource({
    params: () => this.value(),
    loader: async ({ params }) => {
      const { default: qr } = await import('qrcode');
      return qr.toDataURL(params, { width: 256, margin: 4 });
    },
  });
}
