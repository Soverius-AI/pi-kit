import { CdkTrapFocus } from '@angular/cdk/a11y';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  booleanAttribute,
  effect,
  inject,
  input,
  output,
  untracked,
  viewChild,
} from '@angular/core';
import { keepFocusInside, PkIcon, PkTip } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';

let nextDialogId = 0;

/**
 * The frame of a project page's dialogs (Edit defaults, a setup script, Manage worktree, the confirmations, Import sessions): the `.pk-wf` overlay
 * of the other settings dialogs with its head (title, a line under it, Close), body and foot. Escape and the backdrop close it, and only it: the key
 * is taken before the settings window's own Escape sees it. Tab stays inside; the first element with `cdkFocusInitial` (else the window) takes the focus when
 * it opens, and the element that opened it gets the focus back when it closes.
 */
@Component({
  selector: 'pk-project-dialog',
  imports: [CdkTrapFocus, PkIcon, PkTip, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="pk-wf" [attr.data-testid]="testId()">
      <button
        type="button"
        class="pk-backdrop"
        tabindex="-1"
        [attr.aria-label]="'settings.projectDialog.close' | transloco"
        [disabled]="busy()"
        (click)="dismiss()"
      ></button>
      <div
        #win
        class="win"
        [class.wide]="wide()"
        role="dialog"
        aria-modal="true"
        tabindex="-1"
        cdkTrapFocus
        [attr.aria-labelledby]="id + '-title'"
        [attr.aria-describedby]="description() ? id + '-desc' : null"
        [attr.aria-busy]="busy()"
        (focusout)="retainFocus($event)"
        (keydown.escape)="escape($event)"
      >
        <div class="head">
          <div class="titles">
            <h2 [id]="id + '-title'">{{ title() }}</h2>
            @if (description(); as text) {
              <p class="hint" [id]="id + '-desc'">{{ text }}</p>
            }
          </div>
          <button
            type="button"
            class="pk-close"
            [disabled]="busy()"
            [attr.aria-label]="'settings.projectDialog.close' | transloco"
            [pkTip]="'settings.projectDialog.closeEsc' | transloco"
            data-testid="dialog-close"
            (click)="dismiss()"
          >
            <pk-icon name="close" />
          </button>
        </div>
        <div class="body"><ng-content /></div>
        <div class="foot"><ng-content select="[foot]" /></div>
      </div>
    </div>
  `,
})
export class ProjectDialog {
  readonly title = input.required<string>();
  readonly description = input<string>();
  readonly testId = input<string>();
  readonly wide = input(false, { transform: booleanAttribute });
  /** A save is going: the backdrop, Close and Escape wait for it, so nothing is half done. */
  readonly busy = input(false, { transform: booleanAttribute });
  /** The person wants it closed (Escape, the backdrop, Close); the owner decides what that means. */
  readonly closed = output<void>();
  protected readonly id = `pk-project-dialog-${++nextDialogId}`;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly win = viewChild<ElementRef<HTMLElement>>('win');
  private readonly injector = inject(Injector);

  constructor() {
    const opener = document.activeElement;
    afterNextRender(() => {
      const win = this.win()?.nativeElement;
      if (!win) return;
      (win.querySelector<HTMLElement>('[cdkFocusInitial]') ?? win).focus({ preventScroll: true });
    });
    // A button that is disabled while it saves takes the focus with it; Escape must still find this dialog.
    effect(() => {
      this.busy();
      untracked(() => keepFocusInside(this.injector, () => this.win()?.nativeElement));
    });
    inject(DestroyRef).onDestroy(() => {
      const back =
        opener instanceof HTMLElement && opener.isConnected
          ? opener
          : this.host.nativeElement.closest('pk-project-page')?.querySelector<HTMLElement>('h3');
      back?.focus({ preventScroll: true });
    });
  }

  /** A blurred or removed control can leave Escape targeted at the app shell. */
  protected retainFocus(event: FocusEvent): void {
    if (event.relatedTarget) return;
    queueMicrotask(() => {
      const win = this.win()?.nativeElement;
      if (win?.isConnected && document.activeElement === document.body) win.focus({ preventScroll: true });
    });
  }

  protected dismiss(): void {
    if (!this.busy()) this.closed.emit();
  }

  protected escape(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.dismiss();
  }
}
