import * as z from 'zod';
import { HostRefusalCode } from './cloud-error';
import { RemoteThreadIdSchema } from './primitives';
import { RemoteTransferOriginSchema } from './session-transfer';
import { RemoteProviderSchema } from './teams-policy';
import { ModelListSchema } from '@pi-kit/protocol/session';

export const REMOTE_DISPATCH_MAX_BYTES = 64 * 1024;
export const CLOUD_CHAT_REPLAY_HEADER = 'x-pi-kit-cloud-chat';
export const REMOTE_ATTACHMENT_BYTES = 1024 * 1024;
export const REMOTE_ATTACHMENT_ENCODED = 4 * Math.ceil(REMOTE_ATTACHMENT_BYTES / 3);
export const REMOTE_CHAT_MAX_BYTES = REMOTE_ATTACHMENT_ENCODED + 256 * 1024;
export const REMOTE_CHAT_BUFFER_BYTES = 2 * REMOTE_CHAT_MAX_BYTES;
export const REMOTE_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export const REMOTE_ATTACHMENT_COUNT = 8;
export const REMOTE_CHAT_MESSAGE_CHARS = 8000;
export const REMOTE_TRANSCRIPT_MESSAGES = 60;
const RemoteAttachmentSchema = z
  .object({
    mimeType: z.enum(REMOTE_IMAGE_MIME_TYPES),
    data: z.base64().min(4).max(REMOTE_ATTACHMENT_ENCODED),
  })
  .strict();
const RemoteAttachmentsSchema = z
  .array(RemoteAttachmentSchema)
  .max(REMOTE_ATTACHMENT_COUNT)
  .refine(
    (images) =>
      images.reduce(
        (total, image) =>
          total + (image.data.length * 3) / 4 - (image.data.endsWith('==') ? 2 : image.data.endsWith('=') ? 1 : 0),
        0,
      ) <= REMOTE_ATTACHMENT_BYTES,
  );
export type RemoteAttachment = z.infer<typeof RemoteAttachmentSchema>;
export const REMOTE_COMMAND_RETRY_WINDOW_MS = 15 * 60_000;

export const RemoteChatSubscriptionSchema = z.discriminatedUnion('type', [
  z.object({
    version: z.literal(1),
    type: z.literal('followChat'),
    id: z.uuid(),
    threadId: RemoteThreadIdSchema,
    desktopChat: z.literal(true).optional(),
  }),
  z.object({ version: z.literal(1), type: z.literal('unfollowChat'), id: z.uuid() }),
]);
export const RemoteDialogAnswerSchema = z.union([
  z.object({ confirmed: z.boolean() }).strict(),
  z.object({ value: z.string().max(8000) }).strict(),
]);
export const RemoteBranchEntrySchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const RemoteBranchesSchema = z
  .array(
    z.object({
      id: RemoteBranchEntrySchema,
      turn: z.number().int().positive(),
      index: z.number().int().nonnegative(),
      count: z.number().int().positive(),
      previous: RemoteBranchEntrySchema.optional(),
      next: RemoteBranchEntrySchema.optional(),
    }),
  )
  .max(60);
export type RemoteBranches = z.infer<typeof RemoteBranchesSchema>;
export const RemoteModelsCommandSchema = z
  .object({ type: z.literal('models'), threadId: RemoteThreadIdSchema })
  .strict();
export const RemoteSetModelCommandSchema = z
  .object({
    type: z.literal('setModel'),
    threadId: RemoteThreadIdSchema,
    operationId: z.uuid(),
    provider: RemoteProviderSchema,
    modelId: z.string().min(1).max(256),
  })
  .strict();
