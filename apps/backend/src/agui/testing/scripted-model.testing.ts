import { join } from 'node:path';
import { vi } from 'vitest';
import * as loader from '../../pi/load-pi';
import * as models from '../../pi/model-runtime';

/** The run options that select the scripted model. */
export const provider = { forwardedProps: { harnessOptions: { model: 'offline/test' } } };

/**
 * Put a scripted model behind the model runtime for one test and return the contexts it is called with. By default it
 * calls Bash once and then answers. With `steps`, each turn makes the next batch of tool calls on a real runtime under
 * `dir`, so that extensions and MCP servers load. `selected` collects the provider of every call.
 */
export async function scriptedModel(
  dir: string,
  selected?: string[],
  steps?: { name: string; arguments: Record<string, unknown> }[][],
) {
  const model = { provider: 'offline', id: 'test', api: 'fake', contextWindow: 128000 };
  const contexts: unknown[] = [];
  vi.spyOn(loader, 'loadPi').mockResolvedValue(await import('@earendil-works/pi-coding-agent'));
  const mock = {
    getAuth: vi.fn(),
    checkAuth: vi.fn(),
    getAvailableSnapshot: () => [
      model,
      { ...model, provider: 'custom' },
      { ...model, provider: 'router', api: 'pi-virtual' },
    ],
    async *streamSimple(model: { provider: string; id: string; api: string }, context: unknown) {
      selected?.push(model.provider);
      contexts.push(context);
      const batch = steps?.shift();
      const call = steps ? !!batch : contexts.length === 1;
      const reason = call ? 'toolUse' : 'stop';
      const content = batch
        ? batch.map((part, index) => ({ type: 'toolCall', id: 'step-' + contexts.length + '-' + index, ...part }))
        : call
          ? [
              {
                type: 'toolCall',
                id: 'one',
                name: 'bash',
                arguments: { command: 'printf test-ok', description: 'Read the fixture' },
              },
            ]
          : [{ type: 'text', text: 'done' }];
      yield {
        type: 'done',
        reason,
        message: {
          role: 'assistant',
          content,
          model: model.id,
          api: model.api,
          provider: model.provider,
          usage: {
            input: 8,
            cacheRead: 2,
            cacheWrite: 1,
            output: 4,
            totalTokens: 15,
            cost: { input: 0.01, output: 0.01, cacheRead: 0, cacheWrite: 0, total: 0.02 },
          },
          timestamp: Date.now(),
          stopReason: reason,
        },
      };
    },
  };
  if (steps) {
    vi.spyOn(loader, 'loadPiMcp').mockResolvedValue(await import('@earendil-works/pi-mcp'));
    const sdk = await loader.loadPi();
    const runtime = await sdk.ModelRuntime.create({
      authPath: join(dir, 'agent', 'auth.json'),
      modelsPath: null,
      modelsStorePath: join(dir, 'store.json'),
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    runtime.registerProvider('offline', {
      apiKey: 'dummy',
      api: 'openai-completions',
      baseUrl: 'http://127.0.0.1:1/v1',
      models: [
        {
          id: 'test',
          name: 'test',
          reasoning: false,
          input: ['text', 'image'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 128000,
          maxTokens: 512,
        },
      ],
    });
    Object.assign(runtime, { streamSimple: mock.streamSimple });
    vi.spyOn(models, 'createModelRuntime').mockResolvedValue(runtime);
  } else vi.spyOn(models, 'createModelRuntime').mockResolvedValue(mock as never);
  return contexts;
}
