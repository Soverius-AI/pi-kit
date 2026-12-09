import { CloudProblem } from '@pi-kit/remote-cloud-http';
import type { WorkspaceSettingsInput, WorkspaceSettingsResult } from '@pi-kit/remote-protocol';
import { LocalModelLibrary, type LocalHardware } from './local-model-library';

describe('LocalModelLibrary', () => {
  const hardware: LocalHardware = {
    kind: 'localHardware',
    platform: 'linux',
    arch: 'x64',
    cpu: 'CPU',
    cores: 8,
    ramBytes: 32 * 1024 ** 3,
    freeRamBytes: 16 * 1024 ** 3,
    diskFreeBytes: 100 * 1024 ** 3,
    acceleration: { kind: 'cpu', name: 'CPU', sharedMemory: true },
  };
  const file = { id: 'qwen', file: 'qwen.gguf', bytes: 4 * 1024 ** 3, registered: true };

  function library(answer: (input: WorkspaceSettingsInput) => WorkspaceSettingsResult | Error) {
    const sent: WorkspaceSettingsInput['action'][] = [];
    const subject = new LocalModelLibrary(async (input) => {
      sent.push(input.action);
      const result = answer(input);
      if (result instanceof Error) throw result;
      return result;
    });
    return { subject, sent };
  }

  it('reads the hardware and the installed files', async () => {
    const { subject } = library((input) =>
      input.action === 'localRuntimeHardware' ? hardware : { kind: 'localModels', models: [file] },
    );
    await subject.read();
    expect(subject.hardware()?.cores).toBe(8);
    expect(subject.models()).toEqual([file]);
    expect(subject.problem()).toBeNull();
  });

  it('says why the library could not be read', async () => {
    const { subject } = library(() => new CloudProblem({ key: 'cloud.workspace.localModels.policyOff' }));
    await subject.read();
    expect(subject.problem()).toEqual({ key: 'cloud.workspace.localModels.policyOff' });
    expect(subject.models()).toBeNull();
  });

  it('searches the catalog with the trimmed query and without one', async () => {
    const queries: unknown[] = [];
    const { subject } = library((input) => {
      queries.push(input);
      return { kind: 'localCatalog', models: [], notes: ['Showing recommendations.'] };
    });
    await subject.search('  qwen ');
    await subject.search(' ');
    expect(queries).toEqual([{ action: 'localRuntimeCatalog', query: 'qwen' }, { action: 'localRuntimeCatalog' }]);
    expect(subject.catalog()?.notes).toEqual(['Showing recommendations.']);
  });

  it('removes a file, keeps the reclaimed and free bytes for the notice and reads the library again', async () => {
    const { subject, sent } = library((input) =>
      input.action === 'localRuntimeRemoveModel'
        ? { kind: 'localModelRemoved', removedBytes: 4 * 1024 ** 3, freeBytes: 104 * 1024 ** 3 }
        : input.action === 'localRuntimeHardware'
          ? hardware
          : { kind: 'localModels', models: [] },
    );
    await expect(subject.remove(file)).resolves.toBe(true);
    expect(subject.removal()).toEqual({ removedBytes: 4 * 1024 ** 3, freeBytes: 104 * 1024 ** 3 });
    expect(sent).toEqual(['localRuntimeRemoveModel', 'localRuntimeHardware', 'localRuntimeModels']);
    expect(subject.models()).toEqual([]);
  });

  it('keeps the file listed and says why when the computer does not confirm the removal', async () => {
    const { subject } = library(() => ({ kind: 'ok' }));
    await expect(subject.remove(file)).resolves.toBe(false);
    expect(subject.problem()).toEqual({ key: 'cloud.workspace.localModels.problems.noStatus' });
    expect(subject.removal()).toBeNull();
  });
});
