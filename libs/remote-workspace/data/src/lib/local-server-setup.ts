import { signal } from '@angular/core';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import type { WorkspaceSettingsResult } from '@pi-kit/remote-protocol';
import { WorkspaceConfigurationApi, type WorkspaceSettingsSend } from './workspace-configuration';
import { WorkspaceTask } from './workspace-task';

export type LocalServerTested = Extract<WorkspaceSettingsResult, { kind: 'localServerTest' }>;
export type LocalServerSaved = { provider: string; models: number; baseUrl: string };

export class LocalServerSetup {
  private static readonly unconfirmed = 'cloud.workspace.localModels.server.unconfirmed';
  readonly address = signal('');
  readonly phase = signal<'idle' | 'testing' | 'saving'>('idle');
  readonly result = signal<LocalServerTested | null>(null);
  private readonly task = new WorkspaceTask();
  readonly problem = this.task.problem;

  constructor(private readonly send: WorkspaceSettingsSend) {}

  static on(host: () => string): LocalServerSetup {
    return new LocalServerSetup(WorkspaceConfigurationApi.channel(host));
  }

  use(baseUrl: string): void {
    this.address.set(baseUrl);
    this.result.set(null);
    this.problem.set(null);
  }

  async test(): Promise<void> {
    const baseUrl = this.address().trim();
    if (!baseUrl) return;
    await this.during('testing', async (signal) => {
      this.result.set(null);
      const result = await this.send({ action: 'localServerTest', baseUrl }, signal);
      if (result.kind !== 'localServerTest') throw new CloudProblem({ key: LocalServerSetup.unconfirmed });
      if (this.address().trim() !== baseUrl) return;
      this.result.set(result);
      if (!result.ok)
        this.problem.set(
          result.error ? { text: result.error } : { key: 'cloud.workspace.localModels.server.noAnswer' },
        );
    });
  }

  async save(models: readonly string[]): Promise<LocalServerSaved | null> {
    const tested = this.result();
    if (!tested?.ok) return null;
    if (!models.length) {
      this.problem.set({ key: 'cloud.workspace.localModels.server.pickOne' });
      return null;
    }
    let saved: LocalServerSaved | null = null;
    await this.during('saving', async (signal) => {
      const result = await this.send(
        { action: 'localServerSave', baseUrl: tested.baseUrl, models: [...models] },
        signal,
      );
      if (result.kind !== 'localServerSaved') throw new CloudProblem({ key: LocalServerSetup.unconfirmed });
      saved = { provider: result.provider, models: result.models, baseUrl: tested.baseUrl };
    });
    return saved;
  }

  stop(): void {
    this.task.stop();
  }

  private async during(phase: 'testing' | 'saving', action: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (this.phase() !== 'idle') return;
    this.phase.set(phase);
    try {
      await this.task.run(action);
    } finally {
      this.phase.set('idle');
    }
  }
}
