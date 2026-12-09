import { signal } from '@angular/core';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import type { WorkspaceSettingsResult } from '@pi-kit/remote-protocol';
import { WorkspaceConfigurationApi, type WorkspaceSettingsSend } from './workspace-configuration';
import { WorkspaceTask } from './workspace-task';

export type LocalHardware = Extract<WorkspaceSettingsResult, { kind: 'localHardware' }>;
export type LocalInstalledModel = Extract<WorkspaceSettingsResult, { kind: 'localModels' }>['models'][number];
export type LocalCatalog = Extract<WorkspaceSettingsResult, { kind: 'localCatalog' }>;
export type LocalCandidate = LocalCatalog['models'][number];
export type LocalModelRemoval = { removedBytes: number; freeBytes: number };

export class LocalModelLibrary {
  private static readonly noStatus = 'cloud.workspace.localModels.problems.noStatus';
  readonly hardware = signal<LocalHardware | null>(null);
  readonly models = signal<readonly LocalInstalledModel[] | null>(null);
  readonly catalog = signal<LocalCatalog | null>(null);
  readonly removal = signal<LocalModelRemoval | null>(null);
  private readonly task = new WorkspaceTask();
  readonly problem = this.task.problem;
  readonly busy = this.task.busy;

  constructor(private readonly send: WorkspaceSettingsSend) {}

  static on(host: () => string): LocalModelLibrary {
    return new LocalModelLibrary(WorkspaceConfigurationApi.channel(host));
  }

  async read(): Promise<void> {
    const { signal } = this.task;
    try {
      const [hardware, models] = await Promise.all([
        this.send({ action: 'localRuntimeHardware' }, signal),
        this.send({ action: 'localRuntimeModels' }, signal),
      ]);
      if (signal.aborted) return;
      if (hardware.kind === 'localHardware') this.hardware.set(hardware);
      if (models.kind === 'localModels') this.models.set(models.models);
    } catch (error) {
      this.task.fail(error);
    }
  }

  async search(query: string): Promise<void> {
    const text = query.trim();
    this.removal.set(null);
    await this.task.run(async (signal) => {
      this.catalog.set(null);
      const result = await this.send({ action: 'localRuntimeCatalog', ...(text ? { query: text } : {}) }, signal);
      if (result.kind !== 'localCatalog') throw new CloudProblem({ key: LocalModelLibrary.noStatus });
      this.catalog.set(result);
    });
  }

  async remove(model: LocalInstalledModel): Promise<boolean> {
    this.removal.set(null);
    return this.task.run(async (signal) => {
      const result = await this.send({ action: 'localRuntimeRemoveModel', modelId: model.id, accept: true }, signal);
      if (result.kind !== 'localModelRemoved') throw new CloudProblem({ key: LocalModelLibrary.noStatus });
      this.removal.set({ removedBytes: result.removedBytes, freeBytes: result.freeBytes });
      await this.read();
    });
  }

  stop(): void {
    this.task.stop();
  }
}
