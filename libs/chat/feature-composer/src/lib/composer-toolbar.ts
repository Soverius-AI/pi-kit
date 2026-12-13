import { TranslocoPipe } from '@pi-kit/i18n';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  inject,
  resource,
  untracked,
  viewChild,
} from '@angular/core';
import { ApiClient, settingsModels, unwrap } from '@pi-kit/api';
import { CopilotChatToolsMenu } from '@copilotkit/angular';
import { ChatStore, ComposerExtensions } from '@pi-kit/chat/data';
import { ContextRing } from './context-ring';
import { DeliverChip } from '@pi-kit/chat/ui';
import { ModelPicker } from './model-picker';
import { ThreadProtectionPicker } from './thread-protection-picker';
import { VoiceButton } from './voice-button';
import { PkIcon } from '@pi-kit/design-system';

/**
 * The `toolbar` slot of `CopilotChatInput`, as the compact toolbar of doc/docs/design-system.md, "Composer":
 * one row of 32px controls. On the left the tools pill (CopilotKit's tools menu ⊕, then `@` and `!` as 28px round buttons inside one pill), the
 * buttons pi extensions registered, the model and effort chips, and while pi runs the "Deliver: Steer" chip; then flexible space; on the right
 * the microphone, the context ring with its usage popover and one round button, amber ↑ to send, red ■ to stop. No text buttons; the
 * shortcuts are in the hint row. In the toolbar slot layout CopilotKit renders neither `additionalToolbarItems` nor the tools menu itself, so this
 * component draws both. The layout rules (the Deliver word dropping first, the chips shrinking, two rows under 768px) are CSS container
 * queries in `components.css`.
 */
