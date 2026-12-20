import { Component, computed, input, output } from '@angular/core';
import { PkIcon } from './icon';

export interface PkWizardStep {
  readonly id: string;
  readonly title: string;
  readonly sub?: string;
  readonly state: 'done' | 'now' | 'todo';
  readonly reachable?: boolean;
}

/**
 * The shell of a guided flow in the look of the first-run onboarding: a rail of numbered steps on the left (a row above the card on a narrow
 * window) and the card of the step in progress. The caller owns the steps, every text and what a step shows; a reachable step is a button.
 * Without steps the rail is left out and the card stands alone. The look is `wizard.css`.
 *
 * Opt-in: a `progressLabel` ("Step 2 of 5 · Connect", translated by the caller) replaces the row of steps on a narrow window with that one
 * line and a thin bar, so nothing is clipped on a phone. Without it the narrow layout stays the row of steps.
 */
@Component({
  selector: 'pk-wizard',
  imports: [PkIcon],
  host: { class: 'pk-wizard', '[class.pk-wizard-single]': '!steps().length' },
  template: `
    @if (steps().length) {
      <nav class="pk-wizard-rail" [class.pk-wizard-rail-compact]="!!progressLabel()" [attr.aria-label]="stepsLabel()">
        <div class="pk-wizard-brand"><ng-content select="[brand]" /></div>
        @if (progressLabel()) {
          <div class="pk-wizard-progress">
            <span class="pk-wizard-progress-label">{{ progressLabel() }}</span>
            <span class="pk-wizard-bar" aria-hidden="true"><span [style.width.%]="progress()"></span></span>
          </div>
        }
        <ol class="pk-wizard-steps">
          @for (step of steps(); track step.id) {
            <li
              class="pk-wizard-step"
              [class.done]="step.state === 'done'"
              [class.now]="step.state === 'now'"
              [attr.aria-current]="step.state === 'now' ? 'step' : null"
              [attr.data-step-id]="step.id"
            >
              <span class="num">
                @if (step.state === 'done') {
                  <pk-icon name="check" [label]="doneLabel()" size="16" />
                } @else {
                  {{ $index + 1 }}
                }
              </span>
              @if (step.reachable && step.state !== 'now') {
                <button type="button" class="name" (click)="stepSelected.emit(step.id)">
                  {{ step.title }}<small>{{ step.sub }}</small>
                </button>
              } @else {
                <span class="name"
                  >{{ step.title }}<small>{{ step.sub }}</small></span
                >
              }
            </li>
          }
        </ol>
        <div class="pk-wizard-grow"></div>
        <ng-content select="[rail]" />
      </nav>
    }
    <div class="pk-wizard-main">
      <button type="button" class="pk-close pk-wizard-close" [attr.aria-label]="closeLabel()" (click)="closed.emit()">
        <pk-icon name="close" />
      </button>
      <div class="pk-wizard-card"><ng-content /></div>
    </div>
  `,
})
export class PkWizard {
  readonly steps = input.required<readonly PkWizardStep[]>();
  readonly stepsLabel = input.required<string>();
  readonly doneLabel = input.required<string>();
  readonly closeLabel = input.required<string>();
  /** The one-line progress of a narrow window, already translated; empty keeps the row of steps. */
  readonly progressLabel = input('');
  readonly stepSelected = output<string>();
  readonly closed = output();

  /** How far along the flow is, as the width of the bar: the step in progress counts as reached. */
  protected readonly progress = computed(() => {
    const steps = this.steps();
    const now = steps.findIndex((step) => step.state === 'now');
    return now < 0 || !steps.length ? 0 : ((now + 1) / steps.length) * 100;
  });
}

/** The frame of one step: its heading, an optional lead, the step's content and the foot with its buttons (`[foot]`). */
@Component({
  selector: 'pk-wizard-step',
  host: { class: 'pk-wizard-frame' },
  template: `
    <h1 tabindex="-1">{{ heading() }}</h1>
    @if (lead()) {
      <p class="lead">{{ lead() }}</p>
    }
    <ng-content />
    <div class="foot"><ng-content select="[foot]" /></div>
  `,
})
export class PkWizardFrame {
  readonly heading = input.required<string>();
  readonly lead = input('');
}
