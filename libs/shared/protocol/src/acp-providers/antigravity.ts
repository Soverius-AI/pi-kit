import type { AcpProviderDefinition } from './definition';

/** The Antigravity CLI speaks ACP itself. */
export const antigravity: AcpProviderDefinition = {
  id: 'antigravity',
  name: 'Antigravity',
  executable: 'agy',
  args: ['acp'],
  pathVariable: 'PI_KIT_AGY_PATH',
  icon: 'google',
  setup: [{ kind: 'text', text: 'settings.providersSection.acpAgy' }],
};
