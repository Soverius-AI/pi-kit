import { signal } from '@angular/core';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';

export class WorkspaceTask {
  static readonly unavailable = 'cloud.workspace.problems.hostUnavailable';
  readonly busy = signal(false);
  readonly problem = signal<CloudMessage | null>(null);
  private readonly scope = new AbortController();

  get signal(): AbortSignal {
    return this.scope.signal;
  }

  get stopped(): boolean {
    return this.scope.signal.aborted;
  }

  async run(action: (signal: AbortSignal) => Promise<void>, fallback = WorkspaceTask.unavailable): Promise<boolean> {
    if (this.busy() || this.stopped) return false;
    this.busy.set(true);
    this.problem.set(null);
    try {
      await action(this.scope.signal);
      return !this.stopped;
    } catch (error) {
      this.fail(error, fallback);
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  fail(error: unknown, fallback = WorkspaceTask.unavailable): void {
    if (!this.stopped) this.problem.set(CloudProblem.of(error, fallback));
  }

  stop(): void {
    this.scope.abort();
  }
}
