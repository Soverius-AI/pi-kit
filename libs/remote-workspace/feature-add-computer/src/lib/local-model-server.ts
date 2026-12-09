import { Component, OnDestroy, OnInit, input, output } from '@angular/core';
import { PkNotice } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudTextPipe } from '@pi-kit/remote-ui';
import { LocalServerAddress, LocalServerSetup, type LocalServerSaved } from '@pi-kit/remote-workspace/data';

@Component({
  selector: 'pk-local-model-server',
  imports: [PkNotice, TranslocoPipe, CloudTextPipe],
  host: { style: 'display: grid; gap: 0.75rem' },
  template: `
    <p>{{ 'cloud.workspace.localModels.server.help' | transloco }}</p>
    <div class="actions" role="group" [attr.aria-label]="'cloud.workspace.localModels.server.presets' | transloco">
      @for (preset of presets; track preset.id) {
        <button
          type="button"
          class="btn btn-sm"
          [class.btn-active]="server.address() === preset.baseUrl"
          [disabled]="server.phase() !== 'idle'"
          (click)="server.use(preset.baseUrl)"
        >
          {{ preset.name }}
        </button>
      }
    </div>
    <form class="server-form" (submit)="test($event)">
      <label class="field-group">
        {{ 'cloud.workspace.localModels.server.address' | transloco }}
        <input
          #field
          class="input mono"
          name="address"
          maxlength="500"
          spellcheck="false"
          autocomplete="off"
          required
          [placeholder]="presets[2].baseUrl"
          [value]="server.address()"
          [readOnly]="server.phase() !== 'idle'"
          (input)="server.use(field.value)"
        />
      </label>
      <div>
        <button type="submit" class="btn btn-sm" [disabled]="server.phase() !== 'idle' || !server.address().trim()">
          {{ 'cloud.workspace.localModels.server.test' | transloco }}
        </button>
      </div>
    </form>
    @if (server.phase() === 'testing') {
      <p role="status" class="flex items-center gap-2">
        <span class="loading loading-spinner loading-xs" aria-hidden="true"></span>
        {{ 'cloud.workspace.localModels.server.asking' | transloco }}
      </p>
    }
    @if (server.problem()) {
      <pk-notice tone="error" [text]="server.problem() | cloudText" />
    }
    @if (server.result(); as tested) {
      @if (tested.ok && tested.models.length) {
        <form class="dialog-fields" (submit)="save($event)">
          <p role="status">
            <span class="badge badge-sm badge-soft badge-success">{{
              'cloud.workspace.localModels.server.reachable' | transloco
            }}</span>
            {{ 'cloud.workspace.localModels.server.found' | transloco: { count: tested.models.length } }}
          </p>
          <fieldset class="model-picks" [attr.aria-label]="'cloud.workspace.localModels.server.pick' | transloco">
            @for (model of tested.models; track model) {
              <label class="flex items-center gap-2">
                <input type="checkbox" class="checkbox checkbox-sm" name="model" [value]="model" checked />
                <span class="mono">{{ model }}</span>
              </label>
            }
          </fieldset>
          <div>
            <button type="submit" class="btn btn-sm btn-primary" [disabled]="server.phase() !== 'idle'">
              {{
                (server.phase() === 'saving' ? 'cloud.common.saving' : 'cloud.workspace.localModels.server.save')
                  | transloco
              }}
            </button>
          </div>
        </form>
      } @else if (tested.ok) {
        <pk-notice tone="warning" [text]="'cloud.workspace.localModels.server.noModels' | transloco" />
      }
    }
  `,
  styles: `
    .model-picks {
      display: grid;
      gap: 0.4rem;
      max-height: 14rem;
      margin: 0;
      padding: 0.6rem 0.75rem;
      overflow: auto;
      border: 1px solid var(--pk-outline);
      border-radius: 8px;
      background: var(--color-base-200);
    }
    .server-form {
      display: grid;
      gap: 0.6rem;
    }
  `,
})
export class LocalModelServer implements OnInit, OnDestroy {
  readonly host = input.required<string>();
  readonly initialAddress = input('');
  readonly saved = output<LocalServerSaved>();

  protected readonly presets = LocalServerAddress.presets;
  protected readonly server = LocalServerSetup.on(this.host);

  ngOnInit(): void {
    const initial = this.initialAddress();
    if (!initial) return;
    this.server.use(initial);
    void this.server.test();
  }

  ngOnDestroy(): void {
    this.server.stop();
  }

  protected test(event: SubmitEvent): void {
    event.preventDefault();
    void this.server.test();
  }

  protected async save(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!(event.currentTarget instanceof HTMLFormElement)) return;
    const saved = await this.server.save(new FormData(event.currentTarget).getAll('model').map(String));
    if (saved) this.saved.emit(saved);
  }
}
