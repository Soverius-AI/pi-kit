import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { mkdtempDisposableSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { onTestFinished, vi } from 'vitest';
import type { LiteLlmService } from '../setup/litellm.service';
import { PiPluginService } from './pi-plugin.service';
import { PiSessionService } from './pi-session.service';
import { ThreadProtectionTesting } from './thread-protection.testing';
import { TrustService } from './trust.service';

// Resolve the installed SDK through Vitest's loader. The session itself stays real.
vi.mock('./load-pi', () => ({
  loadPi: () => import('@earendil-works/pi-coding-agent'),
  loadPiMcp: () => import('@earendil-works/pi-mcp'),
}));

export function makeSessions({
  trust = new TrustService(),
  plugins = new PiPluginService(),
  protection = ThreadProtectionTesting.bypass(),
} = {}) {
  return new PiSessionService(
    trust,
    plugins,
    { refreshCatalog: async () => undefined } as unknown as LiteLlmService,
    protection,
  );
}

/** A local answer should settle before the next event loop turn. */
export const settlesNow = (promise: Promise<unknown>): Promise<boolean> =>
  Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>((resolve) => setImmediate(() => resolve(false))),
  ]);

export function sessionFixture() {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'pk-session-'));
  onTestFinished(() => dir.remove());
  const base = dir.path;
  const agent = join(base, 'agent');
  mkdirSync(agent);
  vi.stubEnv('PI_CODING_AGENT_DIR', agent);
  vi.stubEnv('PI_OFFLINE', '1');
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const sessions = makeSessions();
  onTestFinished(() => sessions.onModuleDestroy());
  function configure(
    providers: Record<string, unknown>,
    settings: { defaultProvider: string; defaultModel: string; enabledModels?: string[] },
  ) {
    writeFileSync(join(agent, 'models.json'), JSON.stringify({ providers }));
    writeFileSync(join(agent, 'settings.json'), JSON.stringify(settings));
  }
  return { base, agent, sessions, id: randomUUID(), configure };
}

export function provider(baseUrl: string, apiKey: string, id: string, input?: string[]) {
  return { baseUrl, api: 'openai-completions', apiKey, models: [{ id, input, contextWindow: 8192 }] };
}

export async function serveModel(
  answer: (body: unknown, headers: { authorization?: string }) => string = () => 'Done.',
) {
  const { startFakeModel } = await import(new URL('../../../../e2e/support/fake-model.mjs', import.meta.url).href);
  const model: { url: string; requests: unknown[]; stop(): Promise<void> } = await startFakeModel({ answer });
  onTestFinished(() => model.stop());
  return model;
}