@Component({
  selector: 'pk-composer-toolbar',
  imports: [
    CopilotChatToolsMenu,
    ContextRing,
    DeliverChip,
    ModelPicker,
    ThreadProtectionPicker,
    VoiceButton,
    TranslocoPipe,
    PkIcon,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'pk-toolbar compact' },
  template: `
    <input
      #fileInput
      type="file"
      accept="image/png,image/jpeg,image/gif,image/webp"
      multiple
      class="hidden"
      (change)="onFiles(fileInput)"
    />
    @if (chat.localAgentThread(); as thread) {
      <div
        class="pk-composer-settings"
        [attr.data-testid]="chat.freehandThread() ? 'freehand-settings' : 'acp-settings'"
      >
        @if (chat.remoteAgent()) {
          <span class="text-xs font-medium">{{ chat.agentName() }}</span>
        } @else if (chat.freehandThread()) {
          <span class="inline-flex items-center gap-1 text-xs font-medium"
            ><pk-icon name="prompt" size="14" />{{ chat.agentName() }}</span
          >
          @if (thread.freehandModel) {
            <span class="text-xs truncate max-w-48" [title]="thread.freehandModel">{{ thread.freehandModel }}</span>
          } @else if (models.error()) {
            <button type="button" class="btn btn-ghost btn-sm" (click)="models.reload()">
              {{ 'chat.composerToolbar.freehandRetry' | transloco }}
            </button>
          } @else {
            <select
              #model
              class="select select-sm w-auto min-w-0 max-w-64 truncate pr-8"
              data-testid="freehand-model"
              [attr.aria-label]="'chat.composerToolbar.freehandModel' | transloco"
              [disabled]="chat.running() || models.isLoading() || !models.value()?.length"
              (change)="chat.selectHarnessOption('model', model.value)"
            >
              <option value="" disabled [selected]="!chat.harnessChanges()['model']">
                {{
                  (models.isLoading()
                    ? 'chat.composerToolbar.freehandLoading'
                    : models.value()?.length
                      ? 'chat.composerToolbar.freehandModel'
                      : 'chat.composerToolbar.freehandEmpty'
                  ) | transloco
                }}
              </option>
              @for (group of models.value(); track group.provider) {
                <optgroup [label]="group.provider">
                  @for (choice of group.models; track choice.key) {
                    <option
                      [value]="choice.key"
                      [title]="choice.key"
                      [selected]="choice.key === chat.harnessChanges()['model']"
                    >
                      {{ choice.label }}
                    </option>
                  }
                </optgroup>
              }
            </select>
            <button
              type="button"
              class="btn btn-ghost btn-xs btn-square"
              [disabled]="chat.running() || models.isLoading()"
              (click)="models.reload()"
              [attr.aria-label]="'chat.composerToolbar.freehandRefresh' | transloco"
              [title]="'chat.composerToolbar.freehandRefresh' | transloco"
            >
              <pk-icon name="refresh" size="14" />
            </button>
          }
          @if (
            chat.runError()?.message?.includes('Interrupted Freehand command') && !chat.harnessChanges()['reviewed']
          ) {
            <button class="btn btn-sm" type="button" (click)="chat.selectHarnessOption('reviewed', 'yes')">
              {{ 'chat.composerToolbar.freehandReview' | transloco }}
            </button>
          }
        } @else if (thread.historyOnly) {
          <button type="button" class="btn btn-ghost btn-sm" (click)="chat.restartAcp()">
            {{ 'chat.composerToolbar.newAcpThread' | transloco: { name: chat.agentName() } }}
          </button>
        } @else {
          <span class="text-xs font-medium">{{ chat.agentName() }}</span>
          @for (option of thread.harnessOptions; track option.id) {
            @if (option.choices.length > 1) {
              <select
                #setting
                class="select select-sm w-auto max-w-36"
                [attr.aria-label]="option.name"
                [disabled]="chat.running() || chat.waitingForAnswer()"
                (change)="chat.selectHarnessOption(option.id, setting.value)"
              >
                @for (choice of option.choices; track choice.id) {
                  <option
                    [value]="choice.id"
                    [selected]="(chat.harnessChanges()[option.id] ?? option.current) === choice.id"
                  >
                    {{ choice.name }}
                  </option>
                }
              </select>
            }
          }
        }
      </div>
    } @else {
      <div class="pk-tools" role="group" [attr.aria-label]="'chat.composerToolbar.insert' | transloco">
        <copilot-chat-tools-menu
          [inputToolsMenu]="chat.toolsMenu()"
          [inputDisabled]="!chat.threadId()"
          inputClass="btn btn-ghost"
        />
        @for (action of builtIn(); track action.id) {
          <button
            type="button"
            class="btn btn-ghost"
            [class.mono]="action.mono"
            [title]="action.label"
            [attr.aria-label]="action.label"
            [attr.data-action]="action.id"
            [attr.data-source]="action.source ?? 'app'"
            [disabled]="!chat.threadId() || (action.disabled?.() ?? false)"
            (click)="action.run()"
          >
            {{ action.icon }}
          </button>
        }
      </div>
      @for (action of extensionActions(); track action.id) {
        <button
          type="button"
          class="pk-ghost"
          [class.mono]="action.mono"
          [title]="action.label"
          [attr.aria-label]="action.label"
          [attr.data-action]="action.id"
          [attr.data-source]="action.source ?? 'app'"
          [disabled]="!chat.threadId() || (action.disabled?.() ?? false)"
          (click)="action.run()"
        >
          {{ action.icon }}
        </button>
      }
      <div
        class="pk-composer-settings"
        role="group"
        [attr.aria-label]="'chat.composerToolbar.messageSettings' | transloco"
      >
        <pk-model-picker />
        <pk-thread-protection-picker />
        @if (chat.running()) {
          <pk-deliver-chip [mode]="chat.behavior()" (pick)="chat.setBehavior($event)" />
        }
      </div>
    }
    <div class="grow"></div>
    <div class="end">
      @for (action of ext.rightActions(); track action.id) {
        <button
          type="button"
          class="pk-ghost"
          [title]="action.label"
          [attr.aria-label]="action.label"
          [attr.data-action]="action.id"
          (click)="action.run()"
        >
          {{ action.icon }}
        </button>
      }
      <pk-voice-button />
      @if (!chat.localAgentThread()) {
        <pk-context-ring />
      }
      @if (chat.running() || chat.waitingForAnswer()) {
        <button
          type="button"
          class="pk-send stop"
          [title]="'chat.composerToolbar.stopEsc' | transloco"
          [attr.aria-label]="'chat.composerToolbar.stop' | transloco"
          data-testid="stop"
          (click)="chat.stop()"
        >
          <pk-icon name="stop" />
        </button>
      } @else {
        <button
          type="button"
          class="pk-send"
          data-testid="send"
          [title]="
            chat.shellMode()
              ? ('chat.composerToolbar.runTheCommand' | transloco)
              : ('chat.composerToolbar.send' | transloco)
          "
          [attr.aria-label]="
            chat.shellMode() ? ('chat.composerToolbar.run' | transloco) : ('chat.composerToolbar.send9bc25' | transloco)
          "
          [disabled]="!chat.canSend()"
          (click)="chat.submit()"
        >
          <pk-icon name="arrow-up" />
        </button>
      }
    </div>
  `,
})
export class ComposerToolbar {
  protected readonly chat = inject(ChatStore);
  private readonly api = inject(ApiClient);
  protected readonly models = resource({
    params: () => {
      const thread = this.chat.freehandThread();
      return thread && !thread.freehandModel && !this.chat.remoteAgent() ? thread.id : undefined;
    },
    loader: async ({ abortSignal }) => {
      const groups = new Map<string, { key: string; label: string }[]>();
      for (const m of await unwrap(settingsModels({ client: this.api.client, signal: abortSignal }))) {
        if (!m.available || m.virtual) continue;
        const choices = groups.get(m.provider) ?? [];
        choices.push({ key: m.provider + '/' + m.id, label: m.name + ' · ' + m.provider });
        groups.set(m.provider, choices);
      }
      return [...groups].map(([provider, models]) => ({ provider, models }));
    },
  });
  protected readonly ext = inject(ComposerExtensions);
  private readonly fileInput = viewChild.required<ElementRef<HTMLInputElement>>('fileInput');

  /** `@` and `!`: the composer's own, inside the tools pill. */
  protected readonly builtIn = () => this.ext.leftActions().filter((a) => (a.source ?? 'app') === 'app');
  /** What pi extensions registered (`data-source="pi"`): round ghost buttons beside the pill, so a long label never stretches it. */
  protected readonly extensionActions = () => this.ext.leftActions().filter((a) => (a.source ?? 'app') !== 'app');

  constructor() {
    // The first entry of the ⊕ menu asks for the image picker.
    let seen = this.chat.pickerRequests();
    effect(() => {
      const n = this.chat.pickerRequests();
      if (n === seen) return;
      seen = n;
      untracked(() => this.fileInput().nativeElement.click());
    });
  }

  protected onFiles(input: HTMLInputElement): void {
    void this.chat.addImages(Array.from(input.files ?? []));
    input.value = '';
  }
}
