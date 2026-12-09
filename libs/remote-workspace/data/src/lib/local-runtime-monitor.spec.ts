import type {
  WorkspaceLocalJob,
  WorkspaceLocalRuntime,
  WorkspaceSettingsInput,
  WorkspaceSettingsResult,
} from '@pi-kit/remote-protocol';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import { LocalRuntimeMonitor } from './local-runtime-monitor';

describe('LocalRuntimeMonitor', () => {
  const job = (patch: Partial<WorkspaceLocalJob> = {}): WorkspaceLocalJob => ({
    id: 'job',
    kind: 'download',
    state: 'running',
    detail: 'Downloading',
    startedAt: 1,
    log: [],
    canRetry: true,
    ...patch,
  });
  const runtime = (patch: Partial<WorkspaceLocalRuntime> = {}): WorkspaceLocalRuntime => ({
    kind: 'localRuntime',
    engine: { llamaSwap: true, llamaServer: true },
    unsupported: {},
    managed: { state: 'stopped', listen: '127.0.0.1:8080', canStart: true },
    ...patch,
  });

  function monitor(answers: (WorkspaceSettingsResult | Error)[]) {
    const sent: WorkspaceSettingsInput['action'][] = [];
    const pauses: number[] = [];
    const subject = new LocalRuntimeMonitor(
      async (input) => {
        sent.push(input.action);
        const answer = answers.shift() ?? runtime();
        if (answer instanceof Error) throw answer;
        return answer;
      },
      async (ms) => {
        pauses.push(ms);
      },
    );
    return { subject, sent, pauses };
  }

  const settled = async () => {
    for (let turn = 0; turn < 60; turn++) await Promise.resolve();
  };

  it('polls the status while a job runs and stops when it ends', async () => {
    const { subject, sent, pauses } = monitor([
      runtime({ job: job({ receivedBytes: 0, totalBytes: 100 }) }),
      runtime({ job: job({ receivedBytes: 50, totalBytes: 100 }) }),
      runtime({ job: job({ state: 'complete', receivedBytes: 100, totalBytes: 100 }) }),
    ]);
    await subject.run({ action: 'localRuntimeDownload', selection: 'qwen', accept: true });
    await settled();
    expect(sent).toEqual(['localRuntimeDownload', 'localRuntimeStatus', 'localRuntimeStatus']);
    expect(pauses).toEqual([LocalRuntimeMonitor.intervalMs, LocalRuntimeMonitor.intervalMs]);
    expect(subject.status()?.job?.state).toBe('complete');
    expect(subject.finished()).toBe(1);
    expect(subject.busy()).toBe(false);
  });

  it('keeps polling while llama-swap starts and does not poll an idle computer', async () => {
    const starting = monitor([
      runtime({ managed: { state: 'starting', listen: '127.0.0.1:8080', canStart: false } }),
      runtime({ managed: { state: 'running', listen: '127.0.0.1:8080', canStart: false } }),
    ]);
    await starting.subject.run({ action: 'localRuntimeStart' });
    await settled();
    expect(starting.sent).toEqual(['localRuntimeStart', 'localRuntimeStatus']);
    expect(starting.subject.status()?.managed.state).toBe('running');

    const idle = monitor([runtime()]);
    await idle.subject.refresh();
    await settled();
    expect(idle.sent).toEqual(['localRuntimeStatus']);
    expect(idle.subject.finished()).toBe(0);
  });

  it('stops polling when it is stopped', async () => {
    const { subject, sent } = monitor([runtime({ job: job() }), runtime({ job: job() }), runtime({ job: job() })]);
    await subject.run({ action: 'localRuntimeInstall', tools: ['llama.cpp'] });
    subject.stop();
    await settled();
    expect(sent.length).toBeLessThanOrEqual(2);
  });

  it('keeps polling with a growing pause after a failed status call and recovers when the computer answers', async () => {
    const { subject, sent, pauses } = monitor([
      runtime({ job: job({ receivedBytes: 10, totalBytes: 100 }) }),
      new Error('timeout'),
      new Error('timeout'),
      runtime({ job: job({ state: 'complete', receivedBytes: 100, totalBytes: 100 }) }),
    ]);
    await subject.download('qwen');
    await settled();
    expect(sent).toEqual(['localRuntimeDownload', 'localRuntimeStatus', 'localRuntimeStatus', 'localRuntimeStatus']);
    expect(pauses).toEqual([
      LocalRuntimeMonitor.intervalMs,
      LocalRuntimeMonitor.intervalMs * 2,
      LocalRuntimeMonitor.intervalMs * 4,
    ]);
    expect(subject.status()?.job?.state).toBe('complete');
    expect(subject.problem()).toBeNull();
    expect(subject.finished()).toBe(1);
    expect(LocalRuntimeMonitor.delay(20)).toBe(LocalRuntimeMonitor.slowestMs);
  });

  it('shows the failed status call while it keeps trying and stays free for a refresh', async () => {
    const answers: (WorkspaceSettingsResult | Error)[] = [runtime({ job: job() }), new Error('timeout')];
    const sent: WorkspaceSettingsInput['action'][] = [];
    let release = (): void => undefined;
    const subject = new LocalRuntimeMonitor(
      async (input) => {
        sent.push(input.action);
        const answer = answers.shift() ?? runtime({ job: job() });
        if (answer instanceof Error) throw answer;
        return answer;
      },
      (ms) => (ms > LocalRuntimeMonitor.intervalMs ? new Promise((resolve) => (release = resolve)) : Promise.resolve()),
    );
    await subject.install(['llama.cpp']);
    await settled();
    expect(subject.problem()).toEqual({ key: 'cloud.workspace.problems.hostUnavailable' });
    expect(subject.status()?.job?.state).toBe('running');
    expect(subject.busy()).toBe(false);
    await subject.refresh();
    expect(sent).toEqual(['localRuntimeInstall', 'localRuntimeStatus', 'localRuntimeStatus']);
    expect(subject.problem()).toBeNull();
    subject.stop();
    release();
  });

  it('says why the computer refused, in the words of the catalog where it knows them', async () => {
    const refused = monitor([new CloudProblem({ key: 'cloud.workspace.localModels.policyOff' })]);
    await refused.subject.refresh();
    expect(refused.subject.problem()).toEqual({ key: 'cloud.workspace.localModels.policyOff' });

    const worded = monitor([new CloudProblem({ text: 'connect ECONNREFUSED 127.0.0.1:8080' })]);
    await worded.subject.refresh();
    expect(worded.subject.problem()).toEqual({ text: 'connect ECONNREFUSED 127.0.0.1:8080' });

    const unsupported = monitor([new CloudProblem({ key: 'cloud.workspace.localModels.problems.unsupported' })]);
    await unsupported.subject.refresh();
    expect(unsupported.subject.problem()).toEqual({ key: 'cloud.workspace.localModels.problems.unsupported' });

    const silent = monitor([{ kind: 'ok' }]);
    await silent.subject.refresh();
    expect(silent.subject.problem()).toEqual({ key: 'cloud.workspace.localModels.problems.noStatus' });
  });

  it('maps a running download to its progress and Cancel', () => {
    const view = LocalRuntimeMonitor.view(job({ receivedBytes: 25, totalBytes: 100 }));
    expect(view).toEqual({
      title: 'cloud.workspace.localModels.job.download',
      state: 'cloud.workspace.localModels.job.running',
      tone: 'info',
      active: true,
      percent: 25,
      canCancel: true,
      canRetry: false,
      canDismiss: false,
    });
    expect(LocalRuntimeMonitor.view(job()).percent).toBeNull();
  });

  it('maps the ends of a job to Retry and Dismiss', () => {
    const failed = LocalRuntimeMonitor.view(job({ kind: 'install', state: 'failed', error: 'No network.' }));
    expect(failed.title).toBe('cloud.workspace.localModels.job.install');
    expect([failed.tone, failed.active, failed.canCancel, failed.canRetry, failed.canDismiss]).toEqual([
      'error',
      false,
      false,
      true,
      true,
    ]);
    const cancelling = LocalRuntimeMonitor.view(job({ state: 'cancelling' }));
    expect([cancelling.active, cancelling.canCancel, cancelling.canDismiss]).toEqual([true, false, false]);
    const cancelled = LocalRuntimeMonitor.view(job({ state: 'cancelled', canRetry: false }));
    expect([cancelled.tone, cancelled.canRetry, cancelled.canDismiss]).toEqual(['warning', false, true]);
    const complete = LocalRuntimeMonitor.view(job({ state: 'complete', receivedBytes: 90, totalBytes: 100 }));
    expect([complete.tone, complete.percent, complete.canRetry, complete.canDismiss]).toEqual([
      'success',
      100,
      false,
      true,
    ]);
  });
});
