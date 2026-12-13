import type { AcpProviderDefinition } from './definition';

/** Microsoft Freehand provides a local ACP v1 server over stdio. */
export const freehand: AcpProviderDefinition = {
  id: 'freehand',
  name: 'Freehand',
  executable: 'freehand',
  args: ['acp'],
  pathVariable: 'PI_KIT_FREEHAND_ACP_PATH',
  icon: 'microsoft',
  setup: [
    { kind: 'text', text: 'settings.providersSection.acpFreehand' },
    { kind: 'command', command: 'uv tool install --python 3.12 git+https://github.com/microsoft/FreeHand' },
    { kind: 'text', text: 'settings.providersSection.acpFreehandSignIn' },
    { kind: 'command', command: 'freehand login' },
  ],
};
