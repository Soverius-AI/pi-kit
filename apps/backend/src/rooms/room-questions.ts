import { Injectable } from '@nestjs/common';
import { roomActionLabel, type RoomTaskAnswer, type RoomTaskQuestion } from '@pi-kit/protocol';
import type { PendingDialog } from '@pi-kit/pi-adapter';
import type { ReadDecision } from './room-permissions.service';

export type WorkerAnswers = RoomTaskAnswer['answers'];

@Injectable()
export class RoomQuestions {
  private readonly waiting = new Map<string, (answers: WorkerAnswers | undefined) => void>();

  private static readonly TITLE = 2000;
  private static readonly MESSAGE = 8000;

  /** Only short group identifiers can prefix a formatted action in the heading. */
  private static readonly GROUP = /^[a-z][a-z0-9_-]{0,39}$/i;
  /** A heading label is one short line; anything else falls back to the generic heading. */
  private static readonly LABEL = 200;

  /**
   * The first paragraph is the heading, the second the decision (the exact source and operation, the warning, the
   * scope, the count already allowed). RoomAsk folds everything below it: the names, the server's own words, the arguments.
   * `title` is the listed display name of `tool` itself, so it names a direct read only; a nested operation is named by
   * its own preview title, never by the wrapper's.
   */
  static approval(
    {
      server,
      tool,
      operations,
      title: own,
    }: { server?: string; tool: string; operations: readonly string[]; title?: string },
    input: unknown,
    decision: Exclude<ReadDecision, 'allow' | 'unavailable'>,
  ): string | undefined {
    const preview = typeof decision === 'object' ? decision : undefined;
    const names = preview ? [preview.operation] : operations.length ? operations : [tool];
    const group = preview && this.GROUP.test(preview.group) ? preview.group : undefined;
    // One action gets its readable name; several one-time actions keep a generic heading and are all listed below.
    const provided = preview ? preview.title : operations.length ? undefined : own;
    const label = names.length === 1 ? roomActionLabel(names[0], group, provided) : '';
    const subject = label.length <= this.LABEL && !/[\r\n]/.test(label) ? label : '';
    const generic = names.length > 1 ? 'these actions' : 'this action';
    const title = 'Allow ' + (subject ? '“' + subject + '”' : generic) + (decision === 'ask' ? ' once?' : '?');
    // The source line is shown whole, never cut, so the former title limit now bounds it.
    const source = (server ? server + ' · ' : '') + names.join(', ');
    if (source.length > this.TITLE || source.includes('\n')) return;

    const summary = [source];
    const others = preview ? operations.filter((operation) => operation !== preview.operation) : [];
    if (decision === 'ask') {
      summary.push('This time only. Nothing is saved. The tool selects the account for this call.');
    } else {
      if (preview) summary.push('The service can’t guarantee this is read-only.');
      summary.push('“Always” lets this room repeat the action for different requests, even on a schedule.');
      if (others.length === 1) summary.push('1 other action is already allowed here.');
      else if (others.length) summary.push(others.length + ' other actions are already allowed here.');
    }

    const details =
      (others.length ? 'Already allowed here\n' + others.join(', ') + '\n\n' : '') +
      (preview
        ? 'Server description (unverified)\n' +
          preview.description +
          '\nInput fields · ' +
          preview.fields.join(', ') +
          '\n\n'
        : '');
    const prefix = summary.join('\n') + '\n\n' + details + 'Arguments\n';
    // Never truncate an argument. Keep large calls reviewable when indentation alone exceeds the limit.
    for (const indent of [2, undefined]) {
      const message = prefix + JSON.stringify(input ?? {}, null, indent);
      if (message.length <= this.MESSAGE) return title + '\n\n' + message;
    }
    return;
  }

  /** A title's first paragraph is the question; the rest is its detail, unless the dialog has a message of its own. */
  static fromDialogs(dialogs: readonly PendingDialog[]): RoomTaskQuestion[] {
    return dialogs.map(({ id, request }) => {
      const [title = '', ...rest] = request.title.split('\n\n');
      const message = request.message ?? (rest.length ? rest.join('\n\n') : undefined);
      return {
        id,
        method: request.method,
        title: title.slice(0, this.TITLE),
        ...(message ? { message: message.slice(0, this.MESSAGE) } : {}),
        ...(request.options ? { options: request.options.slice(0, 50) } : {}),
        ...(request.placeholder ? { placeholder: request.placeholder.slice(0, 500) } : {}),
        ...(request.tool ? { tool: request.tool } : {}),
      };
    });
  }

  static toResume(
    answers: WorkerAnswers,
  ): { interruptId: string; status: 'resolved' | 'cancelled'; payload?: unknown }[] {
    return answers.map((answer) =>
      answer.cancelled
        ? { interruptId: answer.id, status: 'cancelled' }
        : {
            interruptId: answer.id,
            status: 'resolved',
            payload: answer.confirmed !== undefined ? { confirmed: answer.confirmed } : { value: answer.value ?? '' },
          },
    );
  }

  ask(taskId: string): Promise<WorkerAnswers | undefined> {
    this.waiting.get(taskId)?.(undefined);
    return new Promise((resolve) => this.waiting.set(taskId, resolve));
  }

  answer(taskId: string, answers: WorkerAnswers): boolean {
    const resolve = this.waiting.get(taskId);
    if (!resolve) return false;
    this.waiting.delete(taskId);
    resolve(answers);
    return true;
  }

  cancel(taskId: string): void {
    const resolve = this.waiting.get(taskId);
    this.waiting.delete(taskId);
    resolve?.(undefined);
  }
}
