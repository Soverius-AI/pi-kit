import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, cp, mkdir, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { HardenedGit } from '@pi-kit/hardened-git';
import { RunnerJobInput, type RunnerResult, type RunnerWorkInput } from '@pi-kit/remote-protocol';
import { FailedRunnerResult } from './failed-runner-result';
import { JobExchange } from './job-exchange';
import { RunnerEnvironment } from './runner-environment';

type GitToken = { file: string; repository: string };
type JobContainer = { image: string; network?: string; scratchVolume?: string } | { volume: string };

export class HostJobExecution {
  static readonly scratchDirectory = '/var/lib/pi-kit-runner-jobs';
  static readonly dockerTimeoutMs = 15000;
  static readonly containerRemovalTimeoutMs = 10000;
  static readonly gitTimeoutMs = 60000;
  static readonly resultGraceMs = 2000;
  static readonly missingResult = 'The executor container exited without writing a result.';
  static readonly containerPidsLimit = '512';
  static readonly containerTmpfs = '/tmp:rw,nosuid,nodev,size=1g';
  private static readonly exec = promisify(execFile);

  private constructor(
    private readonly container: JobContainer,
    private readonly gitToken: GitToken | undefined,
  ) {}

  static async fromEnvironment(): Promise<HostJobExecution> {
    const file = RunnerEnvironment.read('PI_KIT_RUNNER_GIT_TOKEN_FILE');
    let gitToken: GitToken | undefined;
    if (file) {
      const scope = RunnerJobInput.shape.repository.safeParse(
        RunnerEnvironment.read('PI_KIT_RUNNER_GIT_TOKEN_REPOSITORY'),
      );
      if (!scope.success)
        throw new Error('Set PI_KIT_RUNNER_GIT_TOKEN_REPOSITORY to the exact HTTPS repository for the Git token.');
      await access(file);
      gitToken = { file, repository: scope.data };
    }
    const volume = RunnerEnvironment.read('PI_KIT_RUNNER_EXECUTOR_VOLUME');
    if (volume) {
      if (!(await stat(volume)).isDirectory()) throw new Error('The runner executor volume is unavailable.');
      return new HostJobExecution({ volume }, gitToken);
    }
    const image = RunnerEnvironment.read('PI_KIT_RUNNER_EXECUTOR_IMAGE');
    if (!image || !/^[a-z0-9][a-z0-9._:/@-]+$/i.test(image))
      throw new Error('Set PI_KIT_RUNNER_EXECUTOR_IMAGE to an installed pi-kit runner image.');
    const network = RunnerEnvironment.read('PI_KIT_RUNNER_EXECUTOR_NETWORK');
    if (network && (!/^[\w.-]+$/.test(network) || network === 'host'))
      throw new Error('Use an isolated Docker network for runner jobs.');
    if (process.getuid?.() === 0) throw new Error('Start the runner as a non-root account.');
    const scratchVolume = RunnerEnvironment.read('PI_KIT_RUNNER_EXECUTOR_SCRATCH_VOLUME');
    if (scratchVolume) await HostJobExecution.validateScratchVolume(scratchVolume);
    try {
      await HostJobExecution.exec('docker', ['image', 'inspect', image], {
        timeout: HostJobExecution.dockerTimeoutMs,
      });
    } catch {
      throw new Error('The local Docker engine cannot find the configured runner image.');
    }
    return new HostJobExecution({ image, network, scratchVolume }, gitToken);
  }

