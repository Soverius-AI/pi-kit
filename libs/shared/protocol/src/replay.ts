import { z } from 'zod';
import { ComposerRegistrationSchema } from './composer';
import { PiRetrySchema } from './custom-events';
import { PreviewRegistrationSchema } from './preview';

/** Opaque per-backend log generation and sequence, used only with the matching cached transcript. */
export const REPLAY_CURSOR_HEADER = 'x-pi-kit-replay-cursor';
export const REPLAY_CURSOR_METADATA = 'piKitReplayCursor';
export const REPLAY_RESET_EVENT = 'pi.replay';
export const REPLAY_CHECKPOINT_EVENT = 'pi.replay.checkpoint';
/** Opt in to a current-state transfer, followed only by events produced after that transfer. */
export const THREAD_HYDRATION_HEADER = 'x-pi-kit-hydrate';
export const THREAD_HYDRATION_EVENT = 'pi.thread.hydrate';

/** Validate the pi-kit envelope. Message bodies follow AG-UI's extensible message union. */
export const ThreadHydrationSchema = z.object({
  messages: z.array(z.looseObject({ id: z.string(), role: z.string() })),
  state: z.unknown(),
  running: z.boolean().optional(),
  view: z.object({
    thinkTimes: z.record(z.string(), z.object({ start: z.number().optional(), end: z.number().optional() })),
    queue: z.object({ steering: z.array(z.string()), followUp: z.array(z.string()) }),
    compacting: z.boolean(),
    retry: PiRetrySchema.optional(),
    runError: z.object({ message: z.string(), code: z.string().optional() }).optional(),
    lastAborted: z.boolean(),
    statuses: z.record(z.string(), z.string()),
    liveContextTokens: z.number().optional(),
    /** Includes a suspended prompt whose AG-UI feed ended at an interrupt. */
    promptActive: z.boolean().optional(),
  }),
  composers: z.array(ComposerRegistrationSchema),
  title: z.string().optional(),
  preview: PreviewRegistrationSchema.optional(),
});
export type ThreadHydrationView = z.infer<typeof ThreadHydrationSchema>['view'];
export type ThreadHydration<TMessage = unknown> = Omit<z.infer<typeof ThreadHydrationSchema>, 'messages'> & {
  messages: TMessage[];
};
