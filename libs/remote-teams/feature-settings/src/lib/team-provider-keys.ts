import { Component, computed, inject, input } from '@angular/core';
import { PkIcon, PkRemoveTrigger } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import type { RemoteTeamDetail } from '@pi-kit/remote-protocol';
import { TeamStore } from '@pi-kit/remote-teams/data';
import { CloudConfirmation, CloudDialog, CloudNotices, CloudTextPipe } from '@pi-kit/remote-ui';
import { TeamEditor } from './team-editor';

type KeyEditor = { kind: 'key'; provider?: string } | { kind: 'delete'; provider: string };

@Component({
  selector: 'pk-team-provider-keys',
  imports: [CloudConfirmation, CloudDialog, CloudTextPipe, PkIcon, PkRemoveTrigger, TranslocoPipe],
  styleUrl: './team-settings.css',
  template: `
    <section class="panel">
      <header class="settings-heading">
        <h2><pk-icon name="key" /> {{ 'cloud.teams.keys.heading' | transloco }}</h2>
        @if (owner()) {
          <button type="button" class="btn btn-sm btn-outline" (click)="editor.show({ kind: 'key' })">
            {{ 'cloud.teams.keys.add' | transloco }}
          </button>
        }
      </header>
      <ul class="settings-list">
        @for (provider of team().providers; track provider) {
          <li>
            <span class="row-title">{{ provider }}</span>
            @if (owner()) {
              <button type="button" class="btn btn-sm btn-ghost" (click)="editor.show({ kind: 'key', provider })">
                {{ 'cloud.teams.keys.replace' | transloco }}
              </button>
              <pk-remove-trigger
                [label]="'cloud.teams.keys.deleteNamed' | transloco: { provider }"
                (pressed)="editor.show({ kind: 'delete', provider })"
              />
            }
          </li>
        } @empty {
          <li class="list-empty">{{ 'cloud.teams.keys.none' | transloco }}</li>
        }
      </ul>
    </section>

    @if (editor.current(); as mode) {
      @if (mode.kind === 'key') {
        <pk-cloud-dialog
          [heading]="(mode.provider ? 'cloud.teams.keys.replaceTitle' : 'cloud.teams.keys.addTitle') | transloco"
          [closeLabel]="'cloud.common.close' | transloco"
          [description]="'cloud.teams.keys.help' | transloco"
          [busy]="editor.busy()"
          [problem]="editor.problem() | cloudText"
          (dismissed)="editor.close()"
        >
          <form class="dialog-fields" (submit)="save($event)">
            <label class="field-group">
              {{ 'cloud.teams.keys.provider' | transloco }}
              <input
                class="input"
                name="provider"
                required
                maxlength="63"
                [value]="mode.provider ?? ''"
                [readOnly]="!!mode.provider"
              />
            </label>
            <label class="field-group">
              {{ 'cloud.common.apiKey' | transloco }}
              <input class="input" name="key" type="password" required autocomplete="off" />
            </label>
            <div class="dialog-actions">
              <button type="button" class="btn" (click)="editor.close()">
                {{ 'cloud.common.cancel' | transloco }}
              </button>
              <button type="submit" class="btn btn-primary" [disabled]="editor.busy()">
                {{ (editor.busy() ? 'cloud.common.saving' : 'cloud.teams.keys.save') | transloco }}
              </button>
            </div>
          </form>
        </pk-cloud-dialog>
      } @else {
        <pk-cloud-confirmation
          [heading]="'cloud.teams.keys.deleteTitle' | transloco"
          [cancelLabel]="'cloud.common.cancel' | transloco"
          [description]="'cloud.teams.keys.deleteBody' | transloco: { provider: mode.provider }"
          [action]="'cloud.teams.keys.delete' | transloco"
          [busyAction]="'cloud.common.deleting' | transloco"
          [destructive]="true"
          [busy]="editor.busy()"
          [problem]="editor.problem() | cloudText"
          (dismissed)="editor.close()"
          (confirmed)="delete(mode.provider)"
        />
      }
    }
  `,
})
export class TeamProviderKeys {
  readonly team = input.required<RemoteTeamDetail>();
  private readonly store = inject(TeamStore);
  private readonly notices = inject(CloudNotices);
  protected readonly editor = new TeamEditor<KeyEditor>();
  protected readonly owner = computed(() => this.team().role === 'owner');

  protected save(event: SubmitEvent): void {
    const fields = TeamEditor.fields(event);
    if (!fields) return;
    const provider = TeamEditor.text(fields, 'provider');
    const key = TeamEditor.text(fields, 'key');
    void this.editor.save(() => this.store.setProviderKey(provider, key));
  }

  protected async delete(provider: string): Promise<void> {
    if (await this.editor.save(() => this.store.removeProviderKey(provider)))
      this.notices.show({ key: 'cloud.teams.keys.deleted', params: { provider } });
  }
}
