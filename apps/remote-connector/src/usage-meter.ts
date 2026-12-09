import { PiTurnUsageContentSchema } from '@pi-kit/protocol';
import { UsageMeasurementBuilder, type RemoteUsageFrame } from '@pi-kit/remote-protocol';
import { z } from 'zod';

export const UsageEventSchema = z.object({
  type: z.string(),
  runId: z.string().optional(),
  messageId: z.string().optional(),
  role: z.string().optional(),
  activityType: z.string().optional(),
  content: z.unknown().optional(),
});
export type UsageEvent = z.infer<typeof UsageEventSchema>;

export class UsageMeter {
  static readonly maxTurns = 10_000;
  private readonly turns = new Map<string, z.infer<typeof PiTurnUsageContentSchema>>();
  private begun = false;
  private ended = false;
  private incomplete = false;

  constructor(
    private readonly threadId: string,
    private readonly operationId: string,
    private readonly strict: boolean,
  ) {}

  get started(): boolean {
    return this.begun;
  }

  get finished(): boolean {
    return this.ended;
  }

  get settled(): boolean {
    return this.ended || this.incomplete;
  }

  begin(): void {
    this.begun = true;
  }

  fail(): void {
    this.incomplete = true;
  }

  observe(event: UsageEvent): void {
    if (event.type === 'TEXT_MESSAGE_START' && event.role === 'user') this.incomplete = true;
    else if (event.type === 'ACTIVITY_SNAPSHOT' && event.activityType === 'pi.turn_usage') this.count(event);
    else if (event.type === 'RUN_FINISHED' || event.type === 'RUN_ERROR') this.ended = true;
  }

  report(): RemoteUsageFrame | undefined {
    if (!this.begun) return undefined;
    const origin = {
      version: 1 as const,
      type: 'usage' as const,
      threadId: this.threadId,
      operationId: this.operationId,
    };
    return this.ended && !this.incomplete && this.turns.size
      ? { ...origin, status: 'measured', measurement: UsageMeasurementBuilder.fromCharges([...this.turns.values()]) }
      : { ...origin, status: 'unavailable' };
  }

  private count(event: UsageEvent): void {
    const usage = PiTurnUsageContentSchema.safeParse(event.content);
    const key = event.messageId ?? (this.strict ? String(this.turns.size) : `turn-${this.turns.size}`);
    const room = this.turns.size < UsageMeter.maxTurns || (!this.strict && this.turns.has(key));
    if (usage.success && room) this.turns.set(key, usage.data);
    else if (usage.success || this.strict) this.incomplete = true;
  }
}
