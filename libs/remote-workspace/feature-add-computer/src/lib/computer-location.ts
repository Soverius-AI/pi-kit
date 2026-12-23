import { NgTemplateOutlet } from '@angular/common';
import { Component, input, model, output } from '@angular/core';
import { PkChoice, PkIcon, type PkIconName } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import type { RemoteCloud } from '@pi-kit/remote-protocol';
import type { ComputerMode } from '@pi-kit/remote-workspace/data';

type ModeChoice = { mode: ComputerMode; icon: PkIconName; title: string; help: string };

/** Desktop is selected initially. Terminal, Docker and the manual options share the same selection state. */
@Component({
  selector: 'pk-computer-location',
  imports: [NgTemplateOutlet, PkChoice, PkIcon, TranslocoPipe],
  host: { style: 'display: grid; gap: 1rem' },
  template: `
    <div class="pk-wizard-choices" role="group" [attr.aria-label]="'cloud.workspace.setup.where.choices' | transloco">
      <button
        pkChoice
        indicator="check"
        class="pk-wizard-choice"
        [pressed]="mode() === lead.mode"
        [attr.data-testid]="'mode-' + lead.mode"
        (click)="mode.set(lead.mode)"
      >
        <ng-container tile><pk-icon [name]="lead.icon" size="20" /></ng-container>
        <ng-container t>{{ lead.title | transloco }}</ng-container>
        <ng-container d>{{ lead.help | transloco }}</ng-container>
      </button>
      <div class="pk-wizard-ways">
        @for (choice of ways; track choice.mode) {
          <ng-container *ngTemplateOutlet="row; context: { $implicit: choice }" />
        }
        <details [open]="mode() === 'connector' || mode() === 'docker-manual'">
          <summary>{{ 'cloud.workspace.setup.where.advanced' | transloco }}</summary>
          <div role="group" [attr.aria-label]="'cloud.workspace.setup.where.advanced' | transloco">
            @for (choice of manual; track choice.mode) {
              <ng-container *ngTemplateOutlet="row; context: { $implicit: choice }" />
            }
          </div>
        </details>
      </div>
    </div>
    <ng-template #row let-choice>
      <button
        pkChoice
        indicator="check"
        class="pk-wizard-way"
        [pressed]="mode() === choice.mode"
        [attr.data-testid]="'mode-' + choice.mode"
        (click)="mode.set(choice.mode)"
      >
        <ng-container tile><pk-icon [name]="choice.icon" size="18" /></ng-container>
        <ng-container t>{{ choice.title | transloco }}</ng-container>
        <ng-container d>{{ choice.help | transloco }}</ng-container>
      </button>
    </ng-template>
    <form class="pk-wizard-box" (submit)="$event.preventDefault(); submitted.emit()">
      @if (teams().length > 1) {
        <label class="field-group">
          {{ 'cloud.common.team' | transloco }}
          <select #teamSelect class="select" name="team" (change)="team.set(teamSelect.value)">
            @for (option of teams(); track option.id) {
              <option [value]="option.id" [selected]="option.id === team()">{{ option.name }}</option>
            }
          </select>
        </label>
      }
      <label class="field-group">
        {{ 'cloud.workspace.setup.where.name' | transloco }}
        <input
          #nameField
          class="input"
          name="name"
          required
          maxlength="80"
          autocomplete="off"
          [value]="name()"
          (input)="renamed.emit(nameField.value)"
        />
        <span>{{ 'cloud.workspace.setup.where.nameHelp' | transloco }}</span>
      </label>
    </form>
  `,
})
export class ComputerLocation {
  readonly teams = input.required<RemoteCloud['teams']>();
  readonly team = model.required<string>();
  readonly mode = model.required<ComputerMode>();
  readonly name = input.required<string>();
  readonly renamed = output<string>();
  readonly submitted = output();

  protected readonly lead: ModeChoice = {
    mode: 'desktop',
    icon: 'monitor',
    title: 'cloud.workspace.setup.modes.desktop.title',
    help: 'cloud.workspace.setup.modes.desktop.help',
  };
  protected readonly ways: readonly ModeChoice[] = [
    {
      mode: 'headless',
      icon: 'terminal',
      title: 'cloud.workspace.setup.modes.headless.title',
      help: 'cloud.workspace.setup.modes.headless.help',
    },
    {
      mode: 'docker',
      icon: 'square',
      title: 'cloud.workspace.setup.modes.docker.title',
      help: 'cloud.workspace.setup.modes.docker.help',
    },
  ];
  protected readonly manual: readonly ModeChoice[] = [
    {
      mode: 'connector',
      icon: 'settings-advanced',
      title: 'cloud.workspace.setup.modes.connector.title',
      help: 'cloud.workspace.setup.modes.connector.help',
    },
    {
      mode: 'docker-manual',
      icon: 'file-config',
      title: 'cloud.workspace.setup.modes.dockerManual.title',
      help: 'cloud.workspace.setup.modes.dockerManual.help',
    },
  ];
}
