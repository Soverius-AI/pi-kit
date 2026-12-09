import { RunnerJobInput } from '@pi-kit/remote-protocol';

export type RunnerJobDraft = Omit<RunnerJobInput, 'requestId'>;

export class RunnerJobRequest {
  static readonly draft = RunnerJobInput.omit({ requestId: true });
  private pending?: { id: string; spec: string };

  input(draft: RunnerJobDraft): RunnerJobInput {
    const spec = JSON.stringify(draft);
    if (this.pending?.spec !== spec) this.pending = { id: crypto.randomUUID(), spec };
    return { ...draft, requestId: this.pending.id };
  }

  forget(): void {
    this.pending = undefined;
  }
}
