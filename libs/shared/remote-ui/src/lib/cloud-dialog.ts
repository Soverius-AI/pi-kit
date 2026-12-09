import {
  afterRenderEffect,
  Component,
  ElementRef,
  input,
  OnDestroy,
  output,
  ViewEncapsulation,
  viewChild,
} from '@angular/core';
import { PkIcon, PkNotice } from '@pi-kit/design-system';

@Component({
  selector: 'pk-cloud-dialog',
  imports: [PkIcon, PkNotice],
  encapsulation: ViewEncapsulation.None,
  styleUrl: './cloud-dialog.css',
  host: { style: 'display: contents', '(pointerdown)': 'press($event)', '(click)': 'release($event)' },
  template: `
    <dialog
      #dialog
      class="cloud-dialog panel"
      [class.cloud-dialog-wide]="wide()"
      [attr.aria-labelledby]="titleId"
      [attr.aria-describedby]="description() ? descriptionId : describedBy() || null"
      [attr.aria-busy]="busy() || null"
      (cancel)="cancel($event)"
    >
      <div class="cloud-dialog-layout">
        <header class="cloud-dialog-header">
          <div>
            <h2 #title [id]="titleId" tabindex="-1">{{ heading() }}</h2>
            @if (description()) {
              <p [id]="descriptionId">{{ description() }}</p>
            }
          </div>
          @if (closeLabel(); as label) {
            <button
              type="button"
              class="pk-close"
              [attr.aria-label]="label"
              [disabled]="busy()"
              (click)="dismissed.emit()"
            >
              <pk-icon name="close" />
            </button>
          }
        </header>
        <div class="cloud-dialog-body">
          @if (problem()) {
            <pk-notice tone="error" [text]="problem()" />
          }
          <fieldset class="cloud-dialog-content" [disabled]="busy()">
            <ng-content />
          </fieldset>
        </div>
      </div>
    </dialog>
  `,
})
export class CloudDialog implements OnDestroy {
  readonly heading = input.required<string>();
  readonly closeLabel = input('');
  readonly description = input('');
  readonly describedBy = input('');
  readonly backdropDismisses = input(false);
  readonly wide = input(false);
  readonly busy = input(false);
  readonly problem = input('');
  readonly dismissed = output();

  private static nextId = 0;
  protected readonly titleId = `cloud-dialog-${++CloudDialog.nextId}`;
  protected readonly descriptionId = `${this.titleId}-description`;
  private readonly ref = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly title = viewChild.required<ElementRef<HTMLElement>>('title');
  private dialog?: HTMLDialogElement;
  private opener?: HTMLElement;
  private pressedBackdrop = false;

  constructor() {
    afterRenderEffect(() => {
      this.heading();
      const dialog = (this.dialog = this.ref().nativeElement);
      if (!dialog.open) {
        const active = dialog.ownerDocument.activeElement;
        this.opener = active instanceof HTMLElement ? active : undefined;
        dialog.showModal();
        dialog.querySelector<HTMLElement>('[data-cloud-focus]')?.focus({ preventScroll: true });
      }
      if (!dialog.querySelector('[data-cloud-focus]')) this.title().nativeElement.focus({ preventScroll: true });
    });
  }

  protected cancel(event: Event): void {
    event.preventDefault();
    if (!this.busy()) this.dismissed.emit();
  }

  protected press(event: Event): void {
    this.pressedBackdrop = event.target === this.dialog;
  }

  protected release(event: Event): void {
    const outside = this.pressedBackdrop && event.target === this.dialog;
    this.pressedBackdrop = false;
    if (outside && this.backdropDismisses() && !this.busy()) this.dismissed.emit();
  }

  ngOnDestroy(): void {
    this.dialog?.close();
    const opener = this.opener;
    queueMicrotask(() => {
      if (opener?.isConnected && !opener.ownerDocument.querySelector('dialog:modal')) {
        opener.focus({ preventScroll: true });
      }
    });
  }
}
