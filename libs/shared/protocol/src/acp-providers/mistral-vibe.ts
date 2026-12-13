import type { AcpProviderDefinition } from './definition';

/** Mistral Vibe ships its own `vibe-acp`. */
export const mistralVibe: AcpProviderDefinition = {
  id: 'mistral-vibe',
  name: 'Mistral Vibe',
  executable: 'vibe-acp',
  args: [],
  pathVariable: 'PI_KIT_VIBE_ACP_PATH',
  icon: 'mistral',
  setup: [
    { kind: 'text', text: 'settings.providersSection.acpVibe' },
    { kind: 'command', command: 'uv tool install --python 3.14 mistral-vibe' },
    { kind: 'text', text: 'settings.providersSection.acpVibeSignIn' },
  ],
};
