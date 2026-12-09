import { BadRequestException } from '@nestjs/common';
import type { ModelList } from '@pi-kit/protocol';
import type { RemoteTeamPolicy } from '@pi-kit/remote-protocol';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { PiSessionService } from '../pi/pi-session.service';
import type { ThreadsService } from '../threads/threads.service';
import type { CloudHostPolicy } from './cloud-host-policy.service';
import { CloudModelsController } from './cloud-models.controller';
import { CloudRunPolicy } from './cloud-run-policy';
import type { CloudSkills } from './cloud-skills.service';

class Computer {
  static readonly thread = 'thread-1';
  static readonly team: RemoteTeamPolicy = { requiredSkills: [], keys: { anthropic: 'team-key' } };
  static readonly list: ModelList = {
    models: ['anthropic', 'openai', 'llama-swap'].map((provider) => ({
      provider,
      id: `${provider}-model`,
      name: provider,
      contextWindow: 8192,
      reasoning: false,
      levels: [],
    })),
    providers: [
      { id: 'anthropic', name: 'Anthropic', kind: 'api-key' },
      { id: 'openai', name: 'OpenAI', kind: 'api-key' },
      { id: 'llama-swap', name: 'llama-swap', kind: 'local', address: '127.0.0.1:8080' },
    ],
    current: { provider: 'anthropic', id: 'anthropic-model' },
    thinkingLevel: 'off',
    thinkingLevels: [],
    pinned: [],
    defaults: {},
  };

  localModelsDisabled = false;
  readonly changes: unknown[] = [];
  readonly controller: CloudModelsController;

  constructor() {
    const sessions = {
      usePolicySource: () => undefined,
      models: async () => Computer.list,
      isStreaming: () => false,
      pendingDialogs: () => [],
      setModel: async (_thread: string, change: unknown) => {
        this.changes.push(change);
      },
    } as unknown as PiSessionService;
    this.controller = new CloudModelsController(
      { openSession: async () => undefined } as unknown as ThreadsService,
      sessions,
      new CloudRunPolicy(
        { current: { workspace: { projects: [] } } },
        Object.defineProperty({}, 'localModelsDisabled', {
          get: () => this.localModelsDisabled,
        }) as unknown as CloudHostPolicy,
        {} as CloudSkills,
        sessions,
      ),
    );
  }

  async providers(policy = Computer.team): Promise<string[]> {
    const catalog = await this.controller.models({
      policy,
      command: { type: 'models', threadId: Computer.thread },
    });
    return catalog.providers.map(({ id }) => id);
  }

  choose(provider: string, policy = Computer.team) {
    return this.controller.models({
      policy,
      command: {
        type: 'setModel',
        threadId: Computer.thread,
        operationId: randomUUID(),
        provider,
        modelId: `${provider}-model`,
      },
    });
  }
}

describe('CloudModelsController', () => {
  it('lists keyed and local providers when the team has keys', async () => {
    await expect(new Computer().providers()).resolves.toEqual(['anthropic', 'llama-swap']);
  });

  it('changes the model to a local provider although the team has no key for it', async () => {
    const computer = new Computer();
    await expect(computer.choose('llama-swap')).resolves.toMatchObject({ models: expect.any(Array) });
    expect(computer.changes).toEqual([{ provider: 'llama-swap', modelId: 'llama-swap-model' }]);
  });

  it('refuses a provider that is neither keyed nor local', async () => {
    const computer = new Computer();
    await expect(computer.choose('openai')).rejects.toThrow(
      new BadRequestException('This provider is unavailable under the team policy.'),
    );
    expect(computer.changes).toEqual([]);
  });

  it('hides and refuses local providers once the team turned local models off', async () => {
    const computer = new Computer();
    computer.localModelsDisabled = true;
    await expect(computer.providers()).resolves.toEqual(['anthropic']);
    await expect(computer.providers({ requiredSkills: [], keys: {} })).resolves.toEqual(['anthropic', 'openai']);
    await expect(computer.choose('llama-swap')).rejects.toThrow('This provider is unavailable under the team policy.');
    await expect(computer.choose('llama-swap', { requiredSkills: [], keys: {} })).rejects.toThrow(
      'This provider is unavailable under the team policy.',
    );
    expect(computer.changes).toEqual([]);
  });

  it('leaves the catalog and the choice alone when the team has no keys', async () => {
    const computer = new Computer();
    const open: RemoteTeamPolicy = { requiredSkills: [], keys: {} };
    await expect(computer.providers(open)).resolves.toEqual(['anthropic', 'openai', 'llama-swap']);
    await computer.choose('openai', open);
    expect(computer.changes).toEqual([{ provider: 'openai', modelId: 'openai-model' }]);
  });
});
