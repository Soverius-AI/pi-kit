import { Component, input, model, output } from '@angular/core';
import { PkChoice, PkIcon, type PkIconName } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import type { RemoteCloud } from '@pi-kit/remote-protocol';
import type { ComputerMode } from '@pi-kit/remote-workspace/data';

type ModeChoice = { mode: ComputerMode; icon: PkIconName; title: string; help: string };

@Component({
  selector: 'pk-computer-location',
  imports: [PkChoice, PkIcon, TranslocoPipe],
  host: { style: 'display: grid; gap: 1rem' },
  template: `
    <div class="pk-choices one" role="group" [attr.aria-label]="'cloud.workspace.setup.where.choices' | transloco">
      @for (choice of guided; track choice.mode) {
        <button pkChoice [pressed]="mode() === choice.mode" (click)="mode.set(choice.mode)">
          <ng-container tile><pk-icon [name]="choice.icon" /></ng-container>
          <ng-container t>{{ choice.title | transloco }}</ng-container>
          <ng-container d>{{ choice.help | transloco }}</ng-container>
        </button>
      }
    </div>
    <details [open]="mode() === 'connector' || mode() === 'docker-manual'">
      <summary class="cursor-pointer">{{ 'cloud.workspace.setup.where.advanced' | transloco }}</summary>
      <div
        class="pk-choices one mt-3"
        role="group"
        [attr.aria-label]="'cloud.workspace.setup.where.advanced' | transloco"
      >
        @for (choice of manual; track choice.mode) {
          <button pkChoice [pressed]="mode() === choice.mode" (click)="mode.set(choice.mode)">
            <ng-container tile><pk-icon [name]="choice.icon" /></ng-container>
            <ng-container t>{{ choice.title | transloco }}</ng-container>
            <ng-container d>{{ choice.help | transloco }}</ng-container>
          </button>
        }
      </div>
    </details>
    <form class="dialog-fields" (submit)="$event.preventDefault(); submitted.emit()">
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

  protected readonly guided: readonly ModeChoice[] = [
    {
      mode: 'desktop',
      icon: 'monitor',
      title: 'cloud.workspace.setup.modes.desktop.title',
      help: 'cloud.workspace.setup.modes.desktop.help',
    },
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
