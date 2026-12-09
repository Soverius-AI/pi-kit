import { Component, input, output } from '@angular/core';
import { PkIcon } from '@pi-kit/design-system';

@Component({
  selector: 'pk-team-onboarding',
  host: { style: 'display: contents' },
  imports: [PkIcon],
  template: `
    <div class="page-heading">
      @if (compact()) {
        <h1>{{ heading() }}</h1>
      } @else {
        <h2>{{ heading() }}</h2>
      }
      <p>{{ help() }}</p>
    </div>
    <section class="first-team" [attr.aria-label]="label()">
      @if (canCreate()) {
        <div class="panel setup-card">
          <span class="feature-icon"><pk-icon name="plus" [size]="22" /></span>
          <h2>{{ createHeading() }}</h2>
          <p>{{ createHelp() }}</p>
          <button class="btn btn-sm btn-primary" type="button" (click)="create.emit()">{{ createAction() }}</button>
        </div>
      }
      <div class="panel setup-card">
        <span class="feature-icon"><pk-icon name="key-round" [size]="22" /></span>
        <h2>{{ joinHeading() }}</h2>
        <p>{{ joinHelp() }}</p>
        <button class="btn btn-sm" type="button" (click)="join.emit()">{{ joinAction() }}</button>
      </div>
    </section>
  `,
  styles: `
    .first-team {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr));
      gap: 1rem;
    }
    .setup-card {
      display: grid;
      align-content: start;
      justify-items: start;
      gap: 8px;
      padding: 1.4rem;
    }
  `,
})
export class TeamOnboarding {
  readonly heading = input.required<string>();
  readonly help = input.required<string>();
  readonly label = input.required<string>();
  readonly canCreate = input(false);
  readonly compact = input(false);
  readonly createHeading = input.required<string>();
  readonly createHelp = input.required<string>();
  readonly createAction = input.required<string>();
  readonly joinHeading = input.required<string>();
  readonly joinHelp = input.required<string>();
  readonly joinAction = input.required<string>();
  readonly create = output();
  readonly join = output();
}
