import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export class PinnedImages {
  static pin = /[\w./-]+:[\w.-]+@sha256:[0-9a-f]{64}/g;
  static sources = ['remote/compose.coolify.yaml', 'remote/Dockerfile', 'runner/Dockerfile'];

  static read() {
    const images = PinnedImages.sources.flatMap(
      (source) =>
        readFileSync(fileURLToPath(new URL(`../${source}`, import.meta.url)), 'utf8').match(PinnedImages.pin) ?? [],
    );
    return {
      postgres: PinnedImages.single(images, 'postgres'),
      keycloak: PinnedImages.single(images, 'quay.io/keycloak/keycloak'),
      node: PinnedImages.single(images, 'node'),
    };
  }

  static single(images, repository) {
    const pins = new Set(images.filter((image) => image.startsWith(repository + ':')));
    assert.equal(pins.size, 1, `${PinnedImages.sources.join(', ')} should pin ${repository} to one digest.`);
    return [...pins][0];
  }

  static environment() {
    const { postgres, keycloak } = PinnedImages.read();
    return { PI_KIT_REMOTE_TEST_POSTGRES_IMAGE: postgres, PI_KIT_REMOTE_TEST_KEYCLOAK_IMAGE: keycloak };
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, image] of Object.entries(PinnedImages.read())) console.log(`${name}=${image}`);
}
