import {
  Component,
  ViewContainerRef,
  effect,
  inject,
  input,
  inputBinding,
  output,
  outputBinding,
  viewChild,
} from '@angular/core';
import { Language } from '@pi-kit/i18n';
import {
  ROOM_TOOL_CHOICES,
  type PiDialogAnswer,
  type PiDialogRequest,
  type RoomTaskAnswer,
  type RoomTaskQuestion,
} from '@pi-kit/protocol';
import { ROOM_DIALOG } from '@pi-kit/rooms/data';

/**
 * What a lead or a worker asks, drawn with the blocks a thread uses for the same questions. The block `ROOM_DIALOG`
 * loads takes the thread's `request`, plus `more` for the fine print of a tool prompt (see `fold`).
 */
@Component({
  selector: 'pk-room-ask',
  host: { class: 'pk-room-ask', role: 'group', '[attr.aria-label]': 'label()', '[attr.aria-busy]': 'busy()' },
  template: `<ng-container #slot />`,
})
export class RoomAsk {
  readonly questions = input.required<RoomTaskQuestion[]>();
  readonly busy = input(false);
  readonly label = input<string>();
  readonly answered = output<RoomTaskAnswer['answers']>();
  private readonly loader = inject(ROOM_DIALOG, { optional: true });
  private readonly translate = inject(Language).t;
  private readonly slot = viewChild.required('slot', { read: ViewContainerRef });

  constructor() {
    effect((onCleanup) => {
      const questions = this.questions();
      const slot = this.slot();
      let stale = false;
      onCleanup(() => (stale = true));
      void this.loader?.().then((block) => {
        if (stale) return;
        slot.clear();
        for (const question of questions) {
          const { message, more } = RoomAsk.fold(question);
          const request = RoomAsk.request(question, message);
          const fold =
            more === undefined
              ? undefined
              : {
                  label: this.translate('rooms.permissions.arguments'),
                  text: more,
                  optionLabels: (question.options ?? []).map((option) => this.choiceLabel(option)),
                  toolPrompt: true,
                };
          slot.createComponent(block, {
            bindings: [
              inputBinding('request', () => request),
              inputBinding('more', () => fold),
              outputBinding<PiDialogAnswer>('answered', (answer) =>
                this.answered.emit([{ id: question.id, ...answer }]),
              ),
              outputBinding('dismissed', () => this.answered.emit([{ id: question.id, cancelled: true }])),
            ],
          });
        }
      });
    });
  }

  /** What the owner reads on each of the gate's choices; the answer still carries the gate's own wire value. */
  private choiceLabel(option: string): string {
    const { once, save, decline } = ROOM_TOOL_CHOICES;
    if (option === once) return this.translate('threads.inbox.allowOnce');
    if (option === save) return this.translate('rooms.permissions.save');
    if (option === decline) return this.translate('rooms.permissions.deny');
    return option;
  }

  /** Only the room gate's select choices use the summary/details convention. Other tool dialogs stay intact. */
  private static fold({ message, method, tool, options }: RoomTaskQuestion) {
    const { once, save, decline } = ROOM_TOOL_CHOICES;
    if (
      !message ||
      !tool ||
      method !== 'select' ||
      options?.[0] !== once ||
      options.at(-1) !== decline ||
      !(options.length === 2 || (options.length === 3 && options[1] === save))
    )
      return { message };
    const at = message.indexOf('\n\n');
    return at > 0 ? { message: message.slice(0, at), more: message.slice(at + 2) } : { message };
  }

  private static request(question: RoomTaskQuestion, message: string | undefined): PiDialogRequest {
    return {
      method: question.method,
      title: question.title,
      ...(message ? { message } : {}),
      ...(question.options ? { options: question.options } : {}),
      ...(question.placeholder ? { placeholder: question.placeholder } : {}),
      ...(question.tool ? { tool: question.tool } : {}),
    };
  }
}
