import { mkdir, readFile, readdir, rename, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RUNNER_JOB_TIMEOUT_MS, RUNNER_RESULT_MAX_BYTES } from '@pi-kit/remote-protocol';
import { FakeBackend, HostProcess, RunnerJob, RunnerSandbox, type BackendPlan } from './runner-fixture.testing';

class Workspace {
  readonly root: string;
  readonly checkout: string;

  private constructor(private readonly sandbox: RunnerSandbox) {
    this.root = sandbox.path('scratch');
    this.checkout = join(this.root, 'checkout');
  }

  static async create(sandbox: RunnerSandbox): Promise<Workspace> {
    const workspace = new Workspace(sandbox);
    await mkdir(workspace.checkout, { recursive: true });
    return workspace;
  }

  backend(plan: BackendPlan = { body: JSON.stringify(RunnerJob.result) }): Promise<FakeBackend> {
    return FakeBackend.install(this.sandbox.path('backend'), plan);
  }

  async offer(work: unknown = RunnerJob.work): Promise<void> {
    await writeFile(this.sandbox.path('work.json'), typeof work === 'string' ? work : JSON.stringify(work));
    await rename(this.sandbox.path('work.json'), join(this.root, 'work.json'));
  }

  async close(): Promise<void> {
    await writeFile(join(this.root, 'closed'), '');
  }

  execute(backend: FakeBackend, ...flags: string[]): Promise<void> {
    return this.sandbox.runner('execute', '--workspace', this.root, '--backend', backend.script, ...flags);
  }

  async result(): Promise<{ status: string; report: string }> {
    return JSON.parse(await readFile(join(this.root, 'result.json'), 'utf8'));
  }

  entries(): Promise<string[]> {
    return readdir(this.root);
  }
}

