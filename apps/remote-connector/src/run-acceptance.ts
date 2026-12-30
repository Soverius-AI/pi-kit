import { promptOutcome } from '@pi-kit/protocol';
import type { RemoteCommandResult } from '@pi-kit/remote-protocol';
import type { BackendEvent } from './backend-schemas';
import { HostRefusal, OversizedEvent } from './host-refusal';

/** Follows a run until the host takes its message or ends the run without it. An answer has no message: the start takes it. */
export class RunAcceptance {
  private state: 'waiting' | 'started' | 'accepted' = 'waiting';

  constructor(private readonly message?: string) {}

  /** Returns true once `result()` is final. Throws when the host refused the operation. */
  observe(event: BackendEvent): boolean {
    if (this.state === 'accepted') return true;
    if (event.type === 'RUN_ERROR') throw new HostRefusal('The host could not start this operation.');
    if (event.type === 'RUN_STARTED' && this.state === 'waiting') this.state = this.message ? 'started' : 'accepted';
    if (this.state !== 'started' || !this.message) return this.state === 'accepted';
    const outcome = promptOutcome(event, this.message);
    if (outcome === 'refused') throw new HostRefusal('The host cancelled this operation.');
    if (outcome === 'accepted') this.state = 'accepted';
    return this.state === 'accepted';
  }

  /** A stream that ends after the start without a word about the message leaves its delivery unknown. */
  result(): RemoteCommandResult {
    if (this.state === 'waiting') return { status: 'rejected', message: 'The host did not start this operation.' };
    return this.state === 'accepted' ? { status: 'accepted' } : RunAcceptance.unconfirmed;
  }

  // Keep the operation ID on retry. Losing the stream does not mean the host dropped the message.
  static readonly unconfirmed = {
    status: 'rejected',
    delivery: 'unknown',
    message: 'The host did not confirm the message. Check the conversation before retrying.',
  } as const;

  interrupted(error: unknown): RemoteCommandResult {
    const refused = error instanceof HostRefusal && !(error instanceof OversizedEvent);
    if (this.state === 'waiting' || refused) throw error;
    return this.result();
  }
}
