import {
  OpenAiEndpointSchema,
  SaveOpenAiEndpointSchema,
  LoginAnswerSchema,
  LoginEventSchema,
  LoginStartSchema,
  ProviderInfoSchema,
} from '@pi-kit/protocol/workspace';
import { SkillDetailQuerySchema, SkillSearchQuerySchema, SkillSearchResultSchema } from '@pi-kit/protocol/packages';
import * as z from 'zod';
import { HostRefusalCode } from './cloud-error';
import { WorkspaceLocalInputSchemas, WorkspaceLocalResultSchemas } from './workspace-local-models';

const model = z.object({ provider: z.string().min(1).max(100), modelId: z.string().min(1).max(256) });
const flowId = z.object({ id: z.uuid() });
const provider = ProviderInfoSchema.pick({ id: true, name: true, methods: true, configured: true, stored: true });
const skill = z.object({ name: z.string(), enabled: z.boolean() });
const skillPreview = z.object({
  name: z.string(),
  source: z.string(),
  commit: z.string().regex(/^[a-f0-9]{40,64}$/),
  content: z.string().max(40_000),
  warnings: z.array(z.string()).max(40),
});

export const WorkspaceSettingsInputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('overview') }).strict(),
  z.object({ action: z.literal('models') }).strict(),
  z.object({ action: z.literal('defaultModel'), model }).strict(),
  z
    .object({ action: z.literal('signIn'), login: LoginStartSchema.extend({ provider: z.string().min(1).max(100) }) })
    .strict(),
  z.object({ action: z.literal('loginEvents'), id: z.uuid(), cursor: z.number().int().min(0).max(100_000) }).strict(),
  z
    .object({
      action: z.literal('answer'),
      id: z.uuid(),
      answer: LoginAnswerSchema.extend({ value: z.string().max(16_384) }),
    })
    .strict(),
  z.object({ action: z.literal('cancelLogin'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('signOut'), provider: z.string().min(1).max(100) }).strict(),
  z.object({ action: z.literal('skillSearch'), query: SkillSearchQuerySchema }).strict(),
  z.object({ action: z.literal('skillPreview'), skill: SkillDetailQuerySchema }).strict(),
  z
    .object({
      action: z.literal('skillInstall'),
      skill: SkillDetailQuerySchema.extend({ commit: skillPreview.shape.commit }),
    })
    .strict(),
  z.object({ action: z.literal('skillProgress'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('endpointRead'), provider: OpenAiEndpointSchema.shape.provider }).strict(),
  z.object({ action: z.literal('endpointSave'), endpoint: SaveOpenAiEndpointSchema }).strict(),
  z.object({ action: z.literal('endpointRemove'), provider: OpenAiEndpointSchema.shape.provider }).strict(),
  ...WorkspaceLocalInputSchemas,
]);

export const WorkspaceSettingsResultSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('overview'),
    canSetUpEndpoints: z.boolean().optional(),
    providers: z.array(provider).max(200),
    skills: z.array(skill).max(250),
    defaultModel: model.nullable(),
  }),
  z.object({
    kind: z.literal('models'),
    models: z.array(model.extend({ name: z.string(), local: z.literal(true).optional() })).max(3000),
  }),
  z.object({ kind: z.literal('ok') }),
  flowId.extend({ kind: z.literal('login') }),
  z.object({
    kind: z.literal('loginEvents'),
    events: z.array(LoginEventSchema).max(20),
    cursor: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal('skillSearch'),
    results: z.array(SkillSearchResultSchema).max(25),
    problem: z.string().optional(),
  }),
  flowId.extend({ kind: z.literal('skillPending') }),
  z.object({ kind: z.literal('skillPreview'), detail: skillPreview }),
  z.object({ kind: z.literal('skillInstalled'), name: z.string() }),
  z.object({
    kind: z.literal('failure'),
    message: z.string().max(300),
    code: HostRefusalCode.optional().catch(undefined),
  }),
  z.object({ kind: z.literal('endpoint'), endpoint: OpenAiEndpointSchema }),
  ...WorkspaceLocalResultSchemas,
]);

export const RemoteWorkspaceSettingsCommandSchema = z
  .object({
    type: z.literal('workspaceSettings'),
    scope: z.string().regex(/^[a-f0-9]{64}$/),
    input: WorkspaceSettingsInputSchema,
  })
  .strict();

export const RemoteWorkspaceSettingsReplySchema = z.object({
  status: z.literal('workspaceSettings'),
  result: WorkspaceSettingsResultSchema,
});

export type WorkspaceSettingsInput = z.infer<typeof WorkspaceSettingsInputSchema>;
export type WorkspaceSettingsResult = z.infer<typeof WorkspaceSettingsResultSchema>;
export type RemoteWorkspaceSettingsCommand = z.infer<typeof RemoteWorkspaceSettingsCommandSchema>;
