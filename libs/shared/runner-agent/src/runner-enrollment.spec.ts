import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runRunner } from './index';
import { RunnerServiceInstall } from './lib/runner-service-install';
import { FakeRelay, HostProcess, RelayCertificate, RunnerJob, RunnerSandbox } from './runner-fixture.testing';

type Registration = { name: string; installation: string; credential: string };

describe('runRunner', () => {
  const usage = 'Usage: pi-kit runner enroll --url <origin> | run | service install';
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
  });

  afterEach(async () => {
    host.restore();
    vi.restoreAllMocks();
    await relay.close();
    await sandbox.remove();
  });

  describe('arguments', () => {
    it.each([[[]], [['status']], [['execute']], [['service']], [['service', 'start']]])(
      'answers %j with the usage text',
      async (args) => {
        await expect(sandbox.runner(...args)).rejects.toThrow(usage);
      },
    );

    it('rejects an option it does not know', async () => {
      await expect(sandbox.runner('run', '--detach')).rejects.toMatchObject({
        code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION',
        message: expect.stringContaining("Unknown option '--detach'"),
      });
      expect(relay.requests).toEqual([]);
    });

    it('rejects an option that is missing its value', async () => {
      await expect(runRunner(['enroll', '--url'], RunnerSandbox.defaults)).rejects.toMatchObject({
        code: 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE',
      });
    });
  });

  describe('enroll', () => {
    it.each([
      [[]],
      [['--url', 'http://127.0.0.1:8443']],
      [['--url', 'https://cloud.example.test/team']],
      [['--url', 'cloud.example.test']],
    ])('requires an HTTPS origin and refuses %j', async (url) => {
      await expect(sandbox.runner('enroll', ...url, '--token-file', await sandbox.grant())).rejects.toThrow(
        'Provide the Cloud HTTPS origin with --url.',
      );
      expect(relay.requests).toEqual([]);
    });

    it('refuses a runner group that is not a UUID', async () => {
      await expect(
        sandbox.runner('enroll', '--url', relay.origin, '--pool', 'builders', '--token-file', await sandbox.grant()),
      ).rejects.toThrow('The runner group ID is invalid.');
      expect(relay.requests).toEqual([]);
    });

    it('refuses a profile that is already enrolled before it reads the token', async () => {
      await sandbox.enrolled(relay.origin);
      await expect(sandbox.runner('enroll', '--url', relay.origin)).rejects.toThrow(
        'This runner profile is already enrolled.',
      );
      expect(relay.requests).toEqual([]);
    });

    it('refuses a malformed token before it creates the profile directory', async () => {
      await expect(
        sandbox.runner('enroll', '--url', relay.origin, '--token-file', await sandbox.grant('too-short')),
      ).rejects.toThrow('The enrollment token has an invalid format.');
      expect(relay.requests).toEqual([]);
      await expect(stat(dirname(sandbox.config))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('fails with the file error when the token file is missing', async () => {
      await expect(
        sandbox.runner('enroll', '--url', relay.origin, '--token-file', sandbox.path('missing.txt')),
      ).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('registers the machine with the one-time grant and stores the profile', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      relay.script('/enroll', FakeRelay.identity);
      await sandbox.runner(
        'enroll',
        '--url',
        relay.origin + '/',
        '--token-file',
        await sandbox.grant(),
        '--name',
        'build-01',
      );

      expect(relay.requests).toHaveLength(1);
      const [request] = relay.requests;
      const registration = request.body as Registration;
      expect(request.method).toBe('POST');
      expect(request.path).toBe('/api/remote/runners/enroll');
      expect(request.headers.authorization).toBe(`Bearer ${RunnerJob.grant}`);
      expect(request.headers['content-type']).toBe('application/json');
      expect(request.headers['x-pi-kit-team-skills']).toBeUndefined();
      expect(request.body).toEqual({
        name: 'build-01',
        platform: process.platform,
        arch: process.arch,
        installation: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
        credential: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        version: '1',
      });

      const profile = await readFile(sandbox.config, 'utf8');
      expect(JSON.parse(profile)).toEqual({
        origin: relay.origin,
        id: RunnerJob.runner,
        credential: registration.credential,
      });
      expect(profile).not.toContain(RunnerJob.grant);
      expect((await stat(sandbox.config)).mode & 0o777).toBe(0o600);
      expect((await stat(dirname(sandbox.config))).mode & 0o777).toBe(0o700);
      expect(await readdir(dirname(sandbox.config))).toEqual(['runner.json']);
      expect(log.mock.calls).toEqual([[`Enrolled runner ${RunnerJob.runner}.`]]);
    });

    it('stores only the identity fields of the relay answer', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      relay.script('/enroll', (request) => {
        const reply = FakeRelay.identity(request);
        return { ...reply, body: { ...(reply.body as object), teamId: RunnerJob.pool, labels: ['linux'] } };
      });
      await sandbox.runner('enroll', '--url', relay.origin, '--token-file', await sandbox.grant());
      expect(Object.keys(JSON.parse(await readFile(sandbox.config, 'utf8')))).toEqual(['origin', 'id', 'credential']);
    });

    it('enrolls into a runner group through the pool route', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      relay.script(`/pools/${RunnerJob.pool}/enroll`, FakeRelay.identity);
      await sandbox.runner(
        'enroll',
        '--url',
        relay.origin,
        '--pool',
        RunnerJob.pool,
        '--token-file',
        await sandbox.grant(),
      );
      expect(relay.requests.map((request) => request.path)).toEqual([
        `/api/remote/runners/pools/${RunnerJob.pool}/enroll`,
      ]);
      expect(JSON.parse(await readFile(sandbox.config, 'utf8'))).toMatchObject({ id: RunnerJob.runner });
    });

    it('names the machine after the host and cuts a given name to 80 characters', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      relay.script('/enroll', { status: 500 });
      await expect(
        sandbox.runner('enroll', '--url', relay.origin, '--token-file', await sandbox.grant()),
      ).rejects.toThrow('Cloud returned HTTP 500.');
      await expect(
        sandbox.runner(
          'enroll',
          '--url',
          relay.origin,
          '--token-file',
          await sandbox.grant(),
          '--name',
          'n'.repeat(90),
        ),
      ).rejects.toThrow('Cloud returned HTTP 500.');
      expect(relay.requests.map((request) => (request.body as Registration).name)).toEqual([
        hostname().slice(0, 80),
        'n'.repeat(80),
      ]);
    });

    it('writes the profile under the home directory when no --config is given', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      vi.stubEnv('HOME', sandbox.path('home'));
      relay.script('/enroll', FakeRelay.identity);
      await runRunner(['enroll', '--url', relay.origin, '--token-file', await sandbox.grant()], RunnerSandbox.defaults);
      expect(
        JSON.parse(await readFile(sandbox.path('home', '.config', 'pi-kit', 'runner.json'), 'utf8')),
      ).toMatchObject({ origin: relay.origin, id: RunnerJob.runner });
    });

    it('reports the relay status and keeps the pending identity without the grant', async () => {
      relay.script('/enroll', { status: 401, body: { message: 'Enrollment credential is invalid or expired.' } });
      await expect(
        sandbox.runner('enroll', '--url', relay.origin, '--token-file', await sandbox.grant()),
      ).rejects.toThrow('Cloud returned HTTP 401.');

      const pendingFile = sandbox.config + '.enrolling';
      const pending = await readFile(pendingFile, 'utf8');
      const registration = relay.requests[0].body as Registration;
      expect(await readdir(dirname(sandbox.config))).toEqual(['runner.json.enrolling']);
      expect(JSON.parse(pending)).toEqual({
        origin: relay.origin,
        installation: registration.installation,
        credential: registration.credential,
      });
      expect(pending).not.toContain(RunnerJob.grant);
      expect((await stat(pendingFile)).mode & 0o777).toBe(0o600);
    });

    it('repeats a lost enrollment with the same installation and credential', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      relay.script(
        '/enroll',
        { status: 201, body: { id: RunnerJob.runner, credential: RunnerJob.credential } },
        FakeRelay.identity,
      );
      const enroll = async () => sandbox.runner('enroll', '--url', relay.origin, '--token-file', await sandbox.grant());

      await expect(enroll()).rejects.toThrow('Cloud returned a mismatched runner identity.');
      expect(await readdir(dirname(sandbox.config))).toEqual(['runner.json.enrolling']);
      await enroll();

      const [first, second] = relay.requests.map((request) => request.body as Registration);
      expect(second.installation).toBe(first.installation);
      expect(second.credential).toBe(first.credential);
      expect(await readdir(dirname(sandbox.config))).toEqual(['runner.json']);
      expect(JSON.parse(await readFile(sandbox.config, 'utf8'))).toMatchObject({ credential: first.credential });
    });

    it('refuses to continue a pending enrollment for another origin or group', async () => {
      relay.script('/enroll', { status: 503 });
      await expect(
        sandbox.runner('enroll', '--url', relay.origin, '--token-file', await sandbox.grant()),
      ).rejects.toThrow('Cloud returned HTTP 503.');

      const message = 'A different Cloud enrollment is pending for this runner profile.';
      await expect(
        sandbox.runner('enroll', '--url', 'https://other.example.test', '--token-file', await sandbox.grant()),
      ).rejects.toThrow(message);
      await expect(
        sandbox.runner(
          'enroll',
          '--url',
          relay.origin,
          '--pool',
          RunnerJob.pool,
          '--token-file',
          await sandbox.grant(),
        ),
      ).rejects.toThrow(message);
      expect(relay.requests).toHaveLength(1);
    });

    it('asks for a token source when standard input is not a terminal', async () => {
      host.stdin(Readable.from([`${RunnerJob.grant}\n`]), false);
      await expect(sandbox.runner('enroll', '--url', relay.origin)).rejects.toThrow(
        'Provide --token-file or --token-stdin.',
      );
      expect(relay.requests).toEqual([]);
    });

    it('reads the first line of piped standard input with --token-stdin', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      host.stdin(Readable.from([`  ${RunnerJob.grant}  \n${'x'.repeat(43)}\n`]), false);
      relay.script('/enroll', FakeRelay.identity);
      await sandbox.runner('enroll', '--url', relay.origin, '--token-stdin');
      expect(relay.requests[0].headers.authorization).toBe(`Bearer ${RunnerJob.grant}`);
      expect(stderr).not.toHaveBeenCalled();
    });

    it('fails when piped standard input ends without a token', async () => {
      host.stdin(Readable.from([]), false);
      await expect(sandbox.runner('enroll', '--url', relay.origin, '--token-stdin')).rejects.toThrow(
        'No enrollment token was provided.',
      );
    });

    it('prompts on a terminal without echoing the token', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const terminal = new PassThrough();
      host.stdin(terminal, true);
      relay.script('/enroll', FakeRelay.identity);

      const enrolling = sandbox.runner('enroll', '--url', relay.origin);
      await vi.waitFor(() => expect(stderr).toHaveBeenCalledWith('Enrollment token: '));
      terminal.write(`${RunnerJob.grant}\n`);
      await enrolling;

      expect(relay.requests[0].headers.authorization).toBe(`Bearer ${RunnerJob.grant}`);
      expect(stderr.mock.calls.map(([chunk]) => chunk)).toEqual(['Enrollment token: ', '\n']);
      expect(stdout.mock.calls.flat().join('')).not.toContain(RunnerJob.grant);
    });
  });

  describe('service install', () => {
    const unit = () => sandbox.path('xdg', 'systemd', 'user', 'pi-kit-runner.service');

    beforeEach(async () => {
      vi.stubEnv('XDG_CONFIG_HOME', sandbox.path('xdg'));
      vi.stubEnv('PI_KIT_RUNNER_EXECUTOR_IMAGE', 'registry.example.test/pi-kit/runner:1.4');
      await sandbox.enrolled(relay.origin);
    });

    it('checks the executor before it looks at the platform', async () => {
      host.platform('darwin');
      vi.stubEnv('PI_KIT_RUNNER_EXECUTOR_IMAGE', undefined);
      await expect(sandbox.runner('service', 'install')).rejects.toThrow(
        'Set PI_KIT_RUNNER_EXECUTOR_IMAGE to an installed pi-kit runner image.',
      );
    });

    it.each(['darwin', 'win32'] as const)('refuses %s', async (platform) => {
      host.platform(platform);
      await expect(sandbox.runner('service', 'install')).rejects.toThrow(
        'Automatic runner service setup currently requires Linux systemd.',
      );
      expect(await sandbox.shims.commands('systemctl')).toEqual([]);
      await expect(stat(unit())).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('needs an enrolled profile', async () => {
      host.platform('linux');
      await writeFile(sandbox.config, JSON.stringify({ origin: 'http://127.0.0.1', id: RunnerJob.runner }));
      await expect(sandbox.runner('service', 'install')).rejects.toMatchObject({ name: 'ZodError' });
      expect(await sandbox.shims.commands('systemctl')).toEqual([]);
      await expect(stat(unit())).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('writes the systemd user unit and enables it', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      host.platform('linux');
      vi.stubEnv('PI_KIT_RUNNER_AGENT_CONFIG', '/srv/agent $cfg 100%');
      vi.stubEnv('PI_KIT_RUNNER_PROVIDER', 'anthropic');
      vi.stubEnv('PI_KIT_RUNNER_GIT_TOKEN_FILE', await sandbox.grant());
      vi.stubEnv('PI_KIT_RUNNER_GIT_TOKEN_REPOSITORY', 'https://github.com/acme/widgets');
      vi.stubEnv('PI_KIT_RUNNER_EXECUTOR_NETWORK', 'runner-jobs');
      vi.stubEnv('PI_KIT_RUNNER_BACKEND', '/opt/pi-kit/custom-backend.js');
      vi.stubEnv('PI_KIT_RUNNER_DEBUG', '1');
      vi.stubEnv('SSL_CERT_FILE', '/etc/ssl/team.pem');

      await runRunner(['service', 'install', '--config', sandbox.config], {
        backend: RunnerSandbox.defaults.backend,
        command: ['/opt/pi kit/100%/node', 'say "50%" $HOME \\ end\nline', 'runner'],
      });

      expect(await readFile(unit(), 'utf8')).toBe(
        [
          '[Unit]',
          'Description=pi-kit Cloud runner',
          'After=network-online.target',
          '',
          '[Service]',
          `ExecStart="/opt/pi kit/100%%/node" "say \\"50%%\\" $$HOME \\\\ end\\nline" "runner" "run" "--config" "${sandbox.config}"`,
          'Restart=on-failure',
          'RestartSec=5',
          `Environment="PATH=${sandbox.shims.directory}"`,
          'Environment="SSL_CERT_FILE=/etc/ssl/team.pem"',
          'Environment="PI_KIT_RUNNER_AGENT_CONFIG=/srv/agent $cfg 100%%"',
          'Environment="PI_KIT_RUNNER_PROVIDER=anthropic"',
          `Environment="PI_KIT_RUNNER_GIT_TOKEN_FILE=${sandbox.path('grant.txt')}"`,
          'Environment="PI_KIT_RUNNER_GIT_TOKEN_REPOSITORY=https://github.com/acme/widgets"',
          'Environment="PI_KIT_RUNNER_EXECUTOR_IMAGE=registry.example.test/pi-kit/runner:1.4"',
          'Environment="PI_KIT_RUNNER_EXECUTOR_NETWORK=runner-jobs"',
          'Environment="PI_KIT_RUNNER_BACKEND=/opt/pi-kit/custom-backend.js"',
          'Environment="PI_KIT_RUNNER_DEBUG=1"',
          '',
          '[Install]',
          'WantedBy=default.target',
          '',
        ].join('\n'),
      );
      expect(await readFile(unit(), 'utf8')).not.toContain(RunnerJob.grant);
      expect(await readFile(unit(), 'utf8')).not.toContain(RunnerJob.credential);
      expect((await stat(unit())).mode & 0o777).toBe(0o600);
      expect(await sandbox.shims.commands('docker')).toEqual([
        ['image', 'inspect', 'registry.example.test/pi-kit/runner:1.4'],
      ]);
      expect(await sandbox.shims.commands('systemctl')).toEqual([
        ['--user', 'daemon-reload'],
        ['--user', 'enable', '--now', 'pi-kit-runner.service'],
      ]);
      expect(log.mock.calls).toEqual([['The pi-kit runner service is enabled and started.']]);
    });

    it('refuses a program path with a dollar sign, which systemd would not start', async () => {
      host.platform('linux');
      await expect(
        runRunner(['service', 'install', '--config', sandbox.config], {
          backend: RunnerSandbox.defaults.backend,
          command: ['/opt/pi-kit/$node', '/opt/pi-kit/cli.js'],
        }),
      ).rejects.toThrow('systemd cannot start a program whose path contains "$": /opt/pi-kit/$node');
      expect(await sandbox.shims.commands('systemctl')).toEqual([]);
      await expect(stat(unit())).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('carries every variable the runner reads into the unit', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      host.platform('linux');
      const names = [
        'NODE_EXTRA_CA_CERTS',
        'GIT_SSL_CAINFO',
        'SSL_CERT_FILE',
        'SystemRoot',
        'PI_KIT_RUNNER_AGENT_CONFIG',
        'PI_KIT_RUNNER_PROVIDER',
        'PI_KIT_RUNNER_GIT_TOKEN_FILE',
        'PI_KIT_RUNNER_GIT_TOKEN_REPOSITORY',
        'PI_KIT_RUNNER_EXECUTOR_IMAGE',
        'PI_KIT_RUNNER_EXECUTOR_NETWORK',
        'PI_KIT_RUNNER_EXECUTOR_SCRATCH_VOLUME',
        'PI_KIT_RUNNER_EXECUTOR_VOLUME',
        'PI_KIT_RUNNER_BACKEND',
        'PI_KIT_RUNNER_DEBUG',
      ];
      for (const name of names) vi.stubEnv(name, `value of ${name}`);
      await new RunnerServiceInstall(RunnerSandbox.defaults.command, sandbox.config).install();
      const lines = (await readFile(unit(), 'utf8')).split('\n');
      expect(lines.filter((line) => line.startsWith('Environment='))).toEqual([
        `Environment="PATH=${sandbox.shims.directory}"`,
        ...names.map((name) => `Environment="${name}=value of ${name}"`),
      ]);
    });

    it('runs the unit as plain Node when the host is an Electron binary', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      host.platform('linux');
      host.electron('39.2.0');
      await sandbox.runner('service', 'install');
      expect((await readFile(unit(), 'utf8')).split('\n').slice(6, 10)).toEqual([
        'Restart=on-failure',
        'RestartSec=5',
        'Environment=ELECTRON_RUN_AS_NODE=1',
        `Environment="PATH=${sandbox.shims.directory}"`,
      ]);
    });

    it('leaves the written unit behind when systemd refuses it', async () => {
      host.platform('linux');
      await sandbox.shims.rule({ program: 'systemctl', args: ['daemon-reload'], exit: 1, stderr: 'Failed to connect' });
      await expect(sandbox.runner('service', 'install')).rejects.toMatchObject({ code: 1 });
      expect(await sandbox.shims.commands('systemctl')).toEqual([['--user', 'daemon-reload']]);
      expect(await readdir(dirname(unit()))).toEqual(['pi-kit-runner.service']);
    });

    it('creates the unit directory under ~/.config when XDG_CONFIG_HOME is unset', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      host.platform('linux');
      vi.stubEnv('XDG_CONFIG_HOME', undefined);
      vi.stubEnv('HOME', sandbox.path('home'));
      await mkdir(sandbox.path('home'));
      await sandbox.runner('service', 'install');
      expect(await readdir(sandbox.path('home', '.config', 'systemd', 'user'))).toEqual(['pi-kit-runner.service']);
    });
  });
});
