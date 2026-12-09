import type { LocalTestResult } from '@pi-kit/protocol';
import { WorkspaceSettingsResultSchema } from '@pi-kit/remote-protocol';
import { describe, expect, it } from 'vitest';
import type { PiConfigService } from '../pi/pi-config.service';
import type { SetupService } from '../setup/setup.service';
import { LocalServerAddress } from './local-server-address';
import { WorkspaceLocalServer } from './workspace-local-server';

class Server {
  readonly calls: unknown[] = [];
  tested: LocalTestResult = {
    ok: true,
    kind: 'ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['qwen3:8b', 'llama3.2'],
  };
  locality: Record<string, 'local' | 'remote'> = {};
  readonly actions: WorkspaceLocalServer;

  constructor() {
    this.actions = new WorkspaceLocalServer(
      {
        testLocal: async (baseUrl: string) => {
          this.calls.push(['test', baseUrl]);
          return this.tested;
        },
        saveLocal: async (input: { provider: string; baseUrl: string; models: string[] }) => {
          this.calls.push(['save', input]);
          return { provider: input.provider, models: input.models.length, path: '/home/dev/.pi/agent/models.json' };
        },
      } as unknown as SetupService,
      { providerLocality: async (provider: string) => this.locality[provider] } as unknown as PiConfigService,
    );
  }
}

describe('WorkspaceLocalServer', () => {
  it('tests the normalized address and returns the reachable models', async () => {
    const server = new Server();
    const result = await server.actions.execute({ action: 'localServerTest', baseUrl: '127.0.0.1:11434' });
    expect(result).toEqual({
      kind: 'localServerTest',
      ok: true,
      server: 'ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      models: ['qwen3:8b', 'llama3.2'],
    });
    expect(WorkspaceSettingsResultSchema.parse(result)).toEqual(result);
    expect(server.calls).toEqual([['test', 'http://127.0.0.1:11434/v1']]);
  });

  it('reports a server that does not answer as a result, not a failure', async () => {
    const server = new Server();
    server.tested = {
      ok: false,
      baseUrl: 'http://127.0.0.1:8080/v1',
      models: [],
      error: 'Nothing is listening there.',
    };
    await expect(
      server.actions.execute({ action: 'localServerTest', baseUrl: 'http://127.0.0.1:8080' }),
    ).resolves.toEqual({
      kind: 'localServerTest',
      ok: false,
      baseUrl: 'http://127.0.0.1:8080/v1',
      models: [],
      error: 'Nothing is listening there.',
    });
  });

  it('keeps the reply within the relay limits', async () => {
    const server = new Server();
    server.tested = {
      ...server.tested,
      models: ['x'.repeat(201), ...Array.from({ length: 250 }, (_, index) => `model-${index}`)],
      error: 'e'.repeat(400),
    };
    const result = await server.actions.execute({ action: 'localServerTest', baseUrl: 'http://localhost:11434' });
    expect(result).toMatchObject({ kind: 'localServerTest', error: 'e'.repeat(300) });
    expect(result.kind === 'localServerTest' && result.models).toHaveLength(200);
    expect(result.kind === 'localServerTest' && result.models[0]).toBe('model-0');
    expect(() => WorkspaceSettingsResultSchema.parse(result)).not.toThrow();
  });

  it.each([
    ['https://api.openai.com/v1', LocalServerAddress.NOT_LOCAL],
    ['http://user:secret@127.0.0.1:8080', LocalServerAddress.CREDENTIALS],
    ['ftp://127.0.0.1', 'The address must start with http:// or https://.'],
  ])('never contacts %s', async (baseUrl, message) => {
    const server = new Server();
    await expect(server.actions.execute({ action: 'localServerTest', baseUrl })).rejects.toThrow(message);
    await expect(server.actions.execute({ action: 'localServerSave', baseUrl, models: ['qwen3:8b'] })).rejects.toThrow(
      message,
    );
    expect(server.calls).toEqual([]);
  });

  it('saves under the name of the server it recognised and leaves the file path out of the reply', async () => {
    const server = new Server();
    const result = await server.actions.execute({
      action: 'localServerSave',
      baseUrl: 'http://127.0.0.1:11434',
      models: ['qwen3:8b'],
    });
    expect(result).toEqual({ kind: 'localServerSaved', provider: 'ollama', models: 1 });
    expect(server.calls.at(-1)).toEqual([
      'save',
      { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen3:8b'] },
    ]);
  });

  it('saves under the chosen name, also over a provider that is already local', async () => {
    const server = new Server();
    server.locality = { studio: 'local' };
    await expect(
      server.actions.execute({
        action: 'localServerSave',
        provider: 'studio',
        baseUrl: 'http://studio.local:1234/v1',
        models: ['a', 'b'],
      }),
    ).resolves.toEqual({ kind: 'localServerSaved', provider: 'studio', models: 2 });
  });

  it('does not point an existing provider that is not local at another address', async () => {
    const server = new Server();
    server.locality = { openai: 'remote' };
    await expect(
      server.actions.execute({
        action: 'localServerSave',
        provider: 'openai',
        baseUrl: 'http://192.168.1.66:8080',
        models: ['gpt'],
      }),
    ).rejects.toThrow('That provider name is taken. Choose another name.');
    expect(server.calls.some((call) => Array.isArray(call) && call[0] === 'save')).toBe(false);
  });
});
