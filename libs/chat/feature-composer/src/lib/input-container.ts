import { TranslocoPipe } from '@pi-kit/i18n';
import { NgComponentOutlet } from '@angular/common';
import { Component, computed, effect, inject, signal, viewChild } from '@angular/core';
import { CopilotChatInput, injectChatState } from '@copilotkit/angular';
import { PkAnsiText, PkChangesPill, PkTip } from '@pi-kit/design-system';
import { ChangesStore } from '@pi-kit/review/api';
import { GraphStore } from '@pi-kit/session-tree/api';
import { ChatStore, NEW_THREAD_COMPOSER, type NewThreadComposerSlots, VoiceStore } from '@pi-kit/chat/data';
import { SkillChip } from '@pi-kit/chat/ui';
import { ChatComposerFrame } from '@pi-kit/ui';
import { ComposerField } from './composer-field';
import { ComposerToolbar } from './composer-toolbar';
import { QueueBar } from './queue-bar';
import { VoiceHint } from './voice-hint';

/**
 * The `inputContainer` slot of `CopilotChatView`: the measure column under the thread, with the widgets the extensions
 * put above and below the editor, the well (branch banner, attachment queue, `copilot-chat-input` with pi-kit's `textArea` and
 * `toolbar` slots) and the hint row (what pi is doing, the extensions' status lines, the context warning, the key hints).
 *
 * While a recording is wanted the input is in CopilotKit's `transcribe` mode: it swaps the editor for its own
 * `CopilotChatAudioRecorder`, whose scrolling waveform then fills the editor row, and the draft waits in `ChatStore` for the field to
 * come back. The store gets the recorder from the input's `audioRecorderRef`.
 *
 * The chip row of the well is one wrapping strip: the skill and prompt-template chips of `ChatStore` first, then CopilotKit's attachment
 * queue with the images and `@path` chips.
 *
 * Its tag is CopilotKit's own, on purpose: the view measures the container to keep the last message above it by looking for
 * `copilot-chat-view-input-container` and measuring its first child (`.pk-composer`); a container under another name is not measured.
 */
@Component({
  // eslint-disable-next-line @angular-eslint/component-selector -- CopilotKit's view finds its input container by this tag (see above)
  selector: 'copilot-chat-view-input-container',
  imports: [
    ChatComposerFrame,
    CopilotChatInput,
    NgComponentOutlet,
    PkAnsiText,
    PkChangesPill,
    PkTip,
    QueueBar,
    SkillChip,
    VoiceHint,
    TranslocoPipe,
  ],
  template: `
    <div class="pk-composer">
      <div class="pk-measure relative">
        @for (widget of chat.aboveWidgets(); track widget.key) {
          <div class="pk-widget">{{ widget.lines.join('\\n') }}</div>
        }

        @if (newThread(); as slots) {
          <!-- A thread without a message: the Where row of the threads domain sits above the well. -->
          <ng-container *ngComponentOutlet="slots.row" />
        }
        <pk-queue-bar />
        @let branch = tree.branch();
        <pk-chat-composer-frame
          [mode]="chat.shellMode() ? 'shell' : 'prompt'"
          [branchLabel]="
            !branch
              ? ''
              : branch.cut === 'after'
                ? ('session-tree.portable.after' | transloco: { turn: branch.turn })
                : ('chat.inputContainer.branchingFromTurn' | transloco: { value1: branch.turn })
          "
          [branchHint]="
            !branch
              ? ''
              : branch.portable
                ? ('session-tree.portable.notice' | transloco)
                : ('chat.inputContainer.yourMessageBecomesASiblingOfTurn' | transloco: { value1: branch.turn })
          "
          [cancelBranchLabel]="'chat.inputContainer.cancelBranching' | transloco"
          [cancelBranchTitle]="'chat.inputContainer.cancelBranchingEsc' | transloco"
          [hasChips]="!!chat.chips().length"
          [attachments]="state.attachments()"
          (removeAttachment)="state.removeAttachment($event)"
          (cancelBranch)="tree.cancelBranch()"
        >
          @for (chip of chat.chips(); track chip.kind + ':' + chip.name) {
            <pk-skill-chip
              composerChip
              [kind]="chip.kind"
              [name]="chip.name"
              [scope]="chip.scope"
              [pinned]="chip.pinned"
              (togglePin)="chat.togglePin(chip)"
              (remove)="chat.removeChip(chip)"
            />
          }
          <copilot-chat-input
            [textAreaComponent]="field"
            [toolbarComponent]="toolbar"
            [autoFocus]="false"
            [mode]="voice.showRecorder() ? 'transcribe' : 'input'"
          />
        </pk-chat-composer-frame>

        @for (widget of chat.belowWidgets(); track widget.key) {
          <div class="pk-widget pt-2">{{ widget.lines.join('\\n') }}</div>
        }
        <div class="pk-hint">
          @if (newThread(); as slots) {
            <ng-container *ngComponentOutlet="slots.hint" />
          }
          <pk-voice-hint />
          @if (chat.hint(); as hint) {
            <span [pkTip]="hint">{{ hint }}</span>
          }
          @for (status of statuses(); track status[0]) {
            <span class="truncate" [attr.data-status]="status[0]"><pk-ansi-text [text]="status[1]" /></span>
          }
          @if (chat.contextWarning(); as warning) {
            <span
              [class.warn]="warning.level === 'warning'"
              [class.bad]="warning.level === 'error'"
              role="status"
              [pkTip]="warning.text"
              data-testid="context-warning"
              >{{ warning.text }}</span
            >
          }
          <span class="ml-auto pk-hide-sm">{{ 'chat.inputContainer.sendNewlineEscStop' | transloco }}</span>
          @if (review.mode() === 'chat' && review.files().length) {
            <span class="ml-auto pk-only-sm">
              <pk-changes-pill
                [added]="review.totals().added"
                [removed]="review.totals().removed"
                [title]="('shell.app.reviewChanges' | transloco) + ': ' + review.summary()"
                (pressed)="review.open()"
              />
            </span>
          }
        </div>
      </div>
    </div>
  `,
})
export class InputContainer {
  protected readonly chat = inject(ChatStore);
  protected readonly tree = inject(GraphStore);
  protected readonly voice = inject(VoiceStore);
  protected readonly review = inject(ChangesStore);
  protected readonly state = injectChatState();
  protected readonly field = ComposerField;
  protected readonly toolbar = ComposerToolbar;
  private readonly input = viewChild(CopilotChatInput);

  protected readonly statuses = () => Object.entries(this.chat.statuses());

  /** The Where row and its hint: loaded when a thread without messages is open; the components decide by themselves whether they have anything to show. */
  private readonly newThreadLoader = inject(NEW_THREAD_COMPOSER, { optional: true });
  protected readonly newThread = signal<NewThreadComposerSlots | null>(null);
  private readonly wantsNewThread = computed(() => !!this.chat.threadId() && this.chat.messages().length === 0);

  constructor() {
    effect(() => {
      if (this.wantsNewThread() && !this.newThread() && this.newThreadLoader)
        void this.newThreadLoader().then((slots) => this.newThread.set(slots));
    });
    // CopilotKit starts recording on mount. The voice store observes the recorder and finishes the turn.
    effect((cleanup) => {
      const recorder = this.input()?.audioRecorderRef();
      if (!recorder) return;
      cleanup(this.voice.attachRecorder(recorder));
    });
  }
}
