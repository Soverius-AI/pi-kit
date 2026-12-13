import { antigravity } from './antigravity';
import { claudeCode } from './claude-code';
import { codex } from './codex';
import { freehand } from './freehand';
import { mistralVibe } from './mistral-vibe';
import { createAcpProviderRegistry } from './registry';

export type { AcpProviderDefinition, AcpSetupStep, AcpSetupText } from './definition';
export { createAcpProviderRegistry, type AcpProviderRegistry } from './registry';

/** The built-in local agents, composed once at startup. Add a built-in with its own definition file and one entry here. */
export const acpProviderRegistry = createAcpProviderRegistry([antigravity, codex, claudeCode, mistralVibe, freehand]);
