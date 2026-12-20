import { Language } from '@pi-kit/i18n';
import { ChangeDetectionStrategy, Component, effect, inject, input, viewChild } from '@angular/core';
import { CopilotChatAudioRecorder } from '@copilotkit/angular';
import { VoiceStore } from '@pi-kit/chat/data';
import { PkIcon } from '@pi-kit/design-system';

/** Chat mounts the recorder in its input. Plain text editors mount it here and keep their draft visible. */
@Component({
  selector: 'pk-voice-button',
  imports: [PkIcon, CopilotChatAudioRecorder],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <button
      type="button"
      class="pk-ghost pk-mic"
      data-testid="voice-button"
      [class.rec]="voice.phase() === 'listening' || voice.phase() === 'starting'"
      [attr.aria-pressed]="voice.phase() === 'listening' || voice.phase() === 'starting'"
      [attr.aria-label]="label()"
      [title]="title()"
      [disabled]="!voice.available() || voice.phase() === 'transcribing'"
      (click)="voice.toggle()"
    >
      @if (voice.phase() === 'transcribing') {
        <span class="loading loading-spinner loading-xs" aria-hidden="true"></span>
      } @else {
        <pk-icon name="mic" />
      }
    </button>
    @if (standalone() && voice.showRecorder()) {
      <copilot-chat-audio-recorder hidden />
    }
  `,
})
export class VoiceButton {
  protected readonly i18n = inject(Language);
  protected readonly voice = inject(VoiceStore);
  /** Plain textareas have no CopilotChatInput to mount and start the recorder. */
  readonly standalone = input(false);
  private readonly recorder = viewChild(CopilotChatAudioRecorder);

  constructor() {
    effect((cleanup) => {
      const recorder = this.recorder();
      if (!recorder) return;
      cleanup(this.voice.attachRecorder(recorder));
      // VoiceStore handles errors through the recorder's error output.
      void recorder.start().catch(() => undefined);
    });
  }

  protected label(): string {
    switch (this.voice.phase()) {
      case 'listening':
      case 'starting':
        return this.i18n.t('chat.voiceButton.finishDictating');
      case 'transcribing':
        return this.i18n.t('chat.voiceButton.transcribing');
      default:
        return this.i18n.t('chat.voiceButton.dictate');
    }
  }

  protected title(): string {
    switch (this.voice.phase()) {
      case 'listening':
      case 'starting':
        return this.i18n.t('chat.voiceButton.finishAndInsertTheTextEscThrows');
      case 'transcribing':
        return this.i18n.t('chat.voiceButton.whistleIsTurningTheRecordingIntoText');
      default:
        return this.i18n.t('chat.voiceButton.dictateToTalkTheTextGoesInto', {
          value1:
            this.voice.pttMode() === 'hold'
              ? this.i18n.t('chat.voiceButton.hold')
              : this.i18n.t('chat.voiceButton.press'),
          value2: this.voice.keyLabel(),
        });
    }
  }
}