export const CloudChatSupportSchema = z.object({ desktopChat: z.literal(true) });
export const RemoteCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('transcript'), threadId: RemoteThreadIdSchema }).strict(),
  RemoteModelsCommandSchema,
  z.object({ type: z.literal('branches'), threadId: RemoteThreadIdSchema }).strict(),
  RemoteSetModelCommandSchema,
  z
    .object({
      type: z.literal('archive'),
      threadId: RemoteThreadIdSchema,
      operationId: z.uuid(),
      archived: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal('switchBranch'),
      threadId: RemoteThreadIdSchema,
      operationId: z.uuid(),
      target: RemoteBranchEntrySchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('prompt'),
      threadId: RemoteThreadIdSchema,
      operationId: z.uuid(),
      text: z.string().trim().max(12_000),
      images: RemoteAttachmentsSchema.optional(),
      branchFrom: RemoteBranchEntrySchema.optional(),
    })
    .strict()
    .refine((value) => !!value.text || !!value.images?.length),
  z
    .object({ type: z.literal('stop'), threadId: RemoteThreadIdSchema, runId: z.string().min(1).max(128).optional() })
    .strict(),
  z
    .object({
      type: z.literal('answer'),
      threadId: RemoteThreadIdSchema,
      operationId: z.uuid(),
      interruptId: z.string().min(1).max(255),
      answer: RemoteDialogAnswerSchema,
    })
    .strict(),
]);
const RemoteChatMessageSchema = z.object({
  id: z.string().min(1).max(255),
  role: z.enum(['user', 'assistant', 'system', 'tool']),
  text: z.string().max(REMOTE_CHAT_MESSAGE_CHARS),
  active: z.boolean().optional(),
  images: RemoteAttachmentsSchema.optional(),
});
export const RemoteTranscriptSchema = z.object({
  messages: z.array(RemoteChatMessageSchema).max(REMOTE_TRANSCRIPT_MESSAGES),
  interrupt: z
    .object({
      id: z.string(),
      method: z.enum(['confirm', 'select', 'input', 'editor']),
      question: z.string(),
      options: z.array(z.string()),
    })
    .nullable(),
  running: z.boolean(),
  runId: z.string().optional(),
  runProblem: z.string().max(300).optional(),
  transferOrigin: RemoteTransferOriginSchema.optional(),
});
export const RemoteChatUpdateSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('snapshot'), transcript: RemoteTranscriptSchema }),
  z.object({ type: z.literal('message'), message: RemoteChatMessageSchema }),
  z.object({
    type: z.literal('text'),
    id: RemoteChatMessageSchema.shape.id,
    delta: z.string().max(REMOTE_CHAT_MESSAGE_CHARS),
  }),
  z.object({ type: z.literal('run'), running: z.boolean(), runId: z.string().max(128).optional() }),
]);
export const RemoteChatFrameSchema = z.discriminatedUnion('type', [
  z.object({ version: z.literal(1), type: z.literal('chat'), id: z.uuid(), update: RemoteChatUpdateSchema }),
  z.object({ version: z.literal(1), type: z.literal('chatClosed'), id: z.uuid() }),
]);
export type RemoteChatFrame = z.infer<typeof RemoteChatFrameSchema>;
export type RemoteChatUpdate = z.infer<typeof RemoteChatUpdateSchema>;
export type RemoteTranscript = z.infer<typeof RemoteTranscriptSchema>;
export const RemoteCommandResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('transcript'), transcript: RemoteTranscriptSchema }),
  z.object({ status: z.literal('accepted') }),
  z.object({ status: z.literal('branches'), branches: RemoteBranchesSchema }),
  z.object({ status: z.literal('models'), catalog: ModelListSchema }),
  z.object({
    status: z.literal('rejected'),
    message: z.string().max(300),
    delivery: z.literal('unknown').optional(),
    code: HostRefusalCode.optional().catch(undefined),
  }),
]);
export type RemoteCommand = z.infer<typeof RemoteCommandSchema>;
export type RemoteDialogAnswer = z.infer<typeof RemoteDialogAnswerSchema>;
export type RemoteCommandResult = z.infer<typeof RemoteCommandResultSchema>;
