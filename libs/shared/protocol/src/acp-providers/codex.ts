import type { AcpProviderDefinition } from './definition';

/** Codex through the third-party ACP adapter. */
export const codex: AcpProviderDefinition = {
  id: 'codex',
  name: 'Codex',
  executable: 'codex-acp',
  args: [],
  pathVariable: 'PI_KIT_CODEX_ACP_PATH',
  icon: 'openai',
  setup: [
    { kind: 'text', text: 'settings.providersSection.acpAdapter' },
    { kind: 'command', command: 'npm install -g @agentclientprotocol/codex-acp' },
  ],
};