  async run(work: RunnerWorkInput, signal: AbortSignal): Promise<RunnerResult> {
    let root: string | undefined;
    let name: string | undefined;
    let stage = 'Preparing the job workspace.';
    try {
      if ('volume' in this.container) {
        root = this.container.volume;
      } else {
        const directory = this.container.scratchVolume ? HostJobExecution.scratchDirectory : tmpdir();
        root = await mkdtemp(join(directory, 'pikit-runner-job-'));
        root = await realpath(root);
      }
      const checkout = join(root, 'checkout');
      const agent = join(root, 'agent');
      await Promise.all([mkdir(checkout), mkdir(agent)]);
      await HostJobExecution.copyModelConfig(agent);
      const ca = RunnerEnvironment.read('NODE_EXTRA_CA_CERTS') ?? RunnerEnvironment.read('GIT_SSL_CAINFO');
      if (ca) await cp(ca, join(root, 'ca.pem'), { dereference: true });
      const git = new HardenedGit({
        protocol: 'https',
        cwd: checkout,
        timeout: HostJobExecution.gitTimeoutMs,
        signal,
        env: {
          PATH: RunnerEnvironment.read('PATH'),
          SystemRoot: RunnerEnvironment.read('SystemRoot'),
          GIT_SSL_CAINFO: RunnerEnvironment.read('GIT_SSL_CAINFO'),
          SSL_CERT_FILE: RunnerEnvironment.read('SSL_CERT_FILE'),
          ...(await this.gitCredential(work.repository)),
        },
      });
      stage = 'Fetching the pinned Git commit.';
      await git.checkoutCommit(work.repository, work.commit);
      stage = 'Executing the agent in an isolated container.';
      const exchange = new JobExchange(root);
      await exchange.offerWork(work);
      if ('image' in this.container) {
        name = 'pikit-job-' + randomUUID();
        const uid = process.getuid?.() ?? 1000;
        const gid = process.getgid?.() ?? 1000;
        const scratchMount = this.container.scratchVolume
          ? `type=volume,source=${this.container.scratchVolume},target=/scratch,volume-subpath=${basename(root)},volume-nocopy`
          : `type=bind,source=${root},target=/scratch`;
        await HostJobExecution.exec(
          'docker',
          [
            'run',
            '--rm',
            '--name',
            name,
            '--user',
            `${uid}:${gid}`,
            '--cap-drop',
            'ALL',
            '--security-opt',
            'no-new-privileges',
            '--read-only',
            '--pids-limit',
            HostJobExecution.containerPidsLimit,
            '--tmpfs',
            HostJobExecution.containerTmpfs,
            '--mount',
            scratchMount,
            ...(RunnerEnvironment.debug ? ['--env', 'PI_KIT_RUNNER_DEBUG=1'] : []),
            ...(this.container.network ? ['--network', this.container.network] : []),
            this.container.image,
            'execute',
            '--workspace',
            '/scratch',
          ],
          { signal },
        );
      }
      return (
        (await exchange.takeResult(signal, 'image' in this.container ? HostJobExecution.resultGraceMs : undefined)) ??
        FailedRunnerResult.of(HostJobExecution.missingResult, [stage])
      );
    } catch (error) {
      signal.throwIfAborted();
      if (RunnerEnvironment.debug) console.error(stage, (error as NodeJS.ErrnoException).code ?? 'Executor error');
      return FailedRunnerResult.of(`Runner stopped while ${stage.charAt(0).toLowerCase() + stage.slice(1)}`, [stage]);
    } finally {
      if (name)
        await HostJobExecution.exec('docker', ['rm', '-f', name], {
          timeout: HostJobExecution.containerRemovalTimeoutMs,
        }).catch(() => undefined);
      if (root && 'image' in this.container) await rm(root, { force: true, recursive: true });
    }
  }

  private static async validateScratchVolume(volume: string): Promise<void> {
    if (!/^[a-z0-9][a-z0-9_.-]+$/i.test(volume)) throw new Error('Provide a valid Docker scratch volume name.');

    let version: string;
    try {
      ({ stdout: version } = await HostJobExecution.exec(
        'docker',
        ['version', '--format', '{{.Client.APIVersion}} {{.Server.APIVersion}}'],
        { timeout: HostJobExecution.dockerTimeoutMs },
      ));
    } catch {
      throw new Error('Cannot reach the Docker engine. Check that the runner can access the Docker socket.');
    }
    const versions = version
      .trim()
      .match(/^(\d+)\.(\d+)\s+(\d+)\.(\d+)$/)
      ?.slice(1)
      .map(Number);
    const supportsSubpath = (major: number, minor: number) => major > 1 || (major === 1 && minor >= 45);
    if (!versions || !supportsSubpath(versions[0], versions[1]) || !supportsSubpath(versions[2], versions[3]))
      throw new Error('Docker volume subpaths require Docker Engine and CLI API version 1.45 or later.');

    try {
      await access(HostJobExecution.scratchDirectory, constants.W_OK | constants.X_OK);
      await HostJobExecution.exec('docker', ['volume', 'inspect', volume], {
        timeout: HostJobExecution.dockerTimeoutMs,
      });
    } catch {
      throw new Error(`Mount the writable Docker scratch volume ${volume} at ${HostJobExecution.scratchDirectory}.`);
    }
  }

  private static async copyModelConfig(destination: string): Promise<void> {
    const source = RunnerEnvironment.read('PI_KIT_RUNNER_AGENT_CONFIG');
    if (!source) return;
    for (const entry of ['models.json', 'settings.json', 'skills']) {
      await cp(join(source, entry), join(destination, entry), { recursive: true, dereference: true }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
        },
      );
    }
  }

  private async gitCredential(repository: string): Promise<NodeJS.ProcessEnv> {
    if (!this.gitToken || this.gitToken.repository !== repository) return {};
    const token = (await readFile(this.gitToken.file, 'utf8')).trim();
    if (!token) throw new Error('The scoped Git token is empty.');
    return {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `http.${this.gitToken.repository}.extraheader`,
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from('x-access-token:' + token).toString('base64')}`,
    };
  }
}
