import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { CloudLinkStore } from './cloud-link-store';

it('enables a scoped workspace for an existing native Cloud enrollment', async () => {
  const data = await mkdtemp(join(tmpdir(), 'pikit-native-cloud-'));
  const profile = join(data, 'cloud-host');
  const backend = join(data, 'backend', 'main.js');
  const id = randomUUID();
  try {
    const unlinked = new CloudLinkStore(data, backend, () => undefined);
    expect(unlinked.connectorEnvironment()).toBeUndefined();
    expect(unlinked.link()).toBeNull();
    await mkdir(profile);
    const key = randomBytes(32).toString('base64url');
    await writeFile(
      join(profile, 'connection.json'),
      JSON.stringify({ origin: 'https://cloud.example.test', id, key }),
      { mode: 0o600 },
    );

    const host = new CloudLinkStore(data, backend, () => undefined);
    expect(host.connectorEnvironment()).toMatchObject({
      PI_KIT_WORKSPACE: '1',
      PI_KIT_WORKSPACE_ROOT: join(data, 'cloud-workspaces', id),
    });
    expect(host.link()).toEqual({
      origin: 'https://cloud.example.test',
      id,
      key,
      workspaceRoot: join(data, 'cloud-workspaces', id),
    });
    await host.disconnect();
    expect(host.connectorEnvironment()).toBeUndefined();
    expect(host.link()).toBeNull();
  } finally {
    await rm(data, { recursive: true, force: true });
  }
});

it('writes what the connector reports on its error stream to the host log, one bounded line each', async () => {
  const data = await mkdtemp(join(tmpdir(), 'pikit-native-cloud-'));
  const backend = join(data, 'backend', 'main.js');
  const logged: string[] = [];
  try {
    await mkdir(join(data, 'cloud-host'));
    await mkdir(join(data, 'backend'));
    await writeFile(
      join(data, 'cloud-host', 'connection.json'),
      JSON.stringify({ origin: 'https://cloud.example.test', id: randomUUID(), key: 'k'.repeat(43) }),
    );
    await writeFile(
      join(data, 'backend', 'remote-connector.cjs'),
      [
        "console.log('not an error');",
        "console.error('[remote-connector] relay: Unexpected server response: 401');",
        `console.error('${'x'.repeat(900)}');`,
        'setInterval(() => undefined, 1000);',
      ].join('\n'),
    );
    const host = new CloudLinkStore(data, backend, (line) => logged.push(line));
    host.start({ url: 'http://127.0.0.1:1', port: 1, token: 't'.repeat(32) });
    try {
      await vi.waitFor(() => expect(logged).toHaveLength(2), { timeout: 10_000 });
    } finally {
      host.stop();
    }
    expect(logged).toEqual([
      'Cloud connector: [remote-connector] relay: Unexpected server response: 401',
      `Cloud connector: ${'x'.repeat(CloudLinkStore.connectorLineLength)}`,
    ]);
  } finally {
    await rm(data, { recursive: true, force: true });
  }
});
