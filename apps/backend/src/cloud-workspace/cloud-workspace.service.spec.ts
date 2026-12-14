import type { RemoteTeamPolicy } from '@pi-kit/remote-protocol';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackendConfig } from '../app/config';
import type { CloudRunPolicy } from '../cloud-host/cloud-run-policy';
import type { CloudSkills } from '../cloud-host/cloud-skills.service';
import type { ThreadsRepository } from '../db/threads.repository';
import type { PiConfigService } from '../pi/pi-config.service';
import type { ResourcesService } from '../pi/resources.service';
import type { TrustService } from '../pi/trust.service';
import type { ThreadsService } from '../threads/threads.service';
import { CloudWorkspaceService } from './cloud-workspace.service';
import type { WorkspaceCheckoutService } from './workspace-checkout.service';

const pi = vi.hoisted(() => ({
  models: [
    { provider: 'anthropic', id: 'claude', baseUrl: 'https://api.anthropic.com' },
    { provider: 'openai', id: 'gpt', baseUrl: 'https://api.openai.com/v1' },
    { provider: 'llama-swap', id: 'qwen', baseUrl: 'http://127.0.0.1:8080/v1' },
    { provider: 'bare', id: 'keyless', baseUrl: 'http://127.0.0.1:9000/v1' },
  ],
  asked: [] as { provider: string; apiKey?: string }[],
}));

vi.mock('../pi/load-pi', () => ({ loadPi: async () => ({}) }));
vi.mock('../pi/model-runtime', () => ({
  createModelRuntime: async () => ({
    getModel: (provider: string, id: string) =>
      pi.models.find((model) => model.provider === provider && model.id === id),
    getAuth: async ({ provider }: { provider: string }, options: { apiKey?: string }) => {
      pi.asked.push({ provider, ...(options.apiKey ? { apiKey: options.apiKey } : {}) });
      const apiKey = options.apiKey ?? (provider === 'bare' ? undefined : `host-${provider}`);
      return { auth: { apiKey } };
    },
  }),
}));

class Workspace {
  static readonly team = { requiredSkills: [], keys: { anthropic: 'team-key' } };

  readonly root = realpathSync(mkdtempSync(join(tmpdir(), 'pi-kit-cloud-workspace-')));
  readonly agent = join(this.root, 'agent');
  defaultModel: { provider?: string; model?: string } = { provider: 'llama-swap', model: 'qwen' };
  localModelsDisabled = false;
  agents: { id: string; name: string }[] = [];
  externalTrust = true;
  readonly service: CloudWorkspaceService;

  constructor() {
    mkdirSync(join(this.root, 'app'));
    mkdirSync(this.agent);
    const config = {
      dataDir: join(this.root, 'data'),
      defaultCwd: this.root,
      agentDir: this.agent,
    } as BackendConfig;
    this.service = new CloudWorkspaceService(
      config,
      { current: { workspace: { projects: ['app'] } } },
      {} as ThreadsService,
      {} as ThreadsRepository,
      {
        state: async () => ({ status: 'trusted' }),
        allowsExternalAgent: async () => this.externalTrust,
      } as unknown as TrustService,
      {
        settings: async () => ({
          defaultProvider: this.defaultModel.provider,
          defaultModel: this.defaultModel.model,
        }),
      } as unknown as PiConfigService,
      { overview: async () => ({ items: [], errors: [] }) } as unknown as ResourcesService,
      {
        available: async () => false,
        gitOrigin: () => undefined,
        pendingProject: () => undefined,
      } as unknown as WorkspaceCheckoutService,
      {} as CloudSkills,
      Object.defineProperty(
        {
          agents: () => this.agents,
          credentials: ({ keys }: { keys: Record<string, string> }) => ({
            keys,
            ...(this.localModelsDisabled ? { localModelsDisabled: true } : {}),
          }),
        },
        'localModelsDisabled',
        { get: () => this.localModelsDisabled },
      ) as unknown as CloudRunPolicy,
    );
  }

  async issues(provider: string, model: string, policy: RemoteTeamPolicy = Workspace.team): Promise<string[]> {
    this.defaultModel = { provider, model };
    return (await this.service.check('app', policy)).issues;
  }

  providers(providers: Record<string, unknown>): void {
    writeFileSync(join(this.agent, 'models.json'), JSON.stringify({ providers }));
  }
}

