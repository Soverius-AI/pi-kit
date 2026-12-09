import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { RUNNER_RESULT_MAX_BYTES } from '@pi-kit/remote-protocol';
import { FakeRelay, HostProcess, RelayCertificate, RunnerJob, RunnerSandbox } from './runner-fixture.testing';

describe('runRunner run', () => {
  const image = 'registry.example.test/pi-kit/runner:1.4';
  const heartbeat = `/jobs/${RunnerJob.id}/heartbeat`;
  const complete = `/jobs/${RunnerJob.id}/complete`;
  const hardened = [
    '-c',
    'protocol.allow=never',
    '-c',
    'protocol.https.allow=always',
    '-c',
    'http.followRedirects=false',
  ];
  const stopped = {
    preparing: {
      status: 'failed',
      report: 'Runner stopped while preparing the job workspace.',
      diff: '',
      check: 'skipped',
      logs: ['Preparing the job workspace.'],
    },
    fetching: {
      status: 'failed',
      report: 'Runner stopped while fetching the pinned Git commit.',
      diff: '',
      check: 'skipped',
      logs: ['Fetching the pinned Git commit.'],
    },
    executing: {
      status: 'failed',
      report: 'Runner stopped while executing the agent in an isolated container.',
      diff: '',
      check: 'skipped',
      logs: ['Executing the agent in an isolated container.'],
    },
  };
  const release = '/release';
  const unreadWork = `Cloud assigned job ${RunnerJob.id}, but this runner could not read its work`;
  let certificate: RelayCertificate;
  let sandbox: RunnerSandbox;
  let relay: FakeRelay;
  let host: HostProcess;

  beforeAll(async () => {
    certificate = await RelayCertificate.issue();
    certificate.trust();
  });

  afterAll(() => certificate.forget());

  beforeEach(async () => {
    sandbox = await RunnerSandbox.create();
    relay = await FakeRelay.start(certificate);
    host = new HostProcess();
    await sandbox.enrolled(relay.origin);
    vi.stubEnv('PI_KIT_RUNNER_EXECUTOR_IMAGE', image);
  });

  afterEach(async () => {
    host.restore();
    vi.restoreAllMocks();
    await relay.close();
    await sandbox.remove();
  });

  describe('executor configuration', () => {
    it.each([undefined, '-registry/runner', 'runner image'])(
      'requires an installed image and refuses %j',
      async (name) => {
        vi.stubEnv('PI_KIT_RUNNER_EXECUTOR_IMAGE', name);
        await expect(sandbox.runner('run', '--once')).rejects.toThrow(
          'Set PI_KIT_RUNNER_EXECUTOR_IMAGE to an installed pi-kit runner image.',
        );
        expect(await sandbox.shims.commands('docker')).toEqual([]);
        expect(relay.requests).toEqual([]);
      },
    );

    it.each(['host', 'runner jobs', 'jobs/net'])('refuses the Docker network %j', async (network) => {
      vi.stubEnv('PI_KIT_RUNNER_EXECUTOR_NETWORK', network);
      await expect(sandbox.runner('run', '--once')).rejects.toThrow('Use an isolated Docker network for runner jobs.');
      expect(await sandbox.shims.commands('docker')).toEqual([]);
    });

    it('refuses to run as root', async () => {
      vi.spyOn(process, 'getuid').mockReturnValue(0);
      await expect(sandbox.runner('run', '--once')).rejects.toThrow('Start the runner as a non-root account.');
      expect(await sandbox.shims.commands('docker')).toEqual([]);
    });

    it('fails when Docker does not have the image', async () => {
      await sandbox.shims.rule({ program: 'docker', args: ['image', 'inspect'], exit: 1, stderr: 'No such image' });
      await expect(sandbox.runner('run', '--once')).rejects.toThrow(
        'The local Docker engine cannot find the configured runner image.',
      );
      expect(await sandbox.shims.commands('docker')).toEqual([['image', 'inspect', image]]);
      expect(relay.requests).toEqual([]);
    });

    it.each([undefined, 'git@github.com:acme/widgets.git', 'https://token@github.com/acme/widgets'])(
      'needs an exact HTTPS repository for the Git token and refuses %j',
      async (repository) => {
        vi.stubEnv('PI_KIT_RUNNER_GIT_TOKEN_FILE', await sandbox.grant());
        vi.stubEnv('PI_KIT_RUNNER_GIT_TOKEN_REPOSITORY', repository);
        await expect(sandbox.runner('run', '--once')).rejects.toThrow(
          'Set PI_KIT_RUNNER_GIT_TOKEN_REPOSITORY to the exact HTTPS repository for the Git token.',
        );
      },
    );

    it('fails with the file error when the Git token file is missing', async () => {
      vi.stubEnv('PI_KIT_RUNNER_GIT_TOKEN_FILE', sandbox.path('missing-token'));
      vi.stubEnv('PI_KIT_RUNNER_GIT_TOKEN_REPOSITORY', RunnerJob.work.repository);
      await expect(sandbox.runner('run', '--once')).rejects.toMatchObject({ code: 'ENOENT', syscall: 'access' });
    });

    it('refuses a scratch volume name Docker would not accept', async () => {
      vi.stubEnv('PI_KIT_RUNNER_EXECUTOR_SCRATCH_VOLUME', 'scratch volume');
      await expect(sandbox.runner('run', '--once')).rejects.toThrow('Provide a valid Docker scratch volume name.');
      expect(await sandbox.shims.commands('docker')).toEqual([]);
    });

    it('reports an unreachable Docker engine for a scratch volume', async () => {
      vi.stubEnv('PI_KIT_RUNNER_EXECUTOR_SCRATCH_VOLUME', 'pi-kit-scratch');
      await sandbox.shims.rule({ program: 'docker', args: ['version'], exit: 1, stderr: 'Cannot connect' });
      await expect(sandbox.runner('run', '--once')).rejects.toThrow(
        'Cannot reach the Docker engine. Check that the runner can access the Docker socket.',
      );
      expect(await sandbox.shims.commands('docker')).toEqual([
        ['version', '--format', '{{.Client.APIVersion}} {{.Server.APIVersion}}'],
      ]);
    });

    it.each(['1.44 1.51\n', '1.51 1.44\n', '0.99 1.51\n', 'unknown\n'])(
      'requires volume subpath support and refuses the API versions %j',
      async (stdout) => {
        vi.stubEnv('PI_KIT_RUNNER_EXECUTOR_SCRATCH_VOLUME', 'pi-kit-scratch');
        await sandbox.shims.rule({ program: 'docker', args: ['version'], stdout });
        await expect(sandbox.runner('run', '--once')).rejects.toThrow(
          'Docker volume subpaths require Docker Engine and CLI API version 1.45 or later.',
        );
      },
    );

    it('asks for the scratch volume mount when Docker does not know the volume', async () => {
      vi.stubEnv('PI_KIT_RUNNER_EXECUTOR_SCRATCH_VOLUME', 'pi-kit-scratch');
      await sandbox.shims.rule({ program: 'docker', args: ['version'], stdout: '1.45 2.0\n' });
      await sandbox.shims.rule({ program: 'docker', args: ['volume', 'inspect'], exit: 1 });
      await expect(sandbox.runner('run', '--once')).rejects.toThrow(
        'Mount the writable Docker scratch volume pi-kit-scratch at /var/lib/pi-kit-runner-jobs.',
      );
      expect(await sandbox.shims.commands('docker')).not.toContainEqual(['image', 'inspect', image]);
    });

    it('checks the executor before it reads the profile', async () => {
      await rm(sandbox.config);
      await expect(sandbox.runner('run', '--once')).rejects.toMatchObject({ code: 'ENOENT', path: sandbox.config });
      expect(await sandbox.shims.commands('docker')).toEqual([['image', 'inspect', image]]);
    });

    it.each(['http://127.0.0.1:8443', 'https://cloud.example.test/'])(
      'refuses a profile whose origin is %s',
      async (origin) => {
        await writeFile(
          sandbox.config,
          JSON.stringify({ origin, id: RunnerJob.runner, credential: RunnerJob.credential }),
        );
        await expect(sandbox.runner('run', '--once')).rejects.toMatchObject({ name: 'ZodError' });
      },
    );
  });

  describe('claiming', () => {
    it('asks the relay for one job and returns when there is none', async () => {
      await sandbox.runner('run', '--once');
      expect(relay.requests).toHaveLength(1);
      const [claim] = relay.requests;
      expect(claim.method).toBe('POST');
      expect(claim.path).toBe('/api/remote/runners/claim');
      expect(claim.headers.authorization).toBe(`Bearer ${RunnerJob.credential}`);
      expect(claim.headers['content-type']).toBe('application/json');
      expect(claim.headers['x-pi-kit-team-skills']).toBe('1');
      expect(claim.body).toEqual({});
      expect(await sandbox.shims.commands('git')).toEqual([]);
      expect(await sandbox.shims.commands('docker')).toEqual([['image', 'inspect', image]]);
      expect(JSON.parse(await readFile(sandbox.config, 'utf8'))).toMatchObject({ id: RunnerJob.runner });
    });

    it('names its model provider in the claim', async () => {
      vi.stubEnv('PI_KIT_RUNNER_PROVIDER', 'anthropic');
      await sandbox.runner('run', '--once');
      expect(relay.requests.map((request) => request.body)).toEqual([{ provider: 'anthropic' }]);
    });

    it('deletes an ephemeral profile before it claims', async () => {
      const present: boolean[] = [];
      relay.script('/claim', () => {
        present.push(existsSync(sandbox.config));
        return { status: 204 };
      });
      await sandbox.runner('run', '--once', '--ephemeral');
      expect(present).toEqual([false]);
      expect(relay.requests[0].headers.authorization).toBe(`Bearer ${RunnerJob.credential}`);
    });

    it('explains a claim the relay refuses for a missing provider', async () => {
      relay.script('/claim', { status: 422 });
      await expect(sandbox.runner('run')).rejects.toThrow('Configure an approved model provider on this runner.');
      expect(relay.requests).toHaveLength(1);
    });

    it.each([401, 403, 404, 409])('stops for good when the relay answers a claim with %i', async (status) => {
      relay.script('/claim', { status });
      await expect(sandbox.runner('run')).rejects.toThrow(`Cloud returned HTTP ${status}.`);
      expect(relay.requests).toHaveLength(1);
      expect(host.handlers('SIGTERM')).toEqual([]);
    });

    it('fails a one-job runner when the relay is unavailable', async () => {
      relay.script('/claim', { status: 500 });
      await expect(sandbox.runner('run', '--once')).rejects.toThrow('Cloud returned HTTP 500.');
    });

    it('does not follow a redirect', async () => {
      relay.script('/claim', { status: 307, headers: { Location: `${relay.origin}/api/remote/runners/elsewhere` } });
      await expect(sandbox.runner('run', '--once')).rejects.toThrow('fetch failed');
      expect(relay.requests).toHaveLength(1);
    });

    it('fails a one-job runner on a claim it cannot read, after it gave the job back', async () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      relay.script('/claim', { status: 200, body: { ...RunnerJob.claim(), heartbeatMs: 0 } });
      await expect(sandbox.runner('run', '--once')).rejects.toMatchObject({
        message: 'Cloud assigned a job that this runner could not read.',
        cause: { name: 'ZodError' },
      });
      expect(relay.requests.map((request) => [request.method, request.path, request.body])).toEqual([
        ['POST', '/api/remote/runners/claim', {}],
        ['POST', '/api/remote/runners/release', { lease: { id: RunnerJob.id, attempt: 3 } }],
      ]);
      expect(relay.to(release)[0].headers.authorization).toBe(`Bearer ${RunnerJob.credential}`);
      expect(logged.mock.calls).toEqual([[`${unreadWork}. It gave the job back to Cloud.`]]);
    });

    it('logs an unavailable relay and claims again three seconds later', async () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      relay.script('/claim', { status: 500 }, { status: 204 });
      const running = sandbox.runner('run');
      const [first, second] = await relay.received('/claim', 2);
      host.deliver('SIGTERM');
      await running;
      expect(second.at - first.at).toBeGreaterThanOrEqual(2900);
      expect(second.at - first.at).toBeLessThan(4500);
      expect(logged.mock.calls).toEqual([['Cloud is unavailable. The runner will reconnect.']]);
    }, 10000);

    it.each([
      { name: 'names no attempt', body: { id: RunnerJob.id } },
      { name: 'has no body', body: undefined },
    ])('gives back whatever it holds after a claim that $name and keeps running', async ({ body }) => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      relay.script('/claim', { status: 200, body }, { status: 204 });
      const running = sandbox.runner('run');
      await vi.waitFor(() =>
        expect(logged.mock.calls).toEqual([
          [
            'Cloud assigned a job, but this runner could not read which one. It gave any job it held back to Cloud. It will ask again in 3 seconds.',
          ],
        ]),
      );
      host.deliver('SIGINT');
      await running;
      expect(relay.requests.map((request) => [request.path, request.body])).toEqual([
        ['/api/remote/runners/claim', {}],
        ['/api/remote/runners/release', {}],
      ]);
    });

    it('gives a claimed job whose work it cannot read back to Cloud and claims again', async () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      relay.script('/claim', { status: 200, body: { ...RunnerJob.claim(), heartbeatMs: 0 } }, { status: 204 });
      const running = sandbox.runner('run');
      await relay.received('/claim', 2);
      host.deliver('SIGINT');
      await running;
      expect(relay.requests.map((request) => [request.path, request.body])).toEqual([
        ['/api/remote/runners/claim', {}],
        ['/api/remote/runners/release', { lease: { id: RunnerJob.id, attempt: 3 } }],
        ['/api/remote/runners/claim', {}],
      ]);
      expect(logged.mock.calls).toEqual([
        [`${unreadWork}. It gave the job back to Cloud. It will ask again in 3 seconds.`],
      ]);
    }, 10000);

    it.each([
      { name: 'cannot be reached for the release', status: 500 },
      { name: 'does not know how to release', status: 404 },
    ])('says that the job stays leased when Cloud $name', async ({ status }) => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      relay.script('/claim', { status: 200, body: { ...RunnerJob.claim(), heartbeatMs: 0 } }, { status: 204 });
      relay.script(release, { status });
      const running = sandbox.runner('run');
      await vi.waitFor(() => expect(logged).toHaveBeenCalled());
      host.deliver('SIGINT');
      await running;
      expect(relay.to(complete)).toEqual([]);
      expect(logged.mock.calls).toEqual([
        [
          `${unreadWork} or give it back. The job stays leased until Cloud reclaims it. It will ask again in 3 seconds.`,
        ],
      ]);
    });

    it('says that Cloud took the job back first when the release comes too late, and keeps running', async () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      relay.script('/claim', { status: 200, body: { ...RunnerJob.claim(), heartbeatMs: 0 } }, { status: 204 });
      relay.script(release, { status: 409 });
      const running = sandbox.runner('run');
      await vi.waitFor(() => expect(logged).toHaveBeenCalled());
      host.deliver('SIGINT');
      await running;
      expect(logged.mock.calls).toEqual([
        [`${unreadWork}. Cloud had already taken the job back. It will ask again in 3 seconds.`],
      ]);
    });

    it('returns on SIGTERM while a claim is in flight and removes its signal handlers', async () => {
      relay.script('/claim', { status: 200, hold: true });
      const running = sandbox.runner('run');
      await relay.received('/claim');
      expect(host.handlers('SIGINT')).toHaveLength(1);
      expect(host.handlers('SIGTERM')).toHaveLength(1);
      host.deliver('SIGTERM');
      await running;
      expect(host.handlers('SIGINT')).toEqual([]);
      expect(host.handlers('SIGTERM')).toEqual([]);
    });

    it('returns on SIGINT while it waits for the next claim', async () => {
      const running = sandbox.runner('run');
      await relay.received('/claim');
      await sleep(100);
      const signalled = Date.now();
      host.deliver('SIGINT');
      await running;
      expect(Date.now() - signalled).toBeLessThan(1500);
      expect(relay.requests).toHaveLength(1);
      expect(host.handlers('SIGINT')).toEqual([]);
    });
  });

  describe('a job in a container', () => {
    beforeEach(() => {
      relay.script('/claim', { status: 200, body: RunnerJob.claim() });
    });

    it('fetches the pinned commit, runs the image and uploads its result', async () => {
      await sandbox.shims.container(RunnerJob.result);
      await sandbox.runner('run', '--once');

      const git = await sandbox.shims.calls('git');
      const root = dirname(git[0].cwd);
      expect(dirname(root)).toBe(sandbox.tmp);
      expect(basename(root)).toMatch(/^pikit-runner-job-.{6}$/);
      expect(git.map((call) => call.cwd)).toEqual(Array(3).fill(join(root, 'checkout')));
      expect(git.map((call) => call.argv)).toEqual([
        [...hardened, 'init', '--template='],
        [...hardened, 'fetch', '--depth=1', RunnerJob.work.repository, RunnerJob.work.commit],
        [...hardened, 'checkout', '--detach', RunnerJob.work.commit],
      ]);

      const docker = await sandbox.shims.calls('docker');
      const container = docker[1].argv[3];
      expect(container).toMatch(/^pikit-job-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(docker.map((call) => call.argv)).toEqual([
        ['image', 'inspect', image],
        [
          'run',
          '--rm',
          '--name',
          container,
          '--user',
          `${process.getuid?.()}:${process.getgid?.()}`,
          '--cap-drop',
          'ALL',
          '--security-opt',
          'no-new-privileges',
          '--read-only',
          '--pids-limit',
          '512',
          '--tmpfs',
          '/tmp:rw,nosuid,nodev,size=1g',
          '--mount',
          `type=bind,source=${root},target=/scratch`,
          image,
          'execute',
          '--workspace',
          '/scratch',
        ],
        ['rm', '-f', container],
      ]);
      expect(Object.keys(docker[1].scratch!).sort()).toEqual(['agent/', 'checkout/', 'work.json']);
      expect(JSON.parse(docker[1].scratch!['work.json'])).toEqual(RunnerJob.work);

      expect(relay.requests.map((request) => request.path)).toEqual([
        '/api/remote/runners/claim',
        `/api/remote/runners/jobs/${RunnerJob.id}/complete`,
      ]);
      const [completion] = relay.to(complete);
      expect(completion.method).toBe('POST');
      expect(completion.headers.authorization).toBe(`Bearer ${RunnerJob.credential}`);
      expect(completion.headers['content-type']).toBe('application/json');
      expect(completion.headers['x-pi-kit-team-skills']).toBeUndefined();
      expect(completion.body).toEqual({ attempt: 3, result: RunnerJob.result });
      expect(await readdir(sandbox.tmp)).toEqual([]);
    });

    it('gives git a closed environment and Docker the environment of the runner', async () => {
      vi.stubEnv('PI_KIT_RUNNER_PROVIDER', 'anthropic');
      await sandbox.shims.container(RunnerJob.result);
      await sandbox.runner('run', '--once');
      const closed = {
        PATH: sandbox.shims.directory,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
      };
      expect((await sandbox.shims.calls('git')).map((call) => call.env)).toEqual([closed, closed, closed]);
      expect((await sandbox.shims.calls('docker'))[1].env).toMatchObject({
        PATH: sandbox.shims.directory,
        TMPDIR: sandbox.tmp,
        PI_KIT_RUNNER_PROVIDER: 'anthropic',
        PI_KIT_RUNNER_EXECUTOR_IMAGE: image,
      });
    });

    it('authenticates git through its environment when the token is scoped to the repository', async () => {
      await writeFile(sandbox.path('git-token'), ' ghp_scopedtoken\n');
      vi.stubEnv('PI_KIT_RUNNER_GIT_TOKEN_FILE', sandbox.path('git-token'));
      vi.stubEnv('PI_KIT_RUNNER_GIT_TOKEN_REPOSITORY', RunnerJob.work.repository + '/');
      await sandbox.shims.container(RunnerJob.result);
      await sandbox.runner('run', '--once');

      const basic = Buffer.from('x-access-token:ghp_scopedtoken').toString('base64');
      const git = await sandbox.shims.calls('git');
      expect(git).toHaveLength(3);
      for (const call of git) {
        expect(call.env).toEqual({
          PATH: sandbox.shims.directory,
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_TERMINAL_PROMPT: '0',
          GIT_CONFIG_COUNT: '1',
          GIT_CONFIG_KEY_0: `http.${RunnerJob.work.repository}.extraheader`,
          GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
        });
        expect(call.argv.join(' ')).not.toContain('ghp_scopedtoken');
        expect(call.argv.join(' ')).not.toContain(basic);
      }
      const [, container] = await sandbox.shims.calls('docker');
      expect(JSON.stringify([container.argv, container.scratch])).not.toContain('ghp_scopedtoken');
      expect(JSON.stringify([container.argv, container.scratch])).not.toContain(basic);
      expect(relay.to(complete)[0].body).toEqual({ attempt: 3, result: RunnerJob.result });
    });

    it('keeps the Git token away from a repository it is not scoped to', async () => {
      await writeFile(sandbox.path('git-token'), 'ghp_scopedtoken\n');
      vi.stubEnv('PI_KIT_RUNNER_GIT_TOKEN_FILE', sandbox.path('git-token'));
      vi.stubEnv('PI_KIT_RUNNER_GIT_TOKEN_REPOSITORY', 'https://github.com/acme/widgets-private');
      await sandbox.shims.container(RunnerJob.result);
      await sandbox.runner('run', '--once');
      for (const call of await sandbox.shims.calls('git'))
        expect(Object.keys(call.env).sort()).toEqual([
          'GIT_CONFIG_GLOBAL',
          'GIT_CONFIG_NOSYSTEM',
          'GIT_TERMINAL_PROMPT',
          'PATH',
        ]);
    });

    it('fails the job in the preparing stage when the scoped Git token is empty', async () => {
      await writeFile(sandbox.path('git-token'), ' \n');
      vi.stubEnv('PI_KIT_RUNNER_GIT_TOKEN_FILE', sandbox.path('git-token'));
      vi.stubEnv('PI_KIT_RUNNER_GIT_TOKEN_REPOSITORY', RunnerJob.work.repository);
      await sandbox.runner('run', '--once');
      expect(relay.to(complete)[0].body).toEqual({ attempt: 3, result: stopped.preparing });
      expect(await sandbox.shims.commands('git')).toEqual([]);
      expect(await readdir(sandbox.tmp)).toEqual([]);
    });

    it('passes the trust settings to git and copies the Node CA bundle into the workspace', async () => {
      await writeFile(sandbox.path('node-ca.pem'), 'node bundle');
      await writeFile(sandbox.path('git-ca.pem'), 'git bundle');
      vi.stubEnv('NODE_EXTRA_CA_CERTS', sandbox.path('node-ca.pem'));
      vi.stubEnv('GIT_SSL_CAINFO', sandbox.path('git-ca.pem'));
      vi.stubEnv('SSL_CERT_FILE', '/etc/ssl/team.pem');
      vi.stubEnv('SystemRoot', 'C:\\Windows');
      await sandbox.shims.container(RunnerJob.result);
      await sandbox.runner('run', '--once');
      expect((await sandbox.shims.calls('git'))[1].env).toEqual({
        PATH: sandbox.shims.directory,
        SystemRoot: 'C:\\Windows',
        GIT_SSL_CAINFO: sandbox.path('git-ca.pem'),
        SSL_CERT_FILE: '/etc/ssl/team.pem',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
      });
      expect((await sandbox.shims.calls('docker'))[1].scratch).toMatchObject({ 'ca.pem': 'node bundle' });
    });

    it('copies the Git CA bundle into the workspace when Node has none', async () => {
      await writeFile(sandbox.path('git-ca.pem'), 'git bundle');
      vi.stubEnv('GIT_SSL_CAINFO', sandbox.path('git-ca.pem'));
      await sandbox.shims.container(RunnerJob.result);
      await sandbox.runner('run', '--once');
      expect((await sandbox.shims.calls('docker'))[1].scratch).toMatchObject({ 'ca.pem': 'git bundle' });
    });

    it('fails the job in the preparing stage when the CA bundle cannot be copied', async () => {
      vi.stubEnv('GIT_SSL_CAINFO', sandbox.path('missing-ca.pem'));
      await sandbox.runner('run', '--once');
      expect(relay.to(complete)[0].body).toEqual({ attempt: 3, result: stopped.preparing });
      expect(await sandbox.shims.commands('git')).toEqual([]);
    });

    it('copies the model settings and skills of the runner into the agent directory', async () => {
      const source = sandbox.path('agent-config');
      await mkdir(join(source, 'skills', 'review'), { recursive: true });
      await writeFile(join(source, 'models.json'), '{"providers":{}}');
      await writeFile(join(source, 'auth.json'), '{"token":"oauth"}');
      await writeFile(join(source, 'skills', 'review', 'SKILL.md'), '# Review');
      vi.stubEnv('PI_KIT_RUNNER_AGENT_CONFIG', source);
      await sandbox.shims.container(RunnerJob.result);
      await sandbox.runner('run', '--once');
      const { scratch } = (await sandbox.shims.calls('docker'))[1];
      expect(Object.keys(scratch!).sort()).toEqual([
        'agent/',
        'agent/models.json',
        'agent/skills/',
        'agent/skills/review/',
        'agent/skills/review/SKILL.md',
        'checkout/',
        'work.json',
      ]);
      expect(scratch).toMatchObject({
        'agent/models.json': '{"providers":{}}',
        'agent/skills/review/SKILL.md': '# Review',
      });
    });

    it('joins the configured network and forwards the debug flag to the container', async () => {
      vi.stubEnv('PI_KIT_RUNNER_EXECUTOR_NETWORK', 'runner-jobs');
      vi.stubEnv('PI_KIT_RUNNER_DEBUG', '1');
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await sandbox.shims.container(RunnerJob.result);
      await sandbox.runner('run', '--once');
      const { argv } = (await sandbox.shims.calls('docker'))[1];
      expect(argv.slice(argv.indexOf('--mount') + 2)).toEqual([
        '--env',
        'PI_KIT_RUNNER_DEBUG=1',
        '--network',
        'runner-jobs',
        image,
        'execute',
        '--workspace',
        '/scratch',
      ]);
      expect(logged).not.toHaveBeenCalled();
    });

    it.each(['init', 'fetch', 'checkout'])(
      'reports a failed git %s as a stopped fetch without its output',
      async (step) => {
        const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await sandbox.shims.rule({
          program: 'git',
          args: [step],
          exit: 128,
          stderr: "fatal: unable to access 'https://x-access-token:ghp_scopedtoken@github.com/acme/widgets/'\n",
        });
        await sandbox.runner('run', '--once');
        const [completion] = relay.to(complete);
        expect(completion.body).toEqual({ attempt: 3, result: stopped.fetching });
        expect(JSON.stringify(completion.body)).not.toContain('ghp_scopedtoken');
        expect((await sandbox.shims.commands('git')).at(-1)).toContain(step);
        expect(await sandbox.shims.commands('docker')).toEqual([['image', 'inspect', image]]);
        expect(await readdir(sandbox.tmp)).toEqual([]);
        expect(logged).not.toHaveBeenCalled();
      },
    );

    it('reports a failed container as a stopped execution without its output', async () => {
      await sandbox.shims.rule({
        program: 'docker',
        args: ['run'],
        exit: 125,
        stderr: `docker: Error response from daemon: ${RunnerJob.secret}\n`,
      });
      await sandbox.runner('run', '--once');
      const [completion] = relay.to(complete);
      expect(completion.body).toEqual({ attempt: 3, result: stopped.executing });
      expect(JSON.stringify(completion.body)).not.toContain(RunnerJob.secret);
      const docker = await sandbox.shims.commands('docker');
      expect(docker.at(-1)).toEqual(['rm', '-f', docker[1][3]]);
      expect(await readdir(sandbox.tmp)).toEqual([]);
    });

    it('logs the stage and the exit code of a failure in debug mode', async () => {
      vi.stubEnv('PI_KIT_RUNNER_DEBUG', '1');
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await sandbox.shims.rule({ program: 'docker', args: ['run'], exit: 125 });
      await sandbox.runner('run', '--once');
      expect(logged.mock.calls).toEqual([['Executing the agent in an isolated container.', 125]]);
    });

    it('reports a result that does not match the schema as a stopped execution', async () => {
      await sandbox.shims.container({ ...RunnerJob.result, status: 'done' });
      await sandbox.runner('run', '--once');
      expect(relay.to(complete)[0].body).toEqual({ attempt: 3, result: stopped.executing });
    });

    it('reports a result file above the upload limit as a stopped execution', async () => {
      await sandbox.shims.container(RunnerJob.sized(RUNNER_RESULT_MAX_BYTES + 1));
      await sandbox.runner('run', '--once');
      expect(relay.to(complete)[0].body).toEqual({ attempt: 3, result: stopped.executing });
    });

    it('replaces a result that only exceeds the upload limit once it is wrapped', async () => {
      await sandbox.shims.container(RunnerJob.sized(RUNNER_RESULT_MAX_BYTES));
      await sandbox.runner('run', '--once');
      expect(relay.to(complete)[0].body).toEqual({
        attempt: 3,
        result: {
          status: 'failed',
          report: 'The result exceeds the runner upload limit.',
          diff: '',
          check: 'skipped',
          logs: [],
        },
      });
    });

    it('uploads a wrapped result of exactly the upload limit unchanged', async () => {
      const wrapper = Buffer.byteLength(JSON.stringify({ attempt: 3, result: null })) - 4;
      const result = RunnerJob.sized(RUNNER_RESULT_MAX_BYTES - wrapper);
      await sandbox.shims.container(result);
      await sandbox.runner('run', '--once');
      const [completion] = relay.to(complete);
      expect(Number(completion.headers['content-length'])).toBe(RUNNER_RESULT_MAX_BYTES);
      expect(completion.body).toEqual({ attempt: 3, result });
    });
  });

  describe('the lease', () => {
    it('sends heartbeats for the attempt while the job runs and none after it', async () => {
      relay.script('/claim', { status: 200, body: RunnerJob.claim(40) });
      await sandbox.shims.container(RunnerJob.result, 300);
      await sandbox.runner('run', '--once');

      const beats = relay.to(heartbeat);
      expect(beats.length).toBeGreaterThanOrEqual(2);
      for (const beat of beats) {
        expect(beat.method).toBe('POST');
        expect(beat.headers.authorization).toBe(`Bearer ${RunnerJob.credential}`);
        expect(beat.headers['x-pi-kit-team-skills']).toBeUndefined();
        expect(beat.body).toEqual({ attempt: 3 });
      }
      expect(relay.to(complete)).toHaveLength(1);
      const settled = relay.requests.length;
      await sleep(150);
      expect(relay.requests).toHaveLength(settled);
    });

    it.each([401, 403, 404, 409])('abandons the job without a result when a heartbeat answers %i', async (status) => {
      let lost = false;
      relay.script('/claim', { status: 200, body: RunnerJob.claim(40) });
      relay.script(heartbeat, () => ({ status: lost ? status : 204 }));
      await sandbox.shims.rule({ program: 'docker', args: ['run'], hang: true });
      const running = sandbox.runner('run', '--once');
      await vi.waitFor(async () => expect(await sandbox.shims.commands('docker')).toHaveLength(2), 5000);
      lost = true;
      await running;

      expect(relay.to(complete)).toEqual([]);
      await vi.waitFor(async () =>
        expect(await sandbox.shims.signals()).toEqual([{ program: 'docker', signal: 'SIGTERM' }]),
      );
      const docker = await sandbox.shims.commands('docker');
      expect(docker.at(-1)).toEqual(['rm', '-f', docker[1][3]]);
      expect(await readdir(sandbox.tmp)).toEqual([]);
      const settled = relay.requests.length;
      await sleep(150);
      expect(relay.requests).toHaveLength(settled);
    });

    it('ends the job as failed shortly after the container exits without a result', async () => {
      relay.script('/claim', { status: 200, body: RunnerJob.claim(40) });
      await sandbox.shims.rule({ program: 'docker', args: ['run'], exit: 0 });
      const started = Date.now();
      await sandbox.runner('run', '--once');
      expect(Date.now() - started).toBeLessThan(4000);
      expect(relay.to(complete).map((request) => request.body)).toEqual([
        {
          attempt: 3,
          result: {
            status: 'failed',
            report: 'The executor container exited without writing a result.',
            diff: '',
            check: 'skipped',
            logs: ['Executing the agent in an isolated container.'],
          },
        },
      ]);
      expect((await sandbox.shims.commands('docker')).map(([command]) => command)).toEqual(['image', 'run', 'rm']);
      expect(await readdir(sandbox.tmp)).toEqual([]);
      const settled = relay.requests.length;
      await sleep(150);
      expect(relay.requests).toHaveLength(settled);
    });

    it('abandons the job when no heartbeat is confirmed for three intervals', async () => {
      relay.script('/claim', { status: 200, body: RunnerJob.claim(100) });
      relay.script(heartbeat, { status: 500 });
      await sandbox.shims.rule({ program: 'docker', args: ['run'], hang: true });
      const started = Date.now();
      await sandbox.runner('run', '--once');
      expect(Date.now() - started).toBeGreaterThanOrEqual(290);
      expect(relay.to(heartbeat).length).toBeGreaterThanOrEqual(1);
      expect(relay.to(heartbeat).length).toBeLessThanOrEqual(2);
      expect(relay.to(complete)).toEqual([]);
    });

    it('repeats the upload after half a second when the relay fails once', async () => {
      relay.script('/claim', { status: 200, body: RunnerJob.claim() });
      relay.script(complete, { status: 500 }, { status: 204 });
      await sandbox.shims.container(RunnerJob.result);
      await sandbox.runner('run', '--once');
      const [first, second, ...more] = relay.to(complete);
      expect(more).toEqual([]);
      expect(second.body).toEqual(first.body);
      expect(second.at - first.at).toBeGreaterThanOrEqual(450);
    });

    it('fails with the relay status after three refused uploads', async () => {
      relay.script('/claim', { status: 200, body: RunnerJob.claim() });
      relay.script(complete, { status: 500 });
      await sandbox.shims.container(RunnerJob.result);
      await expect(sandbox.runner('run', '--once')).rejects.toThrow('Cloud returned HTTP 500.');
      expect(relay.to(complete)).toHaveLength(3);
      expect(await readdir(sandbox.tmp)).toEqual([]);
    });

    it.each([401, 403, 404, 409])('drops the result silently when the upload answers %i', async (status) => {
      relay.script('/claim', { status: 200, body: RunnerJob.claim() });
      relay.script(complete, { status });
      await sandbox.shims.container(RunnerJob.result);
      await sandbox.runner('run', '--once');
      expect(relay.to(complete)).toHaveLength(1);
    });

    it('stops the container and uploads nothing on SIGTERM', async () => {
      relay.script('/claim', { status: 200, body: RunnerJob.claim() });
      await sandbox.shims.rule({ program: 'docker', args: ['run'], hang: true });
      const running = sandbox.runner('run');
      await vi.waitFor(async () => expect(await sandbox.shims.commands('docker')).toHaveLength(2), 5000);
      host.deliver('SIGTERM');
      await running;

      expect(relay.requests.map((request) => request.path)).toEqual(['/api/remote/runners/claim']);
      await vi.waitFor(async () =>
        expect(await sandbox.shims.signals()).toEqual([{ program: 'docker', signal: 'SIGTERM' }]),
      );
      const docker = await sandbox.shims.commands('docker');
      expect(docker.at(-1)).toEqual(['rm', '-f', docker[1][3]]);
      expect(await readdir(sandbox.tmp)).toEqual([]);
      expect(host.handlers('SIGTERM')).toEqual([]);
    });
  });

  describe('a job on an executor volume', () => {
    let volume: string;

    beforeEach(async () => {
      volume = sandbox.path('volume');
      await mkdir(volume);
      vi.stubEnv('PI_KIT_RUNNER_EXECUTOR_VOLUME', volume);
      vi.stubEnv('PI_KIT_RUNNER_EXECUTOR_IMAGE', undefined);
    });

    it.each([[['--once']], [['--ephemeral']], [[]]])(
      'requires a one-job ephemeral runner and refuses %j',
      async (flags) => {
        await expect(sandbox.runner('run', ...flags)).rejects.toThrow(
          'An executor volume requires a one-job, ephemeral runner.',
        );
        expect(await readdir(volume)).toEqual(['closed']);
        expect(relay.requests).toEqual([]);
        expect(existsSync(sandbox.config)).toBe(true);
      },
    );

    it('fails with the unavailable volume and only logs the closing marker when the volume is not a directory', async () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await rm(volume, { recursive: true });
      await writeFile(volume, '');
      await expect(sandbox.runner('run', '--once', '--ephemeral')).rejects.toThrow(
        'The runner executor volume is unavailable.',
      );
      expect(logged.mock.calls).toEqual([['The executor volume could not be marked as closed (ENOTDIR).']]);
    });

    it('fails with the error of the closing marker when nothing else went wrong', async () => {
      await chmod(volume, 0o555);
      await expect(sandbox.runner('run', '--once', '--ephemeral')).rejects.toMatchObject({
        code: 'EACCES',
        path: join(volume, 'closed'),
      });
      expect(relay.to('/claim')).toHaveLength(1);
    });

    it('leaves an existing closing marker in place', async () => {
      await writeFile(join(volume, 'closed'), 'earlier');
      await sandbox.runner('run', '--once', '--ephemeral');
      expect(await readFile(join(volume, 'closed'), 'utf8')).toBe('earlier');
      expect(relay.to('/claim')).toHaveLength(1);
    });

    it('prepares the checkout in the volume, waits for the result and closes the volume', async () => {
      relay.script('/claim', { status: 200, body: RunnerJob.claim() });
      const running = sandbox.runner('run', '--once', '--ephemeral');
      const work = await vi.waitFor(async () => JSON.parse(await readFile(join(volume, 'work.json'), 'utf8')), 5000);
      expect(work).toEqual(RunnerJob.work);
      expect((await stat(join(volume, 'work.json'))).mode & 0o777).toBe(0o600);
      expect(await readdir(volume)).toEqual(['agent', 'checkout', 'work.json']);
      await sleep(300);
      expect(relay.to(complete)).toEqual([]);
      await writeFile(sandbox.path('result.json'), JSON.stringify(RunnerJob.result));
      await rename(sandbox.path('result.json'), join(volume, 'result.json'));
      await running;

      const git = await sandbox.shims.calls('git');
      expect(git.map((call) => call.cwd)).toEqual(Array(3).fill(join(volume, 'checkout')));
      expect(git.map((call) => call.argv.slice(hardened.length)[0])).toEqual(['init', 'fetch', 'checkout']);
      expect(await sandbox.shims.commands('docker')).toEqual([]);
      expect(relay.to(complete)[0].body).toEqual({ attempt: 3, result: RunnerJob.result });
      expect(await readdir(volume)).toEqual(['agent', 'checkout', 'closed', 'result.json', 'work.json']);
      expect(await readFile(join(volume, 'closed'), 'utf8')).toBe('');
      expect(existsSync(sandbox.config)).toBe(false);
    });
  });
});
