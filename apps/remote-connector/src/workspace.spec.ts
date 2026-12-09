import type {
  RemoteHostResult,
  RemoteWorkspaceCommand,
  RemoteWorkspaceSettingsCommand,
  WorkspaceCloneCommand,
  WorkspaceSettingsInput,
  WorkspaceSettingsResult,
} from '@pi-kit/remote-protocol';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { BackendClient } from './backend-client';
import { Connector } from './testing/connector';
import { FakeBackend, type BackendReply } from './testing/fake-backend';
import { WorkspaceConnector } from './workspace';

class Workspace {
  static readonly route = 'POST /api/internal/cloud/workspace';
  static readonly setupRoute = 'GET /api/internal/cloud/workspace';
  static readonly settingsRoute = 'POST /api/internal/cloud/workspace/configuration';
  static readonly headers = {
    ...Connector.bearer,
    'x-pi-kit-connector': Connector.key,
    'content-type': 'application/json',
  };
  static readonly operation = '0b9d7a52-3c1e-4f6a-8d2b-7e5c4a3f2b1d';
  static readonly thread = '6f1c2a4e-8b7d-4c3a-9e5f-0a1b2c3d4e5f';
  static readonly check: RemoteWorkspaceCommand = { type: 'workspaceCheck', project: 'pi-kit' };
  static readonly settings: RemoteWorkspaceSettingsCommand = {
    type: 'workspaceSettings',
    scope: 'a'.repeat(64),
    input: { action: 'overview' },
  };
  static readonly runtime: WorkspaceSettingsResult = {
    kind: 'localRuntime',
    engine: { llamaSwap: true, llamaServer: true },
    unsupported: {},
    managed: { state: 'running', listen: '127.0.0.1:8080', canStart: false },
    job: {
      id: '4d6f2b1e-9a3c-4f5d-8e7b-1c2d3e4f5a6b',
      kind: 'download',
      state: 'running',
      detail: 'Downloading and verifying the selected file…',
      startedAt: 1_780_000_000_000,
      receivedBytes: 1_073_741_824,
      totalBytes: 5_027_783_488,
      log: [],
      canRetry: false,
      download: { repository: 'unsloth/Qwen3-8B-GGUF', file: 'Qwen3-8B-Q4_K_M.gguf', bytes: 5_027_783_488 },
    },
  };
  static readonly localModels: { input: WorkspaceSettingsInput; result: WorkspaceSettingsResult }[] = [
    {
      input: { action: 'localServerTest', baseUrl: 'http://127.0.0.1:11434' },
      result: {
        kind: 'localServerTest',
        ok: true,
        server: 'ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: ['qwen3:8b'],
      },
    },
    {
      input: { action: 'localServerSave', baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen3:8b'] },
      result: { kind: 'localServerSaved', provider: 'ollama', models: 1 },
    },
    { input: { action: 'localRuntimeStatus' }, result: Workspace.runtime },
    {
      input: { action: 'localRuntimeDownload', selection: 'c'.repeat(64), accept: true },
      result: Workspace.runtime,
    },
    {
      input: { action: 'localRuntimeRemoveModel', modelId: 'd'.repeat(64), accept: true },
      result: { kind: 'localModelRemoved', removedBytes: 5_027_783_488, freeBytes: 417_344_643_904 },
    },
  ];
  static readonly exchanges: { command: RemoteWorkspaceCommand | WorkspaceCloneCommand; result: RemoteHostResult }[] = [
    {
      command: { type: 'workspaceAddProject', project: 'pi-kit', empty: true },
      result: { status: 'workspaceProjectAdded', project: 'pi-kit' },
    },
    {
      command: Workspace.check,
      result: { status: 'workspaceCheck', check: { model: 'anthropic/claude', issues: ['No API key.'] } },
    },
    {
      command: {
        type: 'workspaceCreate',
        input: { project: 'pi-kit', title: 'New session', operationId: Workspace.operation },
      },
      result: { status: 'workspaceCreated', receipt: { thread: Workspace.thread, title: 'New session' } },
    },
    {
      command: {
        type: 'workspaceClone',
        input: { project: 'pi-kit', operationId: Workspace.operation, repository: 'soverius/pi-kit' },
      },
      result: { status: 'workspaceCloneState', progress: { state: 'cloning' } },
    },
    {
      command: { type: 'workspaceCloneStatus', input: { project: 'pi-kit', operationId: Workspace.operation } },
      result: { status: 'workspaceCloneState', progress: { state: 'failed', message: 'Repository not found.' } },
    },
  ];

  static async start(reachable = true): Promise<{ workspace: WorkspaceConnector; backend: FakeBackend }> {
    const backend = await FakeBackend.start();
    if (!reachable) await backend.stop();
    const client = new BackendClient(backend.port, FakeBackend.token, Connector.key);
    return { workspace: new WorkspaceConnector(client), backend };
  }

  static async execute(reply: BackendReply): Promise<RemoteHostResult> {
    const { workspace, backend } = await Workspace.start();
    backend.reply(Workspace.route, reply);
    return workspace.execute(Workspace.check);
  }

  static folder(): string {
    const folder = mkdtempSync(join(tmpdir(), 'remote-connector-'));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    return folder;
  }
}

describe('WorkspaceConnector.execute', () => {
  it.each(Workspace.exchanges)(
    'posts $command.type with the team policy and the connector key and returns $result.status',
    async ({ command, result }) => {
      const { workspace, backend } = await Workspace.start();
      backend.reply(Workspace.route, FakeBackend.json(result));
      await expect(workspace.execute(command, Connector.policy)).resolves.toEqual(result);
      expect(backend.requests).toEqual([
        {
          method: 'POST',
          path: '/api/internal/cloud/workspace',
          headers: Workspace.headers,
          body: { command, policy: Connector.policy },
        },
      ]);
    },
  );

  it('posts a command without a policy as the command alone', async () => {
    const { workspace, backend } = await Workspace.start();
    backend.reply(Workspace.route, FakeBackend.json(Workspace.exchanges[1].result));
    await workspace.execute(Workspace.check);
    expect(backend.requests[0].body).toEqual({ command: Workspace.check });
  });

  it('posts workspace settings with the team policy and the connector key to the configuration endpoint', async () => {
    const { workspace, backend } = await Workspace.start();
    const result = { status: 'workspaceSettings', result: { kind: 'ok' } };
    backend.reply(Workspace.settingsRoute, FakeBackend.json(result));
    await expect(workspace.execute(Workspace.settings, Connector.policy)).resolves.toEqual(result);
    expect(backend.requests).toEqual([
      {
        method: 'POST',
        path: '/api/internal/cloud/workspace/configuration',
        headers: Workspace.headers,
        body: { command: Workspace.settings, policy: Connector.policy },
      },
    ]);
  });

  it.each(Workspace.localModels)(
    'forwards $input.action with the connector key and returns the $result.kind result',
    async ({ input, result }) => {
      const { workspace, backend } = await Workspace.start();
      const command: RemoteWorkspaceSettingsCommand = { ...Workspace.settings, input };
      const reply = { status: 'workspaceSettings', result };
      backend.reply(Workspace.settingsRoute, FakeBackend.json(reply));
      await expect(workspace.execute(command)).resolves.toEqual(reply);
      expect(backend.requests).toEqual([
        {
          method: 'POST',
          path: '/api/internal/cloud/workspace/configuration',
          headers: Workspace.headers,
          body: { command },
        },
      ]);
    },
  );

  it('passes on the sentence and the code of a computer whose team turned local models off', async () => {
    const { workspace, backend } = await Workspace.start();
    const reply = {
      status: 'workspaceSettings',
      result: { kind: 'failure', message: 'The team has turned local models off.', code: 'host.local-models-off' },
    };
    backend.reply(Workspace.settingsRoute, FakeBackend.json(reply));
    await expect(
      workspace.execute({ ...Workspace.settings, input: { action: 'localRuntimeStatus' } }),
    ).resolves.toEqual(reply);
  });

  it('passes on a failure without the code when it does not know the code of the backend', async () => {
    const { workspace, backend } = await Workspace.start();
    const result = { kind: 'failure', message: 'A later refusal.' };
    backend.reply(
      Workspace.settingsRoute,
      FakeBackend.json({ status: 'workspaceSettings', result: { ...result, code: 'host.later' } }),
    );
    const passed = await workspace.execute({ ...Workspace.settings, input: { action: 'localRuntimeStatus' } });
    expect(JSON.parse(JSON.stringify(passed))).toEqual({ status: 'workspaceSettings', result });
  });

  it.each([404, 409])('passes the message of a %i on', async (status) => {
    await expect(
      Workspace.execute(FakeBackend.json({ message: 'The project already exists.' }, status)),
    ).resolves.toEqual({
      status: 'rejected',
      message: 'The project already exists.',
    });
  });

  it.each([
    { name: 'a server error', reply: FakeBackend.json({ message: 'backend detail' }, 500) },
    { name: 'a refused connector key', reply: FakeBackend.json({ message: 'Forbidden.' }, 403) },
    {
      name: 'a conflict with a message over 300 characters',
      reply: FakeBackend.json({ message: 'm'.repeat(301) }, 409),
    },
    { name: 'an error without a JSON body', reply: FakeBackend.text('Bad gateway', 502) },
  ])('answers $name with the fixed unavailable text', async ({ reply }) => {
    await expect(Workspace.execute(reply)).resolves.toEqual({
      status: 'rejected',
      message: 'Workspace session setup is unavailable on this host.',
    });
  });

  it.each([
    { name: 'a success with an unexpected shape', reply: FakeBackend.json({ status: 'workspaceCheck' }) },
    { name: 'a success without a JSON body', reply: FakeBackend.text('<html>proxy</html>') },
  ])('answers $name as a request whose delivery is unknown', async ({ reply }) => {
    await expect(Workspace.execute(reply)).resolves.toEqual({
      status: 'rejected',
      delivery: 'unknown',
      message: 'The workspace did not confirm the request.',
    });
  });

  it('answers an unreachable backend as a request whose delivery is unknown', async () => {
    const { workspace } = await Workspace.start(false);
    await expect(workspace.execute(Workspace.check)).resolves.toEqual({
      status: 'rejected',
      delivery: 'unknown',
      message: 'The workspace did not confirm the request.',
    });
  });
});

describe('WorkspaceConnector.setup', () => {
  it('reads the workspace setup with the connector key', async () => {
    const { workspace, backend } = await Workspace.start();
    const setup = { projects: ['pi-kit'], cloneProjects: ['site'], canConfigure: true };
    backend.reply(Workspace.setupRoute, FakeBackend.json(setup));
    await expect(workspace.setup()).resolves.toEqual(setup);
    expect(backend.requests).toEqual([
      { method: 'GET', path: '/api/internal/cloud/workspace', headers: Workspace.headers },
    ]);
  });

  it.each([
    { name: 'an error status', reply: FakeBackend.json({ message: 'backend detail' }, 500) },
    { name: 'an unexpected shape', reply: FakeBackend.json({ projects: ['not a project name'] }) },
  ])('has no setup when the backend answers with $name', async ({ reply }) => {
    const { workspace, backend } = await Workspace.start();
    backend.reply(Workspace.setupRoute, reply);
    await expect(workspace.setup()).resolves.toBeUndefined();
  });

  it('has no setup when the backend is unreachable', async () => {
    const { workspace } = await Workspace.start(false);
    await expect(workspace.setup()).resolves.toBeUndefined();
  });
});

describe('WorkspaceConnector.connection', () => {
  it('writes the relay connection state to the status file', () => {
    const file = join(Workspace.folder(), 'connection');
    const workspace = new WorkspaceConnector(new BackendClient(1, FakeBackend.token, Connector.key), file);
    workspace.connection(true);
    expect(readFileSync(file, 'utf8')).toBe('connected');
    workspace.connection(false);
    expect(readFileSync(file, 'utf8')).toBe('disconnected');
  });

  it('does nothing without a status file', () => {
    const client = new BackendClient(1, FakeBackend.token, Connector.key);
    expect(() => new WorkspaceConnector(client).connection(true)).not.toThrow();
  });
});
