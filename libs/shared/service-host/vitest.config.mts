import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: {
      '@pi-kit/protocol/session': fileURLToPath(new URL('../protocol/src/session.ts', import.meta.url)),
      '@pi-kit/protocol/workspace': fileURLToPath(new URL('../protocol/src/workspace.ts', import.meta.url)),
      '@pi-kit/protocol/packages': fileURLToPath(new URL('../protocol/src/packages.ts', import.meta.url)),
      '@pi-kit/protocol': fileURLToPath(new URL('../protocol/src/index.ts', import.meta.url)),
      '@pi-kit/i18n/locales': fileURLToPath(new URL('../i18n/src/locales.ts', import.meta.url)),
      '@pi-kit/remote-protocol': fileURLToPath(new URL('../remote-protocol/src/index.ts', import.meta.url)),
      '@pi-kit/api/generated': fileURLToPath(new URL('../api/src/generated/index.ts', import.meta.url)),
      '@pi-kit/api/transport': fileURLToPath(new URL('../api/src/lib/typed-client.ts', import.meta.url)),
    },
  },
  test: { include: ['src/**/*.spec.ts'], environment: 'node' },
});
