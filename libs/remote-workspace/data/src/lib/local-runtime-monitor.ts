import { signal } from '@angular/core';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import type {
  WorkspaceLocalJob,
  WorkspaceLocalRuntime,
  WorkspaceSettingsInput,
  WorkspaceSettingsResult,
} from '@pi-kit/remote-protocol';
import { WorkspaceConfigurationApi, type WorkspaceSettingsSend } from './workspace-configuration';
import { WorkspacePolicy } from './workspace/workspace-state';
import { WorkspaceTask } from './workspace-task';

type RuntimeAction = Extract<
  WorkspaceSettingsInput,
  {
    action:
      | 'localRuntimeStatus'
      | 'localRuntimeInstall'
      | 'localRuntimeDownload'
      | 'localRuntimeRetry'
      | 'localRuntimeDismiss'
      | 'localRuntimeCancel'
      | 'localRuntimeStart'
      | 'localRuntimeStop';
  }
>;

export type LocalRuntimeTool = Extract<WorkspaceSettingsInput, { action: 'localRuntimeInstall' }>['tools'][number];

export type LocalJobView = {
  title: string;
  state: string;
  tone: 'info' | 'success' | 'warning' | 'error';
  active: boolean;
  percent: number | null;
  canCancel: boolean;
  canRetry: boolean;
  canDismiss: boolean;
};

export class LocalRuntimeMonitor {
  static readonly intervalMs = 1500;
  static readonly slowestMs = 24_000;
  private static readonly titles: Record<WorkspaceLocalJob['kind'], string> = {
    install: 'cloud.workspace.localModels.job.install',
    download: 'cloud.workspace.localModels.job.download',
    start: 'cloud.workspace.localModels.job.start',
    benchmark: 'cloud.workspace.localModels.job.benchmark',
    reload: 'cloud.workspace.localModels.job.reload',
  };
  private static readonly states: Record<WorkspaceLocalJob['state'], string> = {
    running: 'cloud.workspace.localModels.job.running',
    cancelling: 'cloud.workspace.localModels.job.cancelling',
    complete: 'cloud.workspace.localModels.job.complete',
    failed: 'cloud.workspace.localModels.job.failed',
    cancelled: 'cloud.workspace.localModels.job.cancelled',
  };
  private static readonly tones: Record<WorkspaceLocalJob['state'], LocalJobView['tone']> = {
    running: 'info',
    cancelling: 'warning',
    complete: 'success',
    failed: 'error',
    cancelled: 'warning',
  };

  readonly status = signal<WorkspaceLocalRuntime | null>(null);
  readonly finished = signal(0);
  private readonly task = new WorkspaceTask();
  readonly problem = this.task.problem;
  readonly busy = this.task.busy;
  private following = false;

  constructor(
    private readonly send: WorkspaceSettingsSend,
    private readonly pause: (ms: number, signal: AbortSignal) => Promise<void> = (ms, signal) =>
      WorkspacePolicy.pause(ms, signal),
  ) {}

  static on(host: () => string): LocalRuntimeMonitor {
    return new LocalRuntimeMonitor(WorkspaceConfigurationApi.channel(host));
  }

  static active(status: WorkspaceLocalRuntime | null): boolean {
    const state = status?.job?.state;
    return state === 'running' || state === 'cancelling' || status?.managed.state === 'starting';
  }

  static delay(failures: number): number {
    return Math.min(LocalRuntimeMonitor.intervalMs * 2 ** failures, LocalRuntimeMonitor.slowestMs);
  }

  static view(job: WorkspaceLocalJob): LocalJobView {
    const active = job.state === 'running' || job.state === 'cancelling';
    const percent =
      job.totalBytes && job.receivedBytes !== undefined
        ? Math.max(0, Math.min(100, Math.floor((job.receivedBytes / job.totalBytes) * 100)))
        : null;
    return {
      title: LocalRuntimeMonitor.titles[job.kind],
      state: LocalRuntimeMonitor.states[job.state],
      tone: LocalRuntimeMonitor.tones[job.state],
      active,
      percent: job.state === 'complete' && job.totalBytes ? 100 : percent,
      canCancel: job.state === 'running',
      canRetry: !active && job.state !== 'complete' && job.canRetry,
      canDismiss: !active,
    };
  }

  refresh(): Promise<void> {
    return this.run({ action: 'localRuntimeStatus' });
  }

  install(tools: LocalRuntimeTool[]): Promise<void> {
    return this.run({ action: 'localRuntimeInstall', tools });
  }

  download(selection: string): Promise<void> {
    return this.run({ action: 'localRuntimeDownload', selection, accept: true });
  }

  cancel(): Promise<void> {
    return this.run({ action: 'localRuntimeCancel' });
  }

  retry(): Promise<void> {
    return this.run({ action: 'localRuntimeRetry' });
  }

  dismiss(): Promise<void> {
    return this.run({ action: 'localRuntimeDismiss' });
  }

  startServer(): Promise<void> {
    return this.run({ action: 'localRuntimeStart' });
  }

  stopServer(): Promise<void> {
    return this.run({ action: 'localRuntimeStop' });
  }

  async run(input: RuntimeAction): Promise<void> {
    if (this.busy()) return;
    await this.task.run(async (signal) => this.apply(await this.send(input, signal)));
    void this.follow();
  }

  stop(): void {
    this.task.stop();
  }

  private apply(result: WorkspaceSettingsResult): void {
    if (this.task.stopped) return;
    if (result.kind !== 'localRuntime')
      throw new CloudProblem({ key: 'cloud.workspace.localModels.problems.noStatus' });
    const before = this.status();
    this.status.set(result);
    if (result.error) this.problem.set({ text: result.error });
    if (LocalRuntimeMonitor.active(before) && !LocalRuntimeMonitor.active(result))
      this.finished.update((count) => count + 1);
  }

  private async follow(): Promise<void> {
    if (this.following) return;
    this.following = true;
    let failures = 0;
    try {
      while (!this.task.stopped && LocalRuntimeMonitor.active(this.status())) {
        await this.pause(LocalRuntimeMonitor.delay(failures), this.task.signal);
        if (this.task.stopped) return;
        try {
          const result = await this.send({ action: 'localRuntimeStatus' }, this.task.signal);
          if (failures) this.problem.set(null);
          failures = 0;
          this.apply(result);
        } catch (error) {
          failures++;
          this.task.fail(error);
        }
      }
    } finally {
      this.following = false;
    }
  }
}
