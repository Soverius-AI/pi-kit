import type { StorybookConfig } from '@storybook/angular-vite';
import { resolve } from 'node:path';
import tailwind from '@tailwindcss/postcss';

const config: StorybookConfig = {
  framework: {
    name: '@storybook/angular-vite',
    options: { tsconfig: './.storybook/tsconfig.json', compodoc: false, propsTable: 'inputs' },
  },
  core: { disableWhatsNewNotifications: true },
  features: { sidebarOnboardingChecklist: false },
  storySorts: [
    {
      order: [
        'Foundations',
        ['Overview', 'Colors', 'Typography', 'Icons', 'Dimensions'],
        'Controls',
        'Identity',
        'Navigation',
        'Conversation',
        'Feedback',
        'Review',
        'Workflows',
      ],
    },
  ],
  stories: [
    '../stories/**/*.stories.ts',
    '../../ui/stories/**/*.stories.ts',
    '../../../chat/ui/stories/**/*.stories.ts',
  ],
  staticDirs: [
    { from: '../src/brand', to: '/brand' },
    { from: '../../i18n/src/lib/translations', to: '/i18n' },
  ],
  viteFinal(config) {
    // Stories beside their consumers sit outside Vite's root. Resolve the same
    // public entry points as the workspace tsconfig for those imports.
    config.resolve ??= {};
    const alias = config.resolve.alias ?? [];
    config.resolve.alias = [
      ...(Array.isArray(alias) ? alias : Object.entries(alias).map(([find, replacement]) => ({ find, replacement }))),
      { find: /^@pi-kit\/design-system$/, replacement: resolve(import.meta.dirname, '../src/index.ts') },
      { find: /^@pi-kit\/protocol$/, replacement: resolve(import.meta.dirname, '../../protocol/src/index.ts') },
    ];
    config.optimizeDeps ??= {};
    config.optimizeDeps.include = [...(config.optimizeDeps.include ?? []), '@copilotkit/angular'];
    config.css = { ...config.css, postcss: { plugins: [tailwind()] } };
    return config;
  },
};

export default config;
