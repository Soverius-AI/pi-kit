import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const lib = (name: string) => fileURLToPath(new URL(`../../libs/shared/${name}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@pi-kit/protocol/session': fileURLToPath(new URL('../../libs/shared/protocol/src/session.ts', import.meta.url)),
      '@pi-kit/protocol/workspace': fileURLToPath(
        new URL('../../libs/shared/protocol/src/workspace.ts', import.meta.url),
      ),
      '@pi-kit/protocol/packages': fileURLToPath(
        new URL('../../libs/shared/protocol/src/packages.ts', import.meta.url),
      ),
      '@pi-kit/protocol': lib('protocol'),
      '@pi-kit/i18n/locales': fileURLToPath(new URL('../../libs/shared/i18n/src/locales.ts', import.meta.url)),
      '@pi-kit/remote-protocol': lib('remote-protocol'),
      '@pi-kit/hardened-git': lib('hardened-git'),
      '@pi-kit/pi-adapter': lib('pi-adapter'),
      '@pi-kit/secret-store': lib('secret-store'),
      '@pi-kit/service-host': lib('service-host'),
      '@pi-kit/api/generated': fileURLToPath(new URL('../../libs/shared/api/src/generated/index.ts', import.meta.url)),
      '@pi-kit/api/transport': fileURLToPath(new URL('../../libs/shared/api/src/lib/typed-client.ts', import.meta.url)),
      '@pi-kit/sandbox/durable': fileURLToPath(new URL('../../packages/pi-sandbox/dist/durable.js', import.meta.url)),
    },
  },
  test: { include: ['src/**/*.spec.ts'], environment: 'node' },
});
