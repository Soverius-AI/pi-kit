import '../app/telemetry-off';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { firstValueFrom, toArray } from 'rxjs';
import { expect, it, onTestFinished, vi } from 'vitest';
import { PiPluginService } from '../pi/pi-plugin.service';
import { PiSessionService } from '../pi/pi-session.service';
import { RunPolicyScope } from '../pi/run-policy';
import { ThreadProtectionTesting } from '../pi/thread-protection.testing';
import { TrustService } from '../pi/trust.service';
import { PiAgent } from './pi-agent';
import { piHarness, setupEngineHost } from './testing/engine-host.testing';

vi.mock('../pi/load-pi', () => ({
  loadPi: () => import('@earendil-works/pi-coding-agent'),
  loadPiMcp: () => import('@earendil-works/pi-mcp'),
}));
const { startFakeModel } = await import(new URL('../../../../e2e/support/fake-model.mjs', import.meta.url).href);

it.each([
  ['legacy', 'local'],
  ['legacy', 'gateway'],
  ['structured', 'gateway'],
])(
  'reopens a Pi session and applies a %s edit once under the %s policy',
  async (format, provider) => {
    const sessions = new PiSessionService(
      new TrustService(),
      new PiPluginService(),
      { refreshCatalog: async () => undefined },
      ThreadProtectionTesting.bypass(),
    );
    const host = await setupEngineHost(sessions);
    const { threadId } = host;
    const model = await startFakeModel({ answer: () => 'Done.' });
    onTestFinished(async () => {
      sessions.onModuleDestroy();
      await model.stop();
    });
    vi.stubEnv('PI_OFFLINE', '1');
    const agentDir = join(host.dir, 'agent');
    mkdirSync(agentDir, { recursive: true });
    const local = {
      baseUrl: model.url,
      api: 'openai-completions',
      apiKey: 'computer-key',
      models: [{ id: 'local-model', contextWindow: 8192 }],
    };
    writeFileSync(join(agentDir, 'models.json'), JSON.stringify({ providers: { local, gateway: local } }));
    const setDefault = (defaultProvider: string) =>
      writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ defaultProvider, defaultModel: 'local-model' }));
    setDefault('local');
    await host.threads.patch(threadId, { harness: piHarness });
    const agent = new PiAgent(sessions, {
      defaultCwd: host.cwd,
      carry: new Map(),
      threads: host.threads,
      relayMcp: async () => undefined,
      beforePrompt: (id) => host.runner.beforePrompt(id),
      signalFor: (id) => host.runner.signalFor(id),
    });
    const run = async (text: string, forwardedProps: object = {}) => {
      const request = host.request(text, { forwardedProps });
      const events = await firstValueFrom(host.runner.run({ ...request, agent }).pipe(toArray()));
      expect(events.at(-1)).toMatchObject({ type: 'RUN_FINISHED' });
      return events;
    };
    await run('first');
    await run('second');
    const { rows, revision } = await host.tree.tree(threadId);
    const turnId = rows.find((row) => row.preview === 'second')!.id;
    const props =
      format === 'legacy'
        ? { piKitBranchFrom: turnId }
        : { piKitBranch: { turnId, cut: 'before', expectedRevision: revision } };

    // Reopening under a different policy appends a model_change before Pi navigates the tree.
    sessions.dispose(threadId);
    setDefault(provider);
    const events = await RunPolicyScope.relayed.run(true, () =>
      RunPolicyScope.run({ keys: { [provider]: 'team-key' }, localModelsDisabled: true, adoptDefaultModel: true }, () =>
        run('replacement', props),
      ),
    );
    expect(events.filter((event) => event.metadata?.['piKitBranchMessage'])).toHaveLength(1);
    expect(sessions.entry(threadId, turnId)).toBeDefined();
    expect(await host.turnTexts()).toEqual(['first', 'replacement']);
    expect(model.requests).toHaveLength(3);
  },
  20000,
);
