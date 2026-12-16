import { computed, signal } from '@angular/core';
import { isOpenAiEndpoint, type OpenAiEndpoint, type SaveOpenAiEndpoint } from '@pi-kit/protocol';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import type { WorkspaceSettingsResult } from '@pi-kit/remote-protocol';
import {
  WorkspaceConfigurationApi,
  type WorkspaceSettingsOverview,
  type WorkspaceSettingsSend,
} from './workspace-configuration';
import { WorkspaceTask } from './workspace-task';

export type ComputerProvider = WorkspaceSettingsOverview['providers'][number];
export type ComputerModel = Extract<WorkspaceSettingsResult, { kind: 'models' }>['models'][number];

export class ComputerModelSetup {
  readonly overview = signal<WorkspaceSettingsOverview | null>(null);
  readonly unreadable = signal(false);
  readonly models = signal<readonly ComputerModel[]>([]);
  readonly readingModels = signal(false);
  readonly notice = signal<CloudMessage | null>(null);
  private readonly task = new WorkspaceTask();
  readonly problem = this.task.problem;
  readonly busy = this.task.busy;
  readonly connected = computed(() => this.overview()?.providers.filter(({ configured }) => configured) ?? []);
  readonly defaultName = computed(() => {
    const model = this.overview()?.defaultModel;
    if (!model) return '';
    const known = this.models().find((entry) => entry.provider === model.provider && entry.modelId === model.modelId);
    return `${known?.name ?? model.modelId} · ${this.providerName(model.provider)}`;
  });
  private overviewTurn = 0;
  private modelsTurn = 0;

  constructor(
    private readonly send: WorkspaceSettingsSend,
    private readonly ready: (hasModel: boolean) => void = () => undefined,
  ) {}

  static on(host: () => string, ready?: (hasModel: boolean) => void): ComputerModelSetup {
    return new ComputerModelSetup(WorkspaceConfigurationApi.channel(host), ready);
  }

  async read(): Promise<void> {
    await Promise.all([this.readOverview(), this.readModels()]);
  }

  async readOverview(): Promise<void> {
    const turn = ++this.overviewTurn;
    const { signal } = this.task;
    this.unreadable.set(false);
    try {
      const overview = await WorkspaceConfigurationApi.overview(this.send, signal);
      if (signal.aborted || turn !== this.overviewTurn) return;
      this.overview.set(overview);
      this.ready(overview.defaultModel !== null);
    } catch {
      if (signal.aborted || turn !== this.overviewTurn) return;
      this.overview.set(null);
      this.unreadable.set(true);
    }
  }

  async readModels(): Promise<void> {
    const turn = ++this.modelsTurn;
    const { signal } = this.task;
    this.readingModels.set(true);
    try {
      const result = await this.send({ action: 'models' }, signal);
      if (!signal.aborted && turn === this.modelsTurn) this.models.set(result.kind === 'models' ? result.models : []);
    } catch {
      if (!signal.aborted && turn === this.modelsTurn) this.models.set([]);
    } finally {
      if (turn === this.modelsTurn) this.readingModels.set(false);
    }
  }

  async saveDefault(model: ComputerModel): Promise<boolean> {
    return this.change('cloud.workspace.configuration.defaultSaved', async (signal) => {
      await this.send({ action: 'defaultModel', model: { provider: model.provider, modelId: model.modelId } }, signal);
      this.ready(true);
    });
  }

  providerName(id: string): string {
    return this.overview()?.providers.find((provider) => provider.id === id)?.name ?? id;
  }

  async loadEndpoint(provider: string, signal: AbortSignal): Promise<OpenAiEndpoint> {
    const result = await this.send({ action: 'endpointRead', provider }, signal);
    if (result.kind !== 'endpoint' || result.endpoint.provider !== provider)
      throw new CloudProblem({ key: 'settings.openAiEndpoint.loadError' });
    return result.endpoint;
  }

  async saveEndpoint(endpoint: SaveOpenAiEndpoint, signal: AbortSignal): Promise<OpenAiEndpoint> {
    const result = await this.send({ action: 'endpointSave', endpoint }, signal);
    if (result.kind !== 'endpoint' || (endpoint.provider && result.endpoint.provider !== endpoint.provider))
      throw new CloudProblem({ key: 'cloud.workspace.problems.unconfirmed' });
    return result.endpoint;
  }

  async removeEndpoint(provider: string): Promise<boolean> {
    if (!isOpenAiEndpoint(provider)) return false;
    return this.change('settings.providersSection.removed', async (signal) => {
      const result = await this.send({ action: 'endpointRemove', provider }, signal);
      if (result.kind !== 'ok') throw new CloudProblem({ key: 'settings.providersSection.removeFailed' });
    });
  }

  async signOut(provider: string): Promise<boolean> {
    return this.change('cloud.workspace.configuration.signedOut', async (signal) => {
      await this.send({ action: 'signOut', provider }, signal);
    });
  }

  clear(): void {
    this.problem.set(null);
    this.notice.set(null);
  }

  stop(): void {
    this.task.stop();
  }

  private async change(done: string, action: (signal: AbortSignal) => Promise<void>): Promise<boolean> {
    this.notice.set(null);
    const changed = await this.task.run(action);
    if (changed) {
      this.notice.set({ key: done });
      void this.read();
    }
    return changed;
  }
}
