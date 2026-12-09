import { ConflictException } from '@nestjs/common';
import type {
  LocalCatalog,
  LocalHardware,
  LocalModelCandidate,
  LocalRuntimeJob,
  LocalRuntimeStatus,
  ManagedLlamaSwap,
} from '@pi-kit/protocol';
import { WorkspaceSettingsResultSchema, type WorkspaceSettingsInput } from '@pi-kit/remote-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LocalEngine, LocalHardwareService } from '../setup/local-hardware.service';
import type { LocalModelCatalogService } from '../setup/local-model-catalog.service';
import type { LocalRuntimeService } from '../setup/local-runtime.service';
import { WorkspaceLocalRuntime } from './workspace-local-runtime';

type RuntimeInput = Parameters<WorkspaceLocalRuntime['execute']>[0];

class Computer {
  static readonly candidate: LocalModelCandidate = {
    id: 'c'.repeat(64),
    repository: 'unsloth/Qwen3-8B-GGUF',
    revision: 'a'.repeat(40),
    file: 'Qwen3-8B-Q4_K_M.gguf',
    bytes: 5_027_783_488,
    sha256: 'b'.repeat(64),
    license: 'apache-2.0',
    source: 'https://huggingface.co/unsloth/Qwen3-8B-GGUF',
    downloads: 120_000,
    estimate: {
      contextTokens: 8192,
      memoryBytes: 10_076_815_360,
      fitsMemory: true,
      fitsDisk: true,
      explanation: 'Rough weights + runtime/context allowance.',
    },
  };
  static readonly downloading: LocalRuntimeJob = {
    id: '4d6f2b1e-9a3c-4f5d-8e7b-1c2d3e4f5a6b',
    kind: 'download',
    state: 'running',
    detail: 'Downloading and verifying the selected file…',
    startedAt: 1_780_000_000_000,
    logs: [],
    receivedBytes: 1_073_741_824,
    totalBytes: 5_027_783_488,
    action: { kind: 'download', candidate: Computer.candidate },
  };
  static readonly facts: LocalHardware = {
    platform: 'darwin',
    arch: 'arm64',
    cpu: 'Apple M3 Max',
    cores: 16,
    ramBytes: 68_719_476_736,
    freeRamBytes: 21_474_836_480,
    diskFreeBytes: 412_316_860_416,
    acceleration: { kind: 'metal', name: 'Apple M3 Max', memoryBytes: 68_719_476_736, sharedMemory: true },
    tools: [{ id: 'llama-swap', path: '/opt/homebrew/bin/llama-swap' }],
    models: [
      {
        id: 'd'.repeat(64),
        path: '/Users/dev/pi-kit/local-models/qwen.gguf',
        file: 'qwen.gguf',
        bytes: 5_027_783_488,
        source: 'https://huggingface.co/unsloth/Qwen3-8B-GGUF',
        sha256: 'b'.repeat(64),
      },
      { id: 'e'.repeat(64), path: '/Users/dev/models/other.gguf', file: 'other.gguf', bytes: 1024 },
    ],
    servers: [],
    installer: { supported: true, reason: 'Use the existing Homebrew installation.', sources: [] },
  };

  readonly calls: unknown[][] = [];
  engine: LocalEngine = { llamaSwap: true, llamaServer: true, platform: 'darwin', installable: true };
  managed: ManagedLlamaSwap = {
    state: 'stopped',
    configPath: '/Users/dev/.config/llama-swap/config.yaml',
    listen: '127.0.0.1:8080',
    baseUrl: 'http://127.0.0.1:8080/v1',
    log: ['llama-swap listening'],
    canStart: true,
  };
  status: LocalRuntimeStatus = {
    engine: { configPath: '/Users/dev/.config/llama-swap/config.yaml', modelIds: ['d'.repeat(64)] },
    autostart: false,
  };
  starting: Promise<ManagedLlamaSwap> = Promise.resolve(this.managed);
  searching: Promise<LocalCatalog> = Promise.resolve({ models: [Computer.candidate], notes: ['Public GGUFs.'] });
  readonly actions: WorkspaceLocalRuntime;

