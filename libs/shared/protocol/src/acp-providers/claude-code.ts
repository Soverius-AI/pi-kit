import type { AcpProviderDefinition } from './definition';

/** Claude Code through the third-party ACP adapter. */
export const claudeCode: AcpProviderDefinition = {
  id: 'claude-code',
  name: 'Claude Code',
  executable: 'claude-agent-acp',
  args: [],
  pathVariable: 'PI_KIT_CLAUDE_AGENT_ACP_PATH',
  icon: 'anthropic',
  setup: [
    { kind: 'text', text: 'settings.providersSection.acpAdapter' },
    { kind: 'command', command: 'npm install -g @agentclientprotocol/claude-agent-acp' },
  ],
};
