import {
  Component,
  computed,
  ElementRef,
  inject,
  Injectable,
  input,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { ChatState, CopilotChatInput, CopilotKit, type Attachment } from '@copilotkit/angular';
import { PkIcon, PkNotice } from '@pi-kit/design-system';
import type { ModelInfo } from '@pi-kit/protocol';
import { REMOTE_ATTACHMENT_BYTES, REMOTE_IMAGE_MIME_TYPES } from '@pi-kit/remote-protocol';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { CloudDialog, CloudTextPipe } from '@pi-kit/remote-ui';
import { ChatComposerFrame, ModelPanel, toBase64 } from '@pi-kit/ui';
import { RemoteWorkspaceStore } from '@pi-kit/remote-workspace/data';

@Injectable()
class CloudComposerState extends ChatState {
  private readonly workspace = inject(RemoteWorkspaceStore);
  readonly inputValue = linkedSignal(() => this.workspace.draft());

  submitInput(value: string): void {
    this.workspace.updateDraft(value);
    void this.workspace.sendPrompt();
  }

  changeInput(value: string): void {
    this.workspace.updateDraft(value);
  }
}

@Component({
  selector: 'pk-workspace-composer',
  imports: [
    ChatComposerFrame,
    CloudDialog,
    CloudTextPipe,
    TranslocoPipe,
    CopilotChatInput,
    ModelPanel,
    PkIcon,
    PkNotice,
  ],
  providers: [
    // The relay handles prompts. CopilotChatInput only needs the transcription capability here.
    {
      provide: CopilotKit,
      useValue: { audioFileTranscriptionEnabled: signal(false).asReadonly() } satisfies Pick<
        CopilotKit,
        'audioFileTranscriptionEnabled'
      >,
    },
    CloudComposerState,
    { provide: ChatState, useExisting: CloudComposerState },
  ],
  template: `
    @if (workspace.attachmentError(); as problem) {
      <pk-notice tone="error" [text]="problem | cloudText" />
    }
    <form (submit)="submit($event)" (dragover)="dragOver($event)" (drop)="drop($event)">
      @let branch = workspace.branchDraft();
      <pk-chat-composer-frame
        [branchLabel]="branch ? ('chat.inputContainer.branchingFromTurn' | transloco: { value1: branch.turn }) : ''"
        [branchHint]="
          branch ? ('chat.inputContainer.yourMessageBecomesASiblingOfTurn' | transloco: { value1: branch.turn }) : ''
        "
        [cancelBranchLabel]="'chat.inputContainer.cancelBranching' | transloco"
        [cancelBranchTitle]="'chat.inputContainer.cancelBranchingEsc' | transloco"
        [attachments]="attachments()"
        (cancelBranch)="workspace.cancelBranch()"
        (removeAttachment)="workspace.removeImage($event)"
      >
        <copilot-chat-input [autoFocus]="false">
          <ng-template #textArea>
            <label for="prompt" class="sr-only">{{ 'cloud.workspace.composer.label' | transloco }}</label>
            <textarea
              #editor
              id="prompt"
              name="prompt"
              rows="2"
              maxlength="12000"
              [placeholder]="'cloud.workspace.composer.placeholder' | transloco"
              [value]="workspace.draft()"
              [readOnly]="busy()"
              (input)="state.changeInput(editor.value)"
              (keydown)="onKey($event)"
              (paste)="paste($event)"
            ></textarea>
          </ng-template>
          <ng-template #toolbar>
            <div class="pk-toolbar">
              @if (extended()) {
                <button
                  type="button"
                  class="btn btn-ghost btn-sm btn-square"
                  [attr.aria-label]="'cloud.workspace.composer.attach' | transloco"
                  [title]="'cloud.workspace.composer.attach' | transloco"
                  [disabled]="busy()"
                  (click)="picker.click()"
                >
                  <pk-icon name="file-image" />
                </button>
                <input #picker type="file" [accept]="imageTypes" multiple hidden (change)="filesChanged(picker)" />
                <button
                  type="button"
                  class="btn btn-ghost btn-sm model-chip"
                  [attr.aria-label]="'cloud.workspace.composer.chooseModel' | transloco"
                  aria-haspopup="dialog"
                  [disabled]="busy()"
                  (click)="showModels()"
                >
                  <span class="model-dot"></span>
                  <span class="truncate">{{
                    workspace.catalog()?.current?.id ?? ('cloud.common.model' | transloco)
                  }}</span>
                  <pk-icon name="chevron-down" size="14" />
                </button>
              }
              <button
                type="submit"
                class="pk-send"
                [attr.aria-label]="'cloud.workspace.composer.send' | transloco"
                [title]="'cloud.workspace.composer.send' | transloco"
                [disabled]="!canSend()"
                data-testid="send"
              >
                <pk-icon name="arrow-up" />
              </button>
            </div>
          </ng-template>
        </copilot-chat-input>
      </pk-chat-composer-frame>
    </form>
    @if (showPicker()) {
      <pk-cloud-dialog
        [heading]="'cloud.workspace.composer.chooseModel' | transloco"
        [closeLabel]="'cloud.common.close' | transloco"
        [busy]="workspace.commandPending()"
        (dismissed)="showPicker.set(false)"
      >
        <pk-model-panel
          [models]="workspace.catalog()?.models ?? []"
          [providers]="workspace.catalog()?.providers ?? []"
          [current]="workspace.catalog()?.current ?? null"
          [error]="(workspace.modelsError() || workspace.commandError() | cloudText) || undefined"
          [manageModels]="false"
          [embedded]="true"
          (pick)="choose($event)"
          (dismiss)="showPicker.set(false)"
        />
      </pk-cloud-dialog>
    }
  `,
  styles: `
    :host {
      display: block;
      width: min(100%, 56rem);
      margin-inline: auto;
    }
    pk-notice {
      display: block;
      margin-bottom: 0.6rem;
    }
    textarea {
      field-sizing: content;
      min-height: 3.75rem;
      max-height: 10rem;
    }
    .pk-toolbar {
      padding-inline: 0.75rem;
    }
    .pk-send {
      margin-inline-start: auto;
    }
    .model-chip {
      max-width: min(72%, 16rem);
      gap: 0.5rem;
    }
    .model-dot {
      flex: none;
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--color-primary);
    }
  `,
})
export class WorkspaceComposer {
  readonly extended = input(false);
  protected readonly workspace = inject(RemoteWorkspaceStore);
  private readonly language = inject(Language);
  protected readonly showPicker = signal(false);
  protected readonly imageTypes = REMOTE_IMAGE_MIME_TYPES.join(',');
  private readonly reading = signal(false);
  protected readonly state = inject(CloudComposerState);
  private readonly editor = viewChild<ElementRef<HTMLTextAreaElement>>('editor');

  protected readonly busy = computed(() => this.workspace.commandPending() || this.reading());
  protected readonly canSend = computed(
    () => !this.busy() && (!!this.workspace.draft().trim() || !!this.workspace.images().length),
  );
  protected readonly attachments = computed<Attachment[]>(() =>
    this.workspace.images().map((image, index) => ({
      id: image.id,
      filename: image.name || this.language.t('cloud.workspace.attachments.image', { index: index + 1 }),
      type: 'image',
      source: { type: 'data', value: image.data, mimeType: image.mimeType },
      status: 'ready',
    })),
  );

  focus(): void {
    this.editor()?.nativeElement.focus();
  }

  protected submit(event: Event): void {
    event.preventDefault();
    if (this.canSend()) this.state.submitInput(this.workspace.draft());
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.key === 'Escape' && this.workspace.branchDraft()) {
      this.workspace.cancelBranch();
      event.preventDefault();
    }
    if (!event.isComposing && event.key === 'Enter' && !event.shiftKey && !matchMedia('(pointer: coarse)').matches)
      this.submit(event);
  }

  protected showModels(): void {
    this.showPicker.set(true);
    void this.workspace.loadModels();
  }

  protected async choose(model: ModelInfo): Promise<void> {
    if (await this.workspace.chooseModel(model)) this.showPicker.set(false);
  }

  protected filesChanged(picker: HTMLInputElement): void {
    void this.read(Array.from(picker.files ?? []));
    picker.value = '';
  }

  protected dragOver(event: DragEvent): void {
    if (this.extended() && event.dataTransfer?.types.includes('Files')) event.preventDefault();
  }

  protected drop(event: DragEvent): void {
    if (!this.extended() || !event.dataTransfer?.files.length) return;
    event.preventDefault();
    void this.read(Array.from(event.dataTransfer.files));
  }

  protected paste(event: ClipboardEvent): void {
    if (!this.extended() || !event.clipboardData?.files.length) return;
    event.preventDefault();
    void this.read(Array.from(event.clipboardData.files));
  }

  private async read(files: readonly File[]): Promise<void> {
    if (!this.extended() || this.busy() || !files.length) return;
    const current = this.workspace.captureDraft();
    const images = files.flatMap((file) => {
      const mimeType = REMOTE_IMAGE_MIME_TYPES.find((type) => type === file.type);
      return mimeType && file.size ? [{ file, mimeType }] : [];
    });
    if (images.length !== files.length) {
      this.workspace.attachmentProblem({ key: 'cloud.workspace.attachments.unsupported' });
      return;
    }
    if (files.length > 8 || files.reduce((total, file) => total + file.size, 0) > REMOTE_ATTACHMENT_BYTES) {
      this.workspace.attachmentProblem({ key: 'cloud.workspace.attachments.limit' });
      return;
    }
    this.reading.set(true);
    try {
      const loaded = await Promise.all(
        images.map(async ({ file, mimeType }) => ({
          id: crypto.randomUUID(),
          name: file.name,
          data: await toBase64(file),
          mimeType,
          bytes: file.size,
        })),
      );
      if (current()) this.workspace.addImages(loaded);
    } catch {
      if (current()) this.workspace.attachmentProblem({ key: 'cloud.workspace.attachments.unreadable' });
    } finally {
      this.reading.set(false);
    }
  }
}
