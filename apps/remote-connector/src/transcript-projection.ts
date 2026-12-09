import {
  REMOTE_ATTACHMENT_ENCODED,
  REMOTE_IMAGE_MIME_TYPES,
  RemoteTranscriptSchema,
  type RemoteAttachment,
  type RemoteTranscript,
} from '@pi-kit/remote-protocol';
import { z } from 'zod';
import type { BackendHydration, BackendThread } from './backend-schemas';

const Content = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({
    type: z.literal('image'),
    source: z.object({
      type: z.literal('data'),
      mimeType: z.enum(REMOTE_IMAGE_MIME_TYPES),
      value: z.base64().min(4).max(REMOTE_ATTACHMENT_ENCODED),
    }),
  }),
]);
const Message = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant', 'system']),
  content: z.union([z.string(), z.array(z.unknown())]).optional(),
  toolCalls: z.array(z.object({ id: z.string(), function: z.object({ name: z.string() }) })).optional(),
});
const ToolResult = z.object({ role: z.literal('tool'), toolCallId: z.string() });

export class TranscriptProjection {
  static readonly maxMessages = 40;
  static readonly maxImages = 8;
  static readonly textBudget = 48_000;
  static readonly imageBudget = REMOTE_ATTACHMENT_ENCODED;
  static readonly chatTextLength = 8000;
  static readonly summaryTextLength = 1600;
  static readonly toolNameLength = 100;
  static readonly problemLength = 300;

  static of(thread: BackendThread, value: BackendHydration, tools: boolean, desktopChat = false): RemoteTranscript {
    const running = value.running ?? (thread.state.activity === 'running' || !!thread.state.run);
    const finishedTools = new Set(
      value.messages.flatMap((message) => {
        const tool = ToolResult.safeParse(message);
        return tool.success ? [tool.data.toolCallId] : [];
      }),
    );
    const messages = value.messages.flatMap((message): RemoteTranscript['messages'] => {
      const parsed = Message.safeParse(message);
      if (!parsed.success) return [];
      const { id, role, content, toolCalls } = parsed.data;
      let text = typeof content === 'string' ? content : '';
      const images: RemoteAttachment[] = [];
      if (Array.isArray(content)) {
        for (const raw of content) {
          const part = Content.safeParse(raw);
          if (!part.success) continue;
          if (part.data.type === 'text') text += part.data.text;
          else if (role === 'user' && desktopChat && images.length < TranscriptProjection.maxImages)
            images.push({ mimeType: part.data.source.mimeType, data: part.data.source.value });
        }
      }
      const length = tools ? TranscriptProjection.chatTextLength : TranscriptProjection.summaryTextLength;
      return [
        ...(text.trim() || images.length || (tools && running && role === 'assistant')
          ? [{ id, role, text: text.slice(-length), ...(images.length ? { images } : {}) }]
          : []),
        ...(tools
          ? (toolCalls ?? []).map((tool) => ({
              id: 'tool:' + tool.id,
              role: 'tool' as const,
              text: tool.function.name.slice(0, TranscriptProjection.toolNameLength),
              active: running && !finishedTools.has(tool.id),
            }))
          : []),
      ];
    });
    const dialog = thread.state.dialog;
    const problem = value.view?.runError;
    const recent: RemoteTranscript['messages'] = [];
    let textBudget = TranscriptProjection.textBudget;
    let imageBudget = TranscriptProjection.imageBudget;
    for (const message of messages.slice(-TranscriptProjection.maxMessages).reverse()) {
      if (textBudget <= 0) break;
      const { images, ...row } = message;
      const retained = images?.filter((image) => {
        if (image.data.length > imageBudget) return false;
        imageBudget -= image.data.length;
        return true;
      });
      if (row.text || retained?.length || row.role === 'assistant')
        recent.push({ ...row, text: row.text.slice(-textBudget), ...(retained?.length ? { images: retained } : {}) });
      textBudget -= row.text.length;
    }
    return RemoteTranscriptSchema.parse({
      messages: recent.reverse(),
      interrupt:
        dialog && !running
          ? {
              ...dialog,
              options: dialog.options ?? [],
              question: thread.state.question ?? 'The host is waiting for an answer.',
            }
          : null,
      running,
      runId: thread.state.run ?? undefined,
      runProblem: problem
        ? problem.code === 'policy'
          ? problem.message.slice(0, TranscriptProjection.problemLength)
          : 'The last run failed on the host.'
        : undefined,
      transferOrigin: thread.transferOrigin,
    });
  }
}
