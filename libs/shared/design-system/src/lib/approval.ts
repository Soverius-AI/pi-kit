import { TranslocoPipe } from '@pi-kit/i18n';
import { inject } from '@angular/core';
import { Language } from '@pi-kit/i18n';
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/** Fine print under a question, folded until opened: a call's full arguments, a server's own description. */
export interface PkApprovalMore {
  /** What the fold says while closed. */
  label: string;
  /** Shown as is, monospace, with its line breaks and indentation; long lines wrap, long text scrolls. */
  text: string;
}

/**
 * An extension asking the user (doc/docs/design-system.md, "Approval"): the only element allowed to use the
 * warning fill at rest. By default it is a yes/no question with two buttons; for a choice or a text field
 * project the controls into `[controls]` and set `stacked` so they sit under the question.
 */
@Component({
  imports: [TranslocoPipe],
  selector: 'pk-approval',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'pk-approval', '[class.stack]': 'stacked()', role: 'group', '[attr.aria-label]': 'question()' },
  styles: `
    @media (hover: none), (max-width: 700px) {
      .hint.keys {
        display: none;
      }
    }
  `,
  template: `
    <div class="min-w-0 flex-1">
      <div class="q">{{ question() }}</div>
      @if (detail()) {
        <div class="detail">{{ detail() }}</div>
      }
      @if (more(); as more) {
        <details class="more mt-1">
          <summary class="cursor-pointer select-none text-xs font-medium py-2">{{ more.label }}</summary>
          <pre
            tabindex="0"
            [attr.aria-label]="more.label"
            class="font-mono text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] max-h-60 overflow-y-auto mt-1"
            >{{ more.text }}</pre>
        </details>
      }
      @if (from()) {
        <div class="from">{{ from() }}</div>
      }
      @if (hint()) {
        <div class="hint" [class.keys]="keyboardHint()">{{ hint() }}</div>
      }
    </div>
    <div class="flex gap-2 shrink-0 flex-wrap items-center">
      <ng-content select="[controls]" />
      @if (!stacked() && confirm()) {
        <button type="button" class="btn btn-sm" (click)="deny.emit()">
          {{ denyLabel() ?? ('shared.approval.deny' | transloco) }}
        </button>
        <button type="button" class="btn btn-sm btn-warning" (click)="allow.emit()">
          {{ allowLabel() ?? ('shared.approval.allow' | transloco) }}
        </button>
      }
    </div>
  `,
})
export class PkApproval {
  protected readonly i18n = inject(Language);
  readonly question = input.required<string>();
  readonly detail = input<string | undefined>(undefined);
  /** Fine print under the detail, closed until the user opens it; absent for most questions. */
  readonly more = input<PkApprovalMore | undefined>(undefined);
  readonly from = input<string | undefined>(undefined);
  /** A second muted line: how long the question waits (the extension's timeout) and the keys that answer it. */
  readonly hint = input<string | undefined>(undefined);
  /** The hint is keyboard guidance only, so a touch screen (one that cannot hover) leaves it out. */
  readonly keyboardHint = input(false);
  readonly stacked = input(false);
  /** Show the Allow / Deny pair (a yes/no question). */
  readonly confirm = input(true);
  readonly allowLabel = input<string>();
  readonly denyLabel = input<string>();
  readonly allow = output<void>();
  readonly deny = output<void>();
}