describe('runRunner execute', () => {
  let sandbox: RunnerSandbox;
  let host: HostProcess;
  let workspace: Workspace;

  beforeEach(async () => {
    sandbox = await RunnerSandbox.create();
    host = new HostProcess();
    workspace = await Workspace.create(sandbox);
  });

  afterEach(async () => {
    host.restore();
    vi.restoreAllMocks();
    await sandbox.remove();
  });

  describe('the job-local backend', () => {
    it('starts the backend in the checkout, posts the work and writes its result', async () => {
      const backend = await workspace.backend();
      await workspace.offer();
      await workspace.execute(backend);

      const start = (await backend.started())!;
      const { PI_KIT_TOKEN: token, PI_KIT_PORT: port, ...env } = start.env;
      expect(start).toMatchObject({
        script: backend.script,
        argv: [],
        cwd: workspace.checkout,
        workspace: ['checkout', 'home'],
      });
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(port).toMatch(/^\d+$/);
      expect(env).toEqual({
        PATH: sandbox.shims.directory,
        HOME: join(workspace.root, 'home'),
        TMPDIR: '/tmp',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
        NODE_ENV: 'production',
        PI_OFFLINE: '1',
        PI_SKIP_VERSION_CHECK: '1',
        PI_KIT_SKIP_ONBOARDING: '1',
        PI_KIT_PARENT_PID: String(process.pid),
        PI_KIT_CWD: workspace.checkout,
        PI_KIT_RUNNER_WORKSPACE: workspace.checkout,
        PI_KIT_WORKTREE_ROOT: join(workspace.root, 'worktrees'),
        PI_KIT_DATA_DIR: join(workspace.root, 'data'),
        PI_CODING_AGENT_DIR: join(workspace.root, 'agent'),
        PI_KIT_GH: 'none',
        PI_KIT_SECRET_STORE: `file:${join(workspace.root, 'secrets.json')}`,
      });

      const requests = await backend.requests();
      const probes = requests.slice(0, -1);
      const post = requests.at(-1)!;
      expect(probes.length).toBeGreaterThanOrEqual(1);
      for (const probe of probes) {
        expect(probe).toMatchObject({ method: 'GET', url: '/api/health', body: '' });
        expect(probe.headers.authorization).toBe(`Bearer ${token}`);
      }
      expect(post).toMatchObject({ method: 'POST', url: '/api/runner-work' });
      expect(post.headers.host).toBe(`127.0.0.1:${port}`);
      expect(post.headers.authorization).toBe(`Bearer ${token}`);
      expect(post.headers['content-type']).toBe('application/json');
      expect(post.headers['content-length']).toBe(String(Buffer.byteLength(post.body)));
      expect(JSON.parse(post.body)).toEqual(RunnerJob.work);

      expect(await workspace.result()).toEqual(RunnerJob.result);
      expect((await stat(join(workspace.root, 'result.json'))).mode & 0o777).toBe(0o600);
      expect(await workspace.entries()).toEqual(['checkout', 'home', 'result.json']);
      expect(await backend.signals()).toEqual(['SIGTERM']);
      expect(host.handlers('SIGINT')).toEqual([]);
      expect(host.handlers('SIGTERM')).toEqual([]);
    });

    it('fills the defaults of the work before it posts it', async () => {
      const { requiredSkills: _skills, keys: _keys, ...work } = RunnerJob.work;
      const backend = await workspace.backend();
      await workspace.offer(work);
      await workspace.execute(backend);
      const [post] = await backend.to('/api/runner-work');
      expect(JSON.parse(post.body)).toEqual({ ...work, requiredSkills: [], keys: {} });
    });

    it('trusts the workspace CA bundle and turns on debug logging when asked', async () => {
      vi.stubEnv('PI_KIT_RUNNER_DEBUG', '1');
      await writeFile(join(workspace.root, 'ca.pem'), 'team bundle');
      const backend = await workspace.backend();
      await workspace.offer();
      await workspace.execute(backend);
      expect((await backend.started())!.env).toMatchObject({
        NODE_EXTRA_CA_CERTS: join(workspace.root, 'ca.pem'),
        GIT_SSL_CAINFO: join(workspace.root, 'ca.pem'),
        LOG_LEVEL: 'debug',
      });
    });

    it('polls the health route until the backend is ready', async () => {
      const backend = await workspace.backend({ unhealthy: 2, body: JSON.stringify(RunnerJob.result) });
      await workspace.offer();
      await workspace.execute(backend);
      expect((await backend.requests()).map((request) => request.url)).toEqual([
        '/api/health',
        '/api/health',
        '/api/health',
        '/api/runner-work',
      ]);
      expect(await workspace.result()).toEqual(RunnerJob.result);
    });

    it('kills a backend that ignores SIGTERM and still writes the result', async () => {
      const backend = await workspace.backend({ ignoreTerm: true, body: JSON.stringify(RunnerJob.result) });
      await workspace.offer();
      const running = workspace.execute(backend);
      await backend.received('/api/runner-work');
      const posted = Date.now();
      await running;
      expect(Date.now() - posted).toBeGreaterThanOrEqual(2400);
      expect(await backend.signals()).toEqual(['SIGTERM']);
      expect(await workspace.result()).toEqual(RunnerJob.result);
    }, 15000);
  });

  describe('the backend path', () => {
    it('fails with the file error when the default backend is missing and leaves the work in place', async () => {
      await workspace.offer();
      await expect(sandbox.runner('execute', '--workspace', workspace.root)).rejects.toMatchObject({
        code: 'ENOENT',
        path: RunnerSandbox.defaults.backend,
      });
      expect(await workspace.entries()).toEqual(['checkout', 'work.json']);
    });

    it('prefers PI_KIT_RUNNER_BACKEND over the default and --backend over both', async () => {
      const fromEnv = await FakeBackend.install(sandbox.path('env-backend'), {
        body: JSON.stringify(RunnerJob.result),
      });
      const fromFlag = await workspace.backend();
      vi.stubEnv('PI_KIT_RUNNER_BACKEND', fromEnv.script);

      await workspace.offer();
      await sandbox.runner('execute', '--workspace', workspace.root);
      expect((await fromEnv.started())!.script).toBe(fromEnv.script);
      expect(await fromFlag.started()).toBeUndefined();
    });

    it('prefers --backend over PI_KIT_RUNNER_BACKEND', async () => {
      const fromEnv = await FakeBackend.install(sandbox.path('env-backend'));
      const fromFlag = await workspace.backend();
      vi.stubEnv('PI_KIT_RUNNER_BACKEND', fromEnv.script);
      await workspace.offer();
      await workspace.execute(fromFlag);
      expect((await fromFlag.started())!.script).toBe(fromFlag.script);
      expect(await fromEnv.started()).toBeUndefined();
    });
  });

  describe('the work message', () => {
    it('writes a failed result without starting the backend when there is no work', async () => {
      const backend = await workspace.backend();
      await workspace.execute(backend);
      const result = await workspace.result();
      expect(result).toEqual({ status: 'failed', report: expect.any(String), diff: '', check: 'skipped', logs: [] });
      expect(JSON.parse(result.report)).toMatchObject([{ code: 'invalid_type', expected: 'object', path: [] }]);
      expect(await backend.started()).toBeUndefined();
      expect(await workspace.entries()).toEqual(['checkout', 'result.json']);
    });

    it('consumes work that does not match the schema and reports the issue without its values', async () => {
      const backend = await workspace.backend();
      await workspace.offer({ ...RunnerJob.work, repository: 'git@github.com:acme/widgets.git' });
      await workspace.execute(backend);
      const result = await workspace.result();
      expect(result).toEqual({ status: 'failed', report: expect.any(String), diff: '', check: 'skipped', logs: [] });
      expect(JSON.parse(result.report)).toMatchObject([{ path: ['repository'] }]);
      expect(result.report).not.toContain(RunnerJob.secret);
      expect(await backend.started()).toBeUndefined();
      expect(await workspace.entries()).toEqual(['checkout', 'result.json']);
    });

    it('waits for the work with --wait-for-work', async () => {
      const backend = await workspace.backend();
      const running = workspace.execute(backend, '--wait-for-work');
      await sleep(450);
      expect(await workspace.entries()).toEqual(['checkout']);
      await workspace.offer();
      await running;
      expect(await workspace.result()).toEqual(RunnerJob.result);
    });

    it('returns without a result when the volume closes while it waits', async () => {
      const backend = await workspace.backend();
      const running = workspace.execute(backend, '--wait-for-work');
      await sleep(250);
      await workspace.close();
      await running;
      expect(await workspace.entries()).toEqual(['checkout', 'closed']);
      expect(await backend.started()).toBeUndefined();
      expect(host.handlers('SIGTERM')).toEqual([]);
    });

    it('refuses a work message that is a symbolic link', async () => {
      const backend = await workspace.backend();
      await writeFile(sandbox.path('outside.json'), JSON.stringify(RunnerJob.work));
      await symlink(sandbox.path('outside.json'), join(workspace.root, 'work.json'));
      await expect(workspace.execute(backend)).rejects.toThrow('Invalid runner message.');
      expect(await workspace.entries()).toEqual(['checkout', 'work.json']);
      expect(await backend.started()).toBeUndefined();
      expect(host.handlers('SIGTERM')).toEqual([]);
    });

    it('refuses a work message above the upload limit', async () => {
      const backend = await workspace.backend();
      await workspace.offer(JSON.stringify(RunnerJob.work).padEnd(RUNNER_RESULT_MAX_BYTES + 1));
      await expect(workspace.execute(backend)).rejects.toThrow('Invalid runner message.');
      expect(await backend.started()).toBeUndefined();
    });

    it('accepts a work message of exactly the upload limit', async () => {
      const backend = await workspace.backend();
      await workspace.offer(JSON.stringify(RunnerJob.work).padEnd(RUNNER_RESULT_MAX_BYTES));
      await workspace.execute(backend);
      expect(await workspace.result()).toEqual(RunnerJob.result);
    });

    it('fails with the parser error on a work message that is not JSON', async () => {
      const backend = await workspace.backend();
      await workspace.offer('{"repository":');
      await expect(workspace.execute(backend)).rejects.toMatchObject({ name: 'SyntaxError' });
      expect(await workspace.entries()).toEqual(['checkout', 'work.json']);
    });
  });

  describe('a failing backend', () => {
    it('reports a backend that exits before it is healthy', async () => {
      const backend = await workspace.backend({ exit: 1 });
      await workspace.offer();
      await workspace.execute(backend);
      expect(await workspace.result()).toEqual({
        status: 'failed',
        report: 'The job-local pi-kit backend did not start.',
        diff: '',
        check: 'skipped',
        logs: [],
      });
      expect(await backend.started()).toBeDefined();
      expect(await workspace.entries()).toEqual(['checkout', 'home', 'result.json']);
    });

    it.each([400, 404, 500])('reports a backend that answers the work with %i', async (status) => {
      const backend = await workspace.backend({ status, body: JSON.stringify({ message: RunnerJob.secret }) });
      await workspace.offer();
      await workspace.execute(backend);
      expect(await workspace.result()).toEqual({
        status: 'failed',
        report: 'The job-local backend refused the task.',
        diff: '',
        check: 'skipped',
        logs: [],
      });
      expect(await backend.signals()).toEqual(['SIGTERM']);
    });

    it('reports the schema issues of a result it cannot accept', async () => {
      const backend = await workspace.backend({ body: JSON.stringify({ ...RunnerJob.result, status: 'done' }) });
      await workspace.offer();
      await workspace.execute(backend);
      const result = await workspace.result();
      expect(result).toEqual({ status: 'failed', report: expect.any(String), diff: '', check: 'skipped', logs: [] });
      expect(JSON.parse(result.report)).toMatchObject([{ path: ['status'] }]);
    });

    it('cuts the report of a failure to 8000 characters', async () => {
      const extras = Object.fromEntries(Array.from({ length: 900 }, (_, index) => [`extra${index}`, index]));
      const backend = await workspace.backend({ body: JSON.stringify({ ...RunnerJob.result, ...extras }) });
      await workspace.offer();
      await workspace.execute(backend);
      const result = await workspace.result();
      expect(result.status).toBe('failed');
      expect(result.report).toHaveLength(8000);
      expect(result.report).toContain('unrecognized_keys');
    });

    it('reports the parser error of a result that is not JSON', async () => {
      const backend = await workspace.backend({ body: 'Internal error' });
      await workspace.offer();
      await workspace.execute(backend);
      const result = await workspace.result();
      expect(result).toEqual({ status: 'failed', report: expect.any(String), diff: '', check: 'skipped', logs: [] });
      expect(result.report).toContain('is not valid JSON');
    });

    it('reports a result above the upload limit', async () => {
      const backend = await workspace.backend({ body: JSON.stringify(RunnerJob.sized(RUNNER_RESULT_MAX_BYTES + 1)) });
      await workspace.offer();
      await workspace.execute(backend);
      expect(await workspace.result()).toEqual({
        status: 'failed',
        report: 'The result exceeds the runner upload limit.',
        diff: '',
        check: 'skipped',
        logs: [],
      });
    });

    it('accepts a result of exactly the upload limit', async () => {
      const result = RunnerJob.sized(RUNNER_RESULT_MAX_BYTES);
      const backend = await workspace.backend({ body: JSON.stringify(result) });
      await workspace.offer();
      await workspace.execute(backend);
      expect(await workspace.result()).toEqual(result);
    });

    it('reports the job timeout and stops the backend', async () => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      const budget = new AbortController();
      const timeouts = vi
        .spyOn(AbortSignal, 'timeout')
        .mockImplementation((ms) => (ms === RUNNER_JOB_TIMEOUT_MS ? budget.signal : timeout(ms)));
      const backend = await workspace.backend({ hold: true });
      await workspace.offer();
      const running = workspace.execute(backend);
      await backend.received('/api/runner-work');
      budget.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
      await running;

      expect(timeouts).toHaveBeenCalledWith(30 * 60 * 1000);
      expect(await workspace.result()).toEqual({
        status: 'failed',
        report: 'The operation was aborted',
        diff: '',
        check: 'skipped',
        logs: [],
      });
      expect(await backend.signals()).toEqual(['SIGTERM']);
    });
  });

  describe('stopping', () => {
    it('stops the backend and writes no result when the volume closes', async () => {
      const backend = await workspace.backend({ hold: true });
      await workspace.offer();
      const running = workspace.execute(backend);
      await backend.received('/api/runner-work');
      await workspace.close();
      await running;
      expect(await workspace.entries()).toEqual(['checkout', 'closed', 'home']);
      expect(await backend.signals()).toEqual(['SIGTERM']);
    });

    it.each(['SIGINT', 'SIGTERM'] as const)('stops the backend and writes no result on %s', async (signal) => {
      const backend = await workspace.backend({ hold: true });
      await workspace.offer();
      const running = workspace.execute(backend);
      await backend.received('/api/runner-work');
      expect(host.handlers(signal)).toHaveLength(1);
      host.deliver(signal);
      await running;
      expect(await workspace.entries()).toEqual(['checkout', 'home']);
      expect(await backend.signals()).toEqual(['SIGTERM']);
      expect(host.handlers('SIGINT')).toEqual([]);
      expect(host.handlers('SIGTERM')).toEqual([]);
    });
  });
});
