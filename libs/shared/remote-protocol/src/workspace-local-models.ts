import * as z from 'zod';

const sentence = z.string().max(300);
const problem = z.string().max(500);
const baseUrl = z.string().min(1).max(500);
const serverModels = z.array(z.string().min(1).max(200)).max(200);
const tools = z
  .array(z.enum(['llama.cpp', 'llama-swap']))
  .min(1)
  .max(2);
const modelId = z.string().min(1).max(80);

export const WorkspaceLocalInputSchemas = [
  z.object({ action: z.literal('localServerTest'), baseUrl }).strict(),
  z
    .object({
      action: z.literal('localServerSave'),
      provider: z
        .string()
        .regex(/^[a-z0-9][a-z0-9_-]{0,39}$/)
        .optional(),
      baseUrl,
      models: serverModels.min(1),
    })
    .strict(),
  z.object({ action: z.literal('localRuntimeStatus') }).strict(),
  z.object({ action: z.literal('localRuntimeHardware') }).strict(),
  z.object({ action: z.literal('localRuntimeModels') }).strict(),
  z
    .object({
      action: z.literal('localRuntimeCatalog'),
      query: z.string().max(100).optional(),
      contextTokens: z.number().int().min(512).max(32768).optional(),
    })
    .strict(),
  z.object({ action: z.literal('localRuntimeInstall'), tools }).strict(),
  z.object({ action: z.literal('localRuntimeDownload'), selection: modelId, accept: z.literal(true) }).strict(),
  z.object({ action: z.literal('localRuntimeRetry') }).strict(),
  z.object({ action: z.literal('localRuntimeDismiss') }).strict(),
  z.object({ action: z.literal('localRuntimeCancel') }).strict(),
  z.object({ action: z.literal('localRuntimeStart') }).strict(),
  z.object({ action: z.literal('localRuntimeStop') }).strict(),
  z.object({ action: z.literal('localRuntimeRemoveModel'), modelId, accept: z.literal(true) }).strict(),
] as const;

export const WorkspaceLocalUnsupportedSchema = z.object({
  install: z.enum(['container', 'platform', 'homebrew-missing']).optional(),
  download: z.enum(['config-missing']).optional(),
  start: z.enum(['engine-missing', 'config-missing']).optional(),
});

export const WorkspaceLocalJobSchema = z.object({
  id: z.string().max(64),
  kind: z.enum(['install', 'download', 'start', 'benchmark', 'reload']),
  state: z.enum(['running', 'cancelling', 'complete', 'failed', 'cancelled']),
  detail: sentence,
  startedAt: z.number(),
  finishedAt: z.number().optional(),
  receivedBytes: z.number().optional(),
  totalBytes: z.number().optional(),
  error: problem.optional(),
  log: z.array(sentence).max(12),
  canRetry: z.boolean(),
  tools: tools.optional(),
  download: z.object({ repository: z.string().max(200), file: z.string().max(500), bytes: z.number() }).optional(),
});

export const WorkspaceLocalRuntimeSchema = z.object({
  kind: z.literal('localRuntime'),
  engine: z.object({ llamaSwap: z.boolean(), llamaServer: z.boolean() }),
  unsupported: WorkspaceLocalUnsupportedSchema,
  managed: z.object({
    state: z.enum(['stopped', 'starting', 'running', 'failed']),
    listen: z.string().max(100),
    canStart: z.boolean(),
    reason: sentence.optional(),
    error: problem.optional(),
  }),
  job: WorkspaceLocalJobSchema.optional(),
  error: sentence.optional(),
});

export const WorkspaceLocalCandidateSchema = z.object({
  id: modelId,
  repository: z.string().max(200),
  file: z.string().max(500),
  bytes: z.number(),
  license: z.string().max(200),
  source: z.string().max(300),
  downloads: z.number(),
  estimate: z.object({
    contextTokens: z.number(),
    memoryBytes: z.number(),
    fitsMemory: z.boolean(),
    fitsDisk: z.boolean(),
    explanation: z.string().max(400),
  }),
});

export const WorkspaceLocalResultSchemas = [
  z.object({
    kind: z.literal('localServerTest'),
    ok: z.boolean(),
    server: z.enum(['llama-swap', 'ollama', 'openai']).optional(),
    baseUrl: z.string().max(500),
    models: serverModels,
    error: sentence.optional(),
  }),
  z.object({ kind: z.literal('localServerSaved'), provider: z.string().max(40), models: z.number().int() }),
  WorkspaceLocalRuntimeSchema,
  z.object({
    kind: z.literal('localHardware'),
    platform: z.string().max(32),
    arch: z.string().max(32),
    cpu: z.string().max(200),
    cores: z.number(),
    ramBytes: z.number(),
    freeRamBytes: z.number(),
    diskFreeBytes: z.number(),
    acceleration: z.object({
      kind: z.enum(['metal', 'cuda', 'cpu']),
      name: z.string().max(200),
      memoryBytes: z.number().optional(),
      sharedMemory: z.boolean(),
    }),
  }),
  z.object({
    kind: z.literal('localModels'),
    models: z
      .array(
        z.object({
          id: modelId,
          file: z.string().max(300),
          bytes: z.number(),
          source: z.string().max(500).optional(),
          registered: z.boolean(),
        }),
      )
      .max(100),
  }),
  z.object({
    kind: z.literal('localCatalog'),
    models: z.array(WorkspaceLocalCandidateSchema).max(24),
    notes: z.array(sentence).max(8),
  }),
  z.object({ kind: z.literal('localModelRemoved'), removedBytes: z.number(), freeBytes: z.number() }),
] as const;

export type WorkspaceLocalInput = z.infer<(typeof WorkspaceLocalInputSchemas)[number]>;
export type WorkspaceLocalResult = z.infer<(typeof WorkspaceLocalResultSchemas)[number]>;
export type WorkspaceLocalRuntime = z.infer<typeof WorkspaceLocalRuntimeSchema>;
export type WorkspaceLocalJob = z.infer<typeof WorkspaceLocalJobSchema>;
export type WorkspaceLocalUnsupported = z.infer<typeof WorkspaceLocalUnsupportedSchema>;
