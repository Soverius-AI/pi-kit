import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiteLlmService } from '../setup/litellm.service';
import { PiPluginService } from './pi-plugin.service';
import { PiSessionService } from './pi-session.service';
import { ThreadProtectionTesting } from './thread-protection.testing';
import { TrustService } from './trust.service';

vi.mock('./load-pi', () => ({
  loadPi: () => import('@earendil-works/pi-coding-agent'),
  loadPiMcp: () => import('@earendil-works/pi-mcp'),
}));
const { startFakeModel } = await import(new URL('../../../../e2e/support/fake-model.mjs', import.meta.url).href);

describe('PiSessionService.navigate', () => {
  let base: string;
  let sessions: PiSessionService;
  let id: string;
  let model: { url: string; stop(): Promise<void> };

  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), 'pk-session-navigate-'));
    const agent = join(base, 'agent');
    mkdirSync(agent);
    vi.stubEnv('PI_CODING_AGENT_DIR', agent);
    vi.stubEnv('PI_OFFLINE', '1');
    model = await startFakeModel({ answer: () => 'Done.' });
    writeFileSync(
      join(agent, 'models.json'),
      JSON.stringify({
        providers: {
          local: {
            baseUrl: model.url,
            api: 'openai-completions',
            apiKey: 'computer-key',
            models: [{ id: 'local-model', contextWindow: 8192 }],
          },
        },
      }),
    );
    writeFileSync(
      join(agent, 'settings.json'),
      JSON.stringify({ defaultProvider: 'local', defaultModel: 'local-model' }),
    );
    sessions = new PiSessionService(
      new TrustService(),
      new PiPluginService(),
      { refreshCatalog: async () => undefined } as unknown as LiteLlmService,
      ThreadProtectionTesting.bypass(),
    );
    id = randomUUID();
    await sessions.open(id, { cwd: base });
  });

  afterEach(async () => {
    sessions?.onModuleDestroy();
    await model?.stop();
    vi.unstubAllEnvs();
    rmSync(base, { recursive: true, force: true });
  });

  it('answers once the leaf moved, without waiting for those who listen to the tree', async () => {
    await sessions.prompt(id, 'Begin.');
    const first = sessions.branch(id).entries.find((entry) => entry.type === 'message');
    if (!first) throw new Error('The session has no message to go back to.');
    const told: string[] = [];
    sessions.onTreeChanged((threadId) => {
      told.push(threadId);
      return new Promise<void>(() => undefined) as unknown as void;
    });
    const unpublished = await sessions.navigate(id, first.id, { publish: false });
    expect(unpublished.cancelled).toBe(false);
    expect(told).toEqual([]);
    const moved = await Promise.race([
      sessions.navigate(id, first.id),
      new Promise<'waited'>((resolve) => setTimeout(() => resolve('waited'), 2000)),
    ]);
    expect(moved).toMatchObject({ cancelled: false });
    expect(told).toEqual([id]);
  });
});
