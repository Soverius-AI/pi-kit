import { signal } from '@angular/core';
import type { SkillSearchResult } from '@pi-kit/protocol';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import type { WorkspaceSettingsResult } from '@pi-kit/remote-protocol';
import {
  WorkspaceConfigurationApi,
  type WorkspaceSettingsOverview,
  type WorkspaceSettingsSend,
} from './workspace-configuration';
import { WorkspaceTask } from './workspace-task';

export type ComputerSkill = WorkspaceSettingsOverview['skills'][number];
export type ComputerSkillPreview = Extract<WorkspaceSettingsResult, { kind: 'skillPreview' }>['detail'];

export class ComputerSkillSetup {
  readonly skills = signal<readonly ComputerSkill[] | null>(null);
  readonly unreadable = signal(false);
  readonly results = signal<readonly SkillSearchResult[]>([]);
  readonly preview = signal<ComputerSkillPreview | null>(null);
  readonly installed = signal('');
  readonly notice = signal<CloudMessage | null>(null);
  private readonly task = new WorkspaceTask();
  readonly problem = this.task.problem;
  readonly busy = this.task.busy;
  private turn = 0;

  constructor(private readonly send: WorkspaceSettingsSend) {}

  static on(host: () => string): ComputerSkillSetup {
    return new ComputerSkillSetup(WorkspaceConfigurationApi.channel(host));
  }

  async read(): Promise<void> {
    const turn = ++this.turn;
    const { signal } = this.task;
    this.unreadable.set(false);
    try {
      const overview = await WorkspaceConfigurationApi.overview(this.send, signal);
      if (!signal.aborted && turn === this.turn) this.skills.set(overview.skills);
    } catch {
      if (signal.aborted || turn !== this.turn) return;
      this.skills.set(null);
      this.unreadable.set(true);
    }
  }

  async search(query: string): Promise<void> {
    const q = query.trim();
    if (q.length < 2) return;
    this.notice.set(null);
    await this.task.run(async (signal) => {
      this.preview.set(null);
      this.results.set([]);
      this.installed.set('');
      const result = await this.send({ action: 'skillSearch', query: { q } }, signal);
      if (result.kind !== 'skillSearch')
        throw new CloudProblem({ key: 'cloud.workspace.configuration.skills.noResults' });
      this.results.set(result.results);
      if (result.problem) throw new CloudProblem({ text: result.problem });
      if (!result.results.length) this.notice.set({ key: 'cloud.workspace.configuration.skills.noMatch' });
    });
  }

  async review({ name, source }: SkillSearchResult): Promise<void> {
    this.notice.set(null);
    await this.task.run(async (signal) => {
      this.preview.set(null);
      const result = await WorkspaceConfigurationApi.settle(
        this.send,
        await this.send({ action: 'skillPreview', skill: { name, source } }, signal),
        signal,
      );
      if (result.kind !== 'skillPreview')
        throw new CloudProblem({ key: 'cloud.workspace.configuration.skills.noPreview' });
      this.preview.set(result.detail);
    });
  }

  async install({ name, source, commit }: ComputerSkillPreview): Promise<void> {
    this.notice.set(null);
    await this.task.run(async (signal) => {
      const result = await WorkspaceConfigurationApi.settle(
        this.send,
        await this.send({ action: 'skillInstall', skill: { name, source, commit } }, signal),
        signal,
      );
      if (result.kind !== 'skillInstalled')
        throw new CloudProblem({ key: 'cloud.workspace.configuration.skills.unconfirmed' });
      this.installed.set(result.name);
      this.preview.set(null);
      void this.read();
    });
  }

  stop(): void {
    this.task.stop();
  }
}