  constructor(container = false) {
    const record =
      <Result>(name: string, result: () => Result | Promise<Result>) =>
      async (...args: unknown[]) => {
        this.calls.push([name, ...args]);
        return result();
      };
    const runtime = {
      refreshManaged: record('refreshManaged', () => undefined),
      status: async () => ({ ...this.status, managed: this.managed }),
      detect: record('detect', () => Computer.facts),
      install: record('install', () => Computer.downloading),
      download: record('download', () => Computer.downloading),
      retry: record('retry', () => Computer.downloading),
      dismiss: record('dismiss', () => this.status),
      cancel: record('cancel', () => this.status),
      startManaged: record('startManaged', () => this.starting),
      stopManaged: record('stopManaged', () => this.managed),
      removeModel: record('removeModel', () => ({
        removedBytes: 5_027_783_488,
        storage: { directory: '/Users/dev/pi-kit/local-models', freeBytes: 417_344_643_904, files: [] },
      })),
    };
    this.actions = new WorkspaceLocalRuntime(
      { current: { workspaceRoot: container ? undefined : '/Users/dev/pi-kit/cloud-workspaces/host' } },
      runtime as unknown as LocalRuntimeService,
      { search: record('search', () => this.searching) } as unknown as LocalModelCatalogService,
      { engine: async () => this.engine } as unknown as LocalHardwareService,
    );
  }

  async run(input: RuntimeInput) {
    const result = await this.actions.execute(input);
    expect(WorkspaceSettingsResultSchema.parse(result)).toEqual(result);
    return result;
  }

  called(name: string): unknown[][] {
    return this.calls.filter(([call]) => call === name);
  }
}

afterEach(() => {
  vi.useRealTimers();
});

describe('WorkspaceLocalRuntime status', () => {
  it('reports the installed engine, the managed process and a running download without paths', async () => {
    const computer = new Computer();
    computer.status = { ...computer.status, job: Computer.downloading };
    const result = await computer.run({ action: 'localRuntimeStatus' });
    expect(result).toEqual({
      kind: 'localRuntime',
      engine: { llamaSwap: true, llamaServer: true },
      unsupported: {},
      managed: { state: 'stopped', listen: '127.0.0.1:8080', canStart: true },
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
    });
    expect(JSON.stringify(result)).not.toContain('/Users/dev');
    expect(computer.calls[0]).toEqual(['refreshManaged']);
  });

  it('offers a retry for a failed job and keeps the end of its log', async () => {
    const computer = new Computer();
    computer.status = {
      ...computer.status,
      job: {
        ...Computer.downloading,
        kind: 'install',
        state: 'failed',
        finishedAt: 1_780_000_060_000,
        detail: 'Setup could not finish.',
        error: 'Homebrew install did not complete (1). Review the log, fix the cause and retry.',
        logs: Array.from({ length: 40 }, (_, index) => `line ${index} ${'x'.repeat(400)}`),
        action: { kind: 'install', tools: ['llama.cpp', 'llama-swap'] },
      },
    };
    const result = await computer.run({ action: 'localRuntimeStatus' });
    expect(result.kind === 'localRuntime' && result.job).toMatchObject({
      kind: 'install',
      state: 'failed',
      canRetry: true,
      tools: ['llama.cpp', 'llama-swap'],
      error: 'Homebrew install did not complete (1). Review the log, fix the cause and retry.',
    });
    const log = result.kind === 'localRuntime' ? (result.job?.log ?? []) : [];
    expect(log).toHaveLength(12);
    expect(log[0]).toHaveLength(300);
    expect(log[11].startsWith('line 39 ')).toBe(true);
  });

  it('has no retry for a job without saved details', async () => {
    const computer = new Computer();
    const { action: _, ...legacy } = Computer.downloading;
    computer.status = { ...computer.status, job: { ...legacy, state: 'failed' } };
    const result = await computer.run({ action: 'localRuntimeStatus' });
    expect(result.kind === 'localRuntime' && result.job?.canRetry).toBe(false);
  });

  it.each([
    {
      name: 'a container workspace',
      container: true,
      engine: { llamaSwap: false, llamaServer: false, platform: 'linux', installable: false },
      configPath: '',
      unsupported: { install: 'container', download: 'config-missing', start: 'engine-missing' },
    },
    {
      name: 'a computer without Homebrew',
      container: false,
      engine: { llamaSwap: false, llamaServer: true, platform: 'linux', installable: false },
      configPath: '',
      unsupported: { install: 'homebrew-missing', download: 'config-missing', start: 'engine-missing' },
    },
    {
      name: 'Windows',
      container: false,
      engine: { llamaSwap: true, llamaServer: true, platform: 'win32', installable: false },
      configPath: 'C:/llama-swap/config.yaml',
      unsupported: { install: 'platform' },
    },
    {
      name: 'an installed engine without a chosen config',
      container: false,
      engine: { llamaSwap: true, llamaServer: true, platform: 'darwin', installable: true },
      configPath: '',
      unsupported: { download: 'config-missing', start: 'config-missing' },
    },
  ])('says what $name cannot do', async ({ container, engine, configPath, unsupported }) => {
    const computer = new Computer(container);
    computer.engine = engine;
    computer.status = { ...computer.status, engine: { configPath, modelIds: [] } };
    await expect(computer.run({ action: 'localRuntimeStatus' })).resolves.toMatchObject({ unsupported });
  });

  it('passes on why the engine cannot start and how its last start ended', async () => {
    const computer = new Computer();
    computer.managed = {
      ...computer.managed,
      state: 'failed',
      canStart: false,
      reason: 'The config has no models yet.',
      error: 'llama-swap stopped on its own (1). See its last lines below, then start it again.',
    };
    await expect(computer.run({ action: 'localRuntimeStatus' })).resolves.toMatchObject({
      managed: {
        state: 'failed',
        canStart: false,
        reason: 'The config has no models yet.',
        error: 'llama-swap stopped on its own (1). See its last lines below, then start it again.',
      },
    });
  });
});

