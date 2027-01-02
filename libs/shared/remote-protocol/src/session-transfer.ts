import * as z from 'zod';
import { RemoteThreadIdSchema } from './primitives';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const RemoteTransferThreadId = RemoteThreadIdSchema;
const commit = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const project = z.string().min(1).max(120);

export const RemoteTransferOriginSchema = z.object({ host: z.uuid(), thread: RemoteTransferThreadId });
export type RemoteTransferOrigin = z.infer<typeof RemoteTransferOriginSchema>;

export const RemoteTransferAddressSchema = z
  .object({
    source: z.uuid(),
    thread: RemoteTransferThreadId,
    destination: z.uuid(),
  })
  .strict();

export const RemoteTransferConfirmationSchema = RemoteTransferAddressSchema.extend({
  checkpoint: digest,
  checkout: digest,
});

const RemoteTransferRepositorySchema = z.object({ repository: digest, commit });
const RemoteTransferSourceSchema = RemoteTransferRepositorySchema.extend({
  checkpoint: digest,
  title: z.string().min(1).max(160),
  summary: z.string().max(800),
  messages: z.number().int().positive().max(100),
  omitted: z.number().int().nonnegative(),
  shortened: z.number().int().nonnegative(),
});
const RemoteTransferCheckoutSchema = z.object({ key: digest, project });
const RemoteTransferHistorySchema = z.object({
  source: RemoteTransferSourceSchema,
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        text: z.string().min(1).max(16_000),
        timestamp: z.number().int().nonnegative(),
      }),
    )
    .min(1)
    .max(100),
});

export const RemoteTransferPreviewSchema = z.object({
  source: RemoteTransferSourceSchema,
  checkout: RemoteTransferCheckoutSchema,
});
export const RemoteTransferReceiptSchema = z.object({
  thread: RemoteTransferThreadId,
  title: z.string().min(1).max(160),
});

export const RemoteTransferImportSchema = z
  .object({
    id: z.uuid(),
    checkout: digest,
    sourceHost: z.uuid(),
    sourceThread: RemoteTransferThreadId,
    history: RemoteTransferHistorySchema,
  })
  .strict();

export const RemoteTransferCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('transferInspect'), threadId: RemoteTransferThreadId }),
  z.object({ type: z.literal('transferCheckout'), repository: RemoteTransferRepositorySchema }),
  z.object({ type: z.literal('transferRead'), threadId: RemoteTransferThreadId, checkpoint: digest }),
  z.object({ type: z.literal('transferImport'), input: RemoteTransferImportSchema }),
]);

export const RemoteTransferResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('transferSource'), source: RemoteTransferSourceSchema }),
  z.object({ status: z.literal('transferCheckout'), checkout: RemoteTransferCheckoutSchema }),
  z.object({ status: z.literal('transferHistory'), history: RemoteTransferHistorySchema }),
  z.object({ status: z.literal('transferComplete'), receipt: RemoteTransferReceiptSchema }),
]);

export type RemoteTransferAddress = z.infer<typeof RemoteTransferAddressSchema>;
export type RemoteTransferConfirmation = z.infer<typeof RemoteTransferConfirmationSchema>;
export type RemoteTransferPreview = z.infer<typeof RemoteTransferPreviewSchema>;
export type RemoteTransferReceipt = z.infer<typeof RemoteTransferReceiptSchema>;
export type RemoteTransferImport = z.infer<typeof RemoteTransferImportSchema>;
export type RemoteTransferCommand = z.infer<typeof RemoteTransferCommandSchema>;
export type RemoteTransferResult = z.infer<typeof RemoteTransferResultSchema>;

export const ConsoleTransferSchema = z.union([RemoteTransferConfirmationSchema, RemoteTransferAddressSchema]);
export function confirmTransfer(
  address: RemoteTransferAddress,
  preview: RemoteTransferPreview,
): RemoteTransferConfirmation {
  return { ...address, checkpoint: preview.source.checkpoint, checkout: preview.checkout.key };
}
