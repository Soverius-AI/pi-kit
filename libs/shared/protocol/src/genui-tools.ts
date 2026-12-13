import { z } from 'zod';

export const OPEN_GENERATIVE_UI_ACTIVITY = 'open-generative-ui';
export const OPEN_GENERATIVE_UI_TOOL = 'generateSandboxedUi';
export const GENUI_SANDBOX_PATH = '/api/genui-sandbox/frame.html';

export const RENDER_UI_TOOL = 'render_ui';

/** A new surface: A2UI 1.0 operations on CopilotKit's standard catalog, a createSurface first. */
export const RenderUiSchema = z
  .object({
    target: z.literal('chat').optional(),
    operations: z
      .array(z.record(z.string(), z.json()))
      .min(1)
      .max(500)
      .describe(
        'A2UI 1.0 operations, applied in order: a createSurface with a new surfaceId first, then updateComponents and updateDataModel of that surface.',
      ),
  })
  .strict();

/** Matches CopilotKit's generateSandboxedUi arguments; property order allows incremental rendering. */
export const GenerateSandboxedUiSchema = z
  .object({
    initialHeight: z.number().int().min(100).max(2000).optional(),
    placeholderMessages: z.array(z.string()).max(10).optional(),
    css: z.string().max(100_000).optional(),
    html: z
      .string()
      .min(1)
      .max(1_000_000)
      .describe('Complete HTML document with <head> and <body>. Render inline in chat; no file is needed.'),
    jsFunctions: z.string().max(200_000).optional(),
    jsExpressions: z.array(z.string().max(200_000)).max(100).optional(),
  })
  .strict();

export function openGenerativeUiContent(args: z.infer<typeof GenerateSandboxedUiSchema>) {
  return {
    initialHeight: args.initialHeight ?? 400,
    generating: false,
    css: args.css ?? '',
    cssComplete: true,
    html: [args.html],
    htmlComplete: true,
    jsFunctions: args.jsFunctions ?? '',
    jsFunctionsComplete: true,
    jsExpressions: args.jsExpressions ?? [],
    jsExpressionsComplete: true,
  };
}

/** Completed result payload; the live stream uses CopilotKit's middleware and this same activity id. */
export function openGenerativeUiOf(details: unknown): ReturnType<typeof openGenerativeUiContent> | undefined {
  if (!details || typeof details !== 'object') return undefined;
  const args = GenerateSandboxedUiSchema.safeParse((details as Record<string, unknown>)['open_generative_ui']);
  return args.success ? openGenerativeUiContent(args.data) : undefined;
}