describe('WorkspaceLocalRuntime reads', () => {
  it('summarises the hardware', async () => {
    await expect(new Computer().run({ action: 'localRuntimeHardware' })).resolves.toEqual({
      kind: 'localHardware',
      platform: 'darwin',
      arch: 'arm64',
      cpu: 'Apple M3 Max',
      cores: 16,
      ramBytes: 68_719_476_736,
      freeRamBytes: 21_474_836_480,
      diskFreeBytes: 412_316_860_416,
      acceleration: { kind: 'metal', name: 'Apple M3 Max', memoryBytes: 68_719_476_736, sharedMemory: true },
    });
  });

  it('lists installed models by file name and whether llama-swap serves them', async () => {
    const result = await new Computer().run({ action: 'localRuntimeModels' });
    expect(result).toEqual({
      kind: 'localModels',
      models: [
        {
          id: 'd'.repeat(64),
          file: 'qwen.gguf',
          bytes: 5_027_783_488,
          source: 'https://huggingface.co/unsloth/Qwen3-8B-GGUF',
          registered: true,
        },
        { id: 'e'.repeat(64), file: 'other.gguf', bytes: 1024, registered: false },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('/Users/dev');
  });

  it('searches the catalog with the size and memory estimate', async () => {
    const computer = new Computer();
    const result = await computer.run({ action: 'localRuntimeCatalog', query: 'qwen', contextTokens: 16384 });
    expect(result).toEqual({
      kind: 'localCatalog',
      models: [
        {
          id: 'c'.repeat(64),
          repository: 'unsloth/Qwen3-8B-GGUF',
          file: 'Qwen3-8B-Q4_K_M.gguf',
          bytes: 5_027_783_488,
          license: 'apache-2.0',
          source: 'https://huggingface.co/unsloth/Qwen3-8B-GGUF',
          downloads: 120_000,
          estimate: Computer.candidate.estimate,
        },
      ],
      notes: ['Public GGUFs.'],
    });
    expect(computer.called('search')).toEqual([['search', 'qwen', 16384]]);
  });

  it('returns at most 24 catalog entries', async () => {
    const computer = new Computer();
    computer.searching = Promise.resolve({
      models: Array.from({ length: 30 }, () => Computer.candidate),
      notes: Array.from({ length: 12 }, () => 'n'.repeat(400)),
    });
    const result = await computer.run({ action: 'localRuntimeCatalog' });
    expect(result.kind === 'localCatalog' && [result.models.length, result.notes.length]).toEqual([24, 8]);
  });

  it('gives up on a catalog that does not answer in time', async () => {
    vi.useFakeTimers();
    const computer = new Computer();
    computer.searching = new Promise(() => undefined);
    const search = computer.actions.execute({ action: 'localRuntimeCatalog' });
    const refused = expect(search).rejects.toThrow('The model catalogue did not answer in time. Search again.');
    await vi.advanceTimersByTimeAsync(WorkspaceLocalRuntime.catalogWaitMs);
    await refused;
  });
});

describe('WorkspaceLocalRuntime operations', () => {
  it.each<{ input: RuntimeInput; call: unknown[] }>([
    { input: { action: 'localRuntimeInstall', tools: ['llama-swap'] }, call: ['install', ['llama-swap']] },
    {
      input: { action: 'localRuntimeDownload', selection: 'c'.repeat(64), accept: true },
      call: ['download', 'c'.repeat(64)],
    },
    { input: { action: 'localRuntimeRetry' }, call: ['retry'] },
    { input: { action: 'localRuntimeDismiss' }, call: ['dismiss'] },
    { input: { action: 'localRuntimeCancel' }, call: ['cancel'] },
    { input: { action: 'localRuntimeStop' }, call: ['stopManaged'] },
    { input: { action: 'localRuntimeStart' }, call: ['startManaged', {}] },
  ])('$input.action calls the setup service and answers with the status', async ({ input, call }) => {
    const computer = new Computer();
    await expect(computer.run(input)).resolves.toMatchObject({ kind: 'localRuntime' });
    expect(computer.calls).toContainEqual(call);
  });

  it('answers a start that is still loading with the status instead of waiting for it', async () => {
    vi.useFakeTimers();
    const computer = new Computer();
    computer.starting = new Promise(() => undefined);
    computer.managed = { ...computer.managed, state: 'starting', canStart: false };
    const started = computer.actions.execute({ action: 'localRuntimeStart' });
    await vi.advanceTimersByTimeAsync(WorkspaceLocalRuntime.startWaitMs);
    await expect(started).resolves.toMatchObject({ kind: 'localRuntime', managed: { state: 'starting' } });
  });

  it('passes on a start that is refused at once', async () => {
    const computer = new Computer();
    computer.starting = Promise.reject(new ConflictException('Something already answers on 127.0.0.1:8080.'));
    await expect(computer.actions.execute({ action: 'localRuntimeStart' })).rejects.toThrow(
      'Something already answers on 127.0.0.1:8080.',
    );
  });

  it('does not start an install that this computer cannot perform', async () => {
    const computer = new Computer(true);
    computer.engine = { llamaSwap: false, llamaServer: false, platform: 'linux', installable: false };
    await expect(computer.actions.execute({ action: 'localRuntimeInstall', tools: ['llama-swap'] })).rejects.toThrow(
      'This workspace runs in a container. Add llama-swap to its image instead.',
    );
    expect(computer.called('install')).toEqual([]);
  });

  it('removes an installed model and reports the space', async () => {
    const computer = new Computer();
    const input: WorkspaceSettingsInput = { action: 'localRuntimeRemoveModel', modelId: 'd'.repeat(64), accept: true };
    await expect(computer.run(input as RuntimeInput)).resolves.toEqual({
      kind: 'localModelRemoved',
      removedBytes: 5_027_783_488,
      freeBytes: 417_344_643_904,
    });
    expect(computer.calls).toEqual([['removeModel', 'd'.repeat(64)]]);
  });
});
