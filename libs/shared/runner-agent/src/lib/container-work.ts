import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, mkdir } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { RUNNER_JOB_TIMEOUT_MS, RUNNER_RESULT_MAX_BYTES, RunnerResult, RunnerWorkInput } from '@pi-kit/remote-protocol';
import { FailedRunnerResult } from './failed-runner-result';
import { JobExchange } from './job-exchange';
import { RunnerEnvironment } from './runner-environment';
import { ShutdownSignal } from './shutdown-signal';

export class ContainerWork {
  static readonly backendStartTimeoutMs = 20000;
  static readonly healthProbeTimeoutMs = 1000;
  static readonly healthProbeIntervalMs = 200;
  static readonly backendStopGraceMs = 2500;

  private readonly exchange: JobExchange;

  constructor(
    private readonly backend: string,
    private readonly root: string,
  ) {
    this.exchange = new JobExchange(root);
  }

  async run(wait: boolean): Promise<void> {
    const shutdown = new ShutdownSignal();
    const watch = setInterval(() => {
      void this.exchange.closed().then(shutdown.abort, () => undefined);
    }, JobExchange.pollMs);
    try {
      const work = await this.exchange.takeWork(wait, shutdown.signal);
      let result: RunnerResult;
      try {
        result = await this.runBackend(RunnerWorkInput.parse(work), shutdown.signal);
      } catch (error) {
        if (shutdown.signal.aborted) return;
        result = FailedRunnerResult.of(
          error instanceof Error ? error.message : 'The job-local backend did not complete.',
        );
      }
      await this.exchange.offerResult(result);
    } catch (error) {
      if (!shutdown.signal.aborted) throw error;
    } finally {
      clearInterval(watch);
      shutdown.release();
    }
  }

  private async runBackend(work: RunnerWorkInput, shutdown: AbortSignal): Promise<RunnerResult> {
    const port = await ContainerWork.freePort();
    const token = randomBytes(32).toString('base64url');
    const checkout = join(this.root, 'checkout');
    const home = join(this.root, 'home');
    await mkdir(home);
    const ca = join(this.root, 'ca.pem');
    const privateCa = await access(ca).then(
      () => true,
      () => false,
    );
    const signal = AbortSignal.any([shutdown, AbortSignal.timeout(RUNNER_JOB_TIMEOUT_MS)]);
    signal.throwIfAborted();
    const child = spawn(process.execPath, [this.backend], {
      cwd: checkout,
      env: {
        PATH: RunnerEnvironment.read('PATH'),
        HOME: home,
        TMPDIR: '/tmp',
        ...(privateCa ? { NODE_EXTRA_CA_CERTS: ca, GIT_SSL_CAINFO: ca } : {}),
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
        NODE_ENV: 'production',
        PI_OFFLINE: '1',
        PI_SKIP_VERSION_CHECK: '1',
        PI_KIT_SKIP_ONBOARDING: '1',
        PI_KIT_TOKEN: token,
        PI_KIT_PORT: String(port),
        PI_KIT_PARENT_PID: String(process.pid),
        PI_KIT_CWD: checkout,
        PI_KIT_RUNNER_WORKSPACE: checkout,
        PI_KIT_WORKTREE_ROOT: join(this.root, 'worktrees'),
        PI_KIT_DATA_DIR: join(this.root, 'data'),
        PI_CODING_AGENT_DIR: join(this.root, 'agent'),
        PI_KIT_GH: 'none',
        PI_KIT_SECRET_STORE: `file:${join(this.root, 'secrets.json')}`,
        ...(RunnerEnvironment.debug ? { LOG_LEVEL: 'debug' } : {}),
      },
      stdio: RunnerEnvironment.debug ? 'inherit' : 'ignore',
    });
    child.on('error', () => undefined);
    try {
      const origin = `http://127.0.0.1:${port}/api`;
      await ContainerWork.backendReady(child, origin, token, signal);
      return await ContainerWork.postWork(origin, token, work, signal);
    } finally {
      await ContainerWork.stopBackend(child);
    }
  }

  private static async freePort(): Promise<number> {
    const listener = createServer();
    await new Promise<void>((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
    const address = listener.address();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
    if (!address || typeof address === 'string') throw new Error('No local port was allocated.');
    return address.port;
  }

  private static async backendReady(
    child: ChildProcess,
    origin: string,
    token: string,
    signal: AbortSignal,
  ): Promise<void> {
    const deadline = Date.now() + ContainerWork.backendStartTimeoutMs;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) break;
      try {
        const probe = await fetch(origin + '/health', {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.any([signal, AbortSignal.timeout(ContainerWork.healthProbeTimeoutMs)]),
        });
        if (probe.ok) return;
      } catch {
        signal.throwIfAborted();
      }
      await sleep(ContainerWork.healthProbeIntervalMs, undefined, { signal });
    }
    throw new Error('The job-local pi-kit backend did not start.');
  }

  private static postWork(
    origin: string,
    token: string,
    work: RunnerWorkInput,
    signal: AbortSignal,
  ): Promise<RunnerResult> {
    const body = JSON.stringify(work);
    return new Promise((resolve, reject) => {
      const req = request(
        origin + '/runner-work',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
          signal,
        },
        (response) => {
          if (response.statusCode !== 200) {
            response.resume();
            reject(new Error('The job-local backend refused the task.'));
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > RUNNER_RESULT_MAX_BYTES) {
              response.destroy(new Error(FailedRunnerResult.oversized));
              return;
            }
            chunks.push(chunk);
          });
          response.once('error', reject);
          response.once('end', () => {
            try {
              resolve(RunnerResult.parse(JSON.parse(Buffer.concat(chunks).toString())));
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      req.once('error', reject);
      req.end(body);
    });
  }

  private static async stopBackend(child: ChildProcess): Promise<void> {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    await Promise.race([exited, sleep(ContainerWork.backendStopGraceMs, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await exited;
    }
  }
}