describe('CloudWorkspaceService', () => {
  let workspace: Workspace;
  beforeEach(() => {
    pi.asked.length = 0;
    workspace = new Workspace();
  });

  it('requires both ACP grants and folder trust, and never uses Pi credentials for ACP', async () => {
    const policy = { ...Workspace.team, acpAllowed: true as const };
    workspace.defaultModel = {};
    const check = (team: RemoteTeamPolicy) => workspace.service.check('app', team, 'claude');
    await expect(check(policy)).rejects.toThrow('unavailable');
    workspace.agents = [{ id: 'claude', name: 'Claude Code' }];
    await expect(check(Workspace.team)).rejects.toThrow('unavailable');
    await expect(check({ ...policy, requiredSkills: ['required'] })).rejects.toThrow('unavailable');
    await expect(check(policy)).resolves.toEqual({ model: 'Claude Code', issues: [] });
    workspace.externalTrust = false;
    await expect(check(policy)).rejects.toThrow('unavailable');
    expect(pi.asked).toEqual([]);
  });
  afterEach(() => {
    rmSync(workspace.root, { recursive: true, force: true });
  });

  describe('project check', () => {
    it('accepts a local default model with the computer’s own credential although the team has keys', async () => {
      await expect(workspace.issues('llama-swap', 'qwen')).resolves.toEqual([]);
      expect(pi.asked).toEqual([{ provider: 'llama-swap' }]);
    });

    it('checks a keyed default model with the team key', async () => {
      await expect(workspace.issues('anthropic', 'claude')).resolves.toEqual([]);
      expect(pi.asked).toEqual([{ provider: 'anthropic', apiKey: 'team-key' }]);
    });

    it('asks for a team credential when the default model is neither keyed nor local', async () => {
      await expect(workspace.issues('openai', 'gpt')).resolves.toEqual([
        'Add a team credential for the workspace’s default model provider.',
      ]);
      expect(pi.asked).toEqual([]);
    });

    it('asks for a credential when the computer has none for the model', async () => {
      await expect(workspace.issues('bare', 'keyless')).resolves.toEqual([
        'Configure a credential for the workspace’s default model.',
      ]);
      await expect(workspace.issues('openai', 'gpt', { requiredSkills: [], keys: {} })).resolves.toEqual([]);
    });

    it('reports a local default model once the team turned local models off', async () => {
      workspace.localModelsDisabled = true;
      await expect(workspace.issues('llama-swap', 'qwen')).resolves.toEqual([
        'The team has turned local models off. Choose another default model.',
      ]);
      await expect(workspace.issues('llama-swap', 'qwen', { requiredSkills: [], keys: {} })).resolves.toEqual([
        'The team has turned local models off. Choose another default model.',
      ]);
      await expect(workspace.issues('anthropic', 'claude')).resolves.toEqual([]);
    });

    it('keeps the earlier findings for a missing default or model', async () => {
      await expect(workspace.issues('anthropic', 'gone')).resolves.toEqual([
        'The configured default model is unavailable on this workspace.',
      ]);
      workspace.defaultModel = {};
      await expect(workspace.service.check('app', Workspace.team)).resolves.toEqual({
        model: null,
        issues: ['Set a default model in the workspace configuration.'],
      });
    });
  });

  describe('setup', () => {
    it('reports the ids of local providers and that local models can be set up from Cloud', async () => {
      workspace.providers({
        'llama-swap': { baseUrl: 'http://127.0.0.1:8080/v1', apiKey: 'local' },
        studio: { baseUrl: 'http://studio.local:1234/v1' },
        gateway: { baseUrl: 'https://models.example.com/v1', apiKey: 'secret' },
        'Not An Id': { baseUrl: 'http://127.0.0.1:1/v1' },
        builtin: { models: [] },
      });
      await expect(workspace.service.setup()).resolves.toMatchObject({
        canConfigure: true,
        canSetUpLocalModels: true,
        localProviders: ['llama-swap', 'studio'],
        projects: ['app'],
      });
    });

    it('reports no local providers without a models file, with a broken one, or once the team turned them off', async () => {
      await expect(workspace.service.setup()).resolves.toMatchObject({ localProviders: [] });
      writeFileSync(join(workspace.agent, 'models.json'), '{ broken');
      await expect(workspace.service.setup()).resolves.toMatchObject({ localProviders: [] });
      workspace.providers({ 'llama-swap': { baseUrl: 'http://127.0.0.1:8080/v1' } });
      workspace.localModelsDisabled = true;
      await expect(workspace.service.setup()).resolves.toMatchObject({ localProviders: [] });
    });

    it('reports at most 32 local providers', async () => {
      workspace.providers(
        Object.fromEntries(
          Array.from({ length: 40 }, (_, index) => [`local-${index}`, { baseUrl: 'http://127.0.0.1:8080/v1' }]),
        ),
      );
      expect((await workspace.service.setup()).localProviders).toHaveLength(32);
    });
  });
});
