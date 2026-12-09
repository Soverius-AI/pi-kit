import { NgTemplateOutlet } from '@angular/common';
import { Component, input, output, type TemplateRef } from '@angular/core';
import { PkIcon } from './icon';
import { PkRunRing } from './run-ring';
import { PkTip } from './tooltip';

export type PkSessionStatusTone = 'run' | 'wait' | 'err' | 'warn' | 'muted' | 'plain';
export type PkSessionStatusKind =
  'waiting' | 'error' | 'context-high' | 'running' | 'aborted' | 'context' | 'unread' | 'idle';

export interface PkSessionStatus {
  kind: PkSessionStatusKind;
  /** The state in words: "Running", "Waiting for you", "Done, unread", "Aborted", "The last run failed", "96 % context", "Idle". */
  label: string;
  tone: PkSessionStatusTone;
}

@Component({
  // eslint-disable-next-line @angular-eslint/component-selector -- The desktop row owns its menu and inline edit controls.
  selector: 'div[pkSessionRow]',
  imports: [NgTemplateOutlet, PkIcon, PkRunRing, PkTip],
  host: {
    class: 'pk-thread group cursor-pointer',
    role: 'button',
    tabindex: '0',
    '[class.opacity-60]': 'archived()',
    '[attr.aria-current]': 'selected() ? "true" : null',
    '[attr.aria-label]': 'accessibleName()',
    '[attr.data-thread]': 'sessionId()',
    '[attr.data-state]': 'activity()',
    '[attr.data-unread]': 'status().kind === "unread" ? "true" : null',
    '(click)': 'activate($event)',
    '(keydown.enter)': 'activate($event)',
    '(keydown.space)': 'pressSpace($event)',
  },
  template: `
    @if (titleEditor(); as editor) {
      <ng-container *ngTemplateOutlet="editor" />
    } @else {
      <span class="title" [title]="label()">{{ label() }}</span>
    }
    <ng-content select="[sessionActions]" />
    <ng-content select="[sessionSummary]" />
    <span class="f" data-testid="thread-status" [attr.data-kind]="status().kind">
      <span
        class="st"
        [attr.data-tone]="status().tone"
        [attr.data-testid]="status().kind === 'context' || status().kind === 'context-high' ? 'thread-gauge' : null"
        [attr.data-level]="status().kind === 'context' ? 'warn' : status().kind === 'context-high' ? 'err' : null"
        [pkTip]="compact() ? status().label : ''"
      >
        @switch (status().kind) {
          @case ('running') {
            <pk-run-ring
              class="run-ring"
              data-testid="thread-state"
              data-kind="running"
              [percent]="context()"
              [running]="true"
              [title]="stateTitle()"
              [label]="stateLabel()"
            />
          }
          @case ('waiting') {
            <pk-icon name="help-circle" data-testid="thread-state" data-kind="waiting" [label]="stateLabel()" />
          }
          @case ('error') {
            <pk-icon name="alert-circle" data-testid="thread-state" data-kind="error" [label]="stateLabel()" />
          }
          @case ('aborted') {
            <pk-icon name="stop" data-testid="thread-state" data-kind="aborted" [label]="stateLabel()" />
          }
          @case ('unread') {
            <span
              class="dot"
              data-testid="thread-state"
              data-kind="unread"
              role="img"
              [attr.aria-label]="stateLabel()"
            ></span>
          }
          @case ('context') {
            <pk-run-ring [percent]="context()" />
          }
          @case ('context-high') {
            <pk-run-ring [percent]="context()" />
          }
        }
        <span class="lbl"
          >{{ status().label }}
          @if (status().kind === 'running' && context() !== null) {
            · {{ context() }}%
          }
        </span>
      </span>
      <ng-content select="[sessionMeta]" />
    </span>
  `,
})
export class PkSessionRow {
  readonly sessionId = input.required<string>();
  readonly label = input.required<string>();
  readonly status = input.required<PkSessionStatus>();
  readonly activity = input.required<string>();
  readonly stateLabel = input('');
  readonly stateTitle = input('');
  readonly accessibleName = input<string | null>(null);
  readonly selected = input(false);
  readonly archived = input(false);
  readonly compact = input(false);
  readonly context = input<number | null>(null);
  readonly titleEditor = input<TemplateRef<unknown>>();
  readonly nativeButtonKeys = input(false);
  readonly activated = output<string>();

  protected pressSpace(event: Event): void {
    if (this.nativeButtonKeys()) this.activate(event);
  }

  protected activate(event: Event): void {
    if (this.titleEditor() || (event.target as Element | null)?.closest('details, input, button')) return;
    if (this.nativeButtonKeys() && event instanceof KeyboardEvent) event.preventDefault();
    this.activated.emit(this.sessionId());
  }
}
