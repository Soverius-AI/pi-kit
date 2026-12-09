import { Component, input, output } from '@angular/core';
import { CopilotChatAttachmentQueue, type Attachment } from '@copilotkit/angular';
import { PkComposerWell, PkIcon } from '@pi-kit/design-system';
import { AttachmentPreview } from './attachment-preview';

@Component({
  selector: 'pk-chat-composer-frame',
  imports: [AttachmentPreview, CopilotChatAttachmentQueue, PkComposerWell, PkIcon],
  host: { class: 'block' },
  template: `
    <pk-composer-well [mode]="mode()">
      @if (branchLabel()) {
        <div class="flex items-center gap-2 px-3 pt-2 t-sm" role="status">
          <span class="badge badge-info badge-outline">{{ branchLabel() }}</span>
          <span class="muted truncate">{{ branchHint() }}</span>
          <button
            type="button"
            class="btn btn-ghost btn-xs btn-square ml-auto"
            [attr.aria-label]="cancelBranchLabel()"
            [title]="cancelBranchTitle()"
            (click)="cancelBranch.emit()"
          >
            <pk-icon name="close" size="16" />
          </button>
        </div>
      }
      <div class="pk-chip-strip" data-testid="chip-strip" [class.empty]="!hasChips() && attachments().length === 0">
        <ng-content select="[composerChip]" />
        <copilot-chat-attachment-queue
          pkAttachmentPreview
          [attachments]="attachments()"
          (removeAttachment)="removeAttachment.emit($event)"
        />
      </div>
      <ng-content />
    </pk-composer-well>
  `,
})
export class ChatComposerFrame {
  readonly mode = input<'shell' | 'prompt'>('prompt');
  readonly branchLabel = input('');
  readonly branchHint = input('');
  readonly cancelBranchLabel = input('');
  readonly cancelBranchTitle = input('');
  readonly hasChips = input(false);
  readonly attachments = input<Attachment[]>([]);
  readonly removeAttachment = output<string>();
  readonly cancelBranch = output();
}
