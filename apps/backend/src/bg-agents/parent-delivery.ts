import { Logger } from '@nestjs/common';
import { subagentRunIdOf } from '@pi-kit/pi-adapter';
import type { PiSessionService } from '../pi/pi-session.service';
import type { ThreadHost } from './thread-host';

const logger = new Logger('ParentDelivery');
type Sessions = Pick<PiSessionService, 'openTree' | 'subscribe' | 'sendCustomMessage' | 'isStreaming'>;

/** Pi can accept a steer before the turn that records it. Keep the durable row
 * until the session tree contains its reference. A replacement session has its
 * own queue and may therefore retry an interrupted steer. */
export function deliverToParent(
  openSession: (threadId: string) => Promise<object>,
  sessions: Sessions,
): ThreadHost['deliver'] {
  const queued = new WeakMap<object, Set<string>>();
  return async (threadId, message) => {
    const session = await openSession(threadId);
    const ref = `${message.details.agentId}/${message.details.ref}`;
    const recorded = () =>
      sessions
        .openTree(threadId)
        ?.entries.some(
          (entry) =>
            entry.type === 'custom_message' &&
            subagentRunIdOf(entry['customType'] as string | undefined, entry['details']) === ref,
        );
    if (recorded()) {
      queued.get(session)?.delete(ref);
      return undefined;
    }
    if (queued.get(session)?.has(ref) && sessions.isStreaming(threadId)) return 'queued';
    let unsubscribe = (): void => undefined;
    const received = new Promise<void>((resolve) => {
      unsubscribe = sessions.subscribe(threadId, (event) => {
        if (
          event.type === 'message_end' &&
          event.message.role === 'custom' &&
          subagentRunIdOf(event.message.customType, event.message.details) === ref
        )
          resolve();
      });
    });
    try {
      const turn = sessions.sendCustomMessage(threadId, message, { triggerTurn: true });
      // Pi resolves an idle send at the end of the entire turn. A child waiting
      // for an answer must be released as soon as the question is recorded.
      void turn.catch((error: unknown) => logger.warn(`Parent turn for ${ref} failed: ${String(error)}`));
      await Promise.race([received, turn]);
      if (!recorded()) {
        const pending = queued.get(session) ?? new Set<string>();
        pending.add(ref);
        queued.set(session, pending);
        return 'queued';
      }
      queued.get(session)?.delete(ref);
      return undefined;
    } finally {
      unsubscribe();
    }
  };
}
