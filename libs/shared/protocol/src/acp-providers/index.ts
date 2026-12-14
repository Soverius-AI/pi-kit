import { z } from 'zod';
import { PROVIDER_MARKS } from '../provider-marks';
import type { AcpProviderDefinition } from './definition';
import { antigravity } from './antigravity';
import { claudeCode } from './claude-code';
import { codex } from './codex';
import { freehand } from './freehand';
import { mistralVibe } from './mistral-vibe';

export type { AcpProviderDefinition, AcpSetupStep, AcpSetupText } from './definition';

const line = /^[^\0\r\n]*$/;

/** User-authorized local adapters are stored on the desktop, separate from the built-in registry. */
export const CustomAcpConfigSchema = z.strictObject({
  name: z.string().trim().min(1).max(64).regex(line),
  executable: z.string().trim().min(1).max(4096).regex(line),
  args: z.array(z.string().max(4096).regex(line)).max(64),
});
export type CustomAcpConfig = z.infer<typeof CustomAcpConfigSchema>;
export const CustomAcpAgentSchema = CustomAcpConfigSchema.extend({ id: z.string().regex(/^custom-[a-f0-9-]{36}$/) });
export type CustomAcpAgent = z.infer<typeof CustomAcpAgentSchema>;

const DefinitionSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  name: z.string().regex(/^\S(?:.*\S)?$/),
  executable: z.string().regex(/^[A-Za-z0-9][\w.-]*$/),
  args: z.array(z.string().regex(line)),
  pathVariable: z.string().regex(/^PI_KIT_[A-Z0-9_]+$/),
  icon: z.enum(PROVIDER_MARKS),
  setup: z
    .array(
      z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('text'), text: z.string().regex(/^settings\.providersSection\.\w+$/) }),
        z.strictObject({ kind: z.literal('command'), command: z.string().min(1).regex(line) }),
      ]),
    )
    .min(1),
});

export interface AcpProviderRegistry {
  get(id: string): AcpProviderDefinition | undefined;
  /** In registration order. */
  list(): readonly AcpProviderDefinition[];
}

const frozen = <T>(value: T): T => {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) frozen(child);
    Object.freeze(value);
  }
  return value;
};

/** Validates and freezes copies of the definitions once; the registry has no way to add one later. */
export function createAcpProviderRegistry(definitions: readonly AcpProviderDefinition[]): AcpProviderRegistry {
  const byId = new Map<string, AcpProviderDefinition>();
  for (const definition of definitions) {
    const parsed = DefinitionSchema.safeParse(definition);
    if (!parsed.success) throw new Error(`Invalid ACP provider ${definition.id}:${z.prettifyError(parsed.error)}`);
    if (byId.has(parsed.data.id)) throw new Error(`Duplicate ACP provider ${parsed.data.id}.`);
    byId.set(parsed.data.id, frozen(parsed.data as AcpProviderDefinition));
  }
  const all = Object.freeze([...byId.values()]);
  return Object.freeze({ get: (id: string) => byId.get(id), list: () => all });
}

/** The built-in local agents, composed once at startup. Add a built-in with its own definition file and one entry here. */
export const acpProviderRegistry = createAcpProviderRegistry([antigravity, codex, claudeCode, mistralVibe, freehand]);
