import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { HardenedGit } from '@pi-kit/hardened-git';
import type { WorkspaceCloneId, WorkspaceCloneInput, WorkspaceCloneState } from '@pi-kit/remote-protocol';
import { lstat, mkdtemp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { BackendConfig } from '../app/config';
import { CONFIG } from '../app/config.token';
import { CloudLink } from '../cloud-host/cloud-link';
import { WorkspaceGitTransport } from './workspace-git-transport';

type Checkout = { project: string; repository: string; progress: WorkspaceCloneState };
const RECENT_CHECKOUTS = 64;

@Injectable()
export class WorkspaceCheckoutService {
  static readonly cloneTimeoutMs = 120_000;
  private readonly logger = new Logger(WorkspaceCheckoutService.name);
  private readonly jobs = new Map<string, Checkout>();

  constructor(
    @Inject(CloudLink) private readonly link: Pick<CloudLink, 'current'>,
    @Inject(CONFIG) private readonly config: Pick<BackendConfig, 'searchPath'>,
  ) {}

  pendingProject(): string | undefined {
    return [...this.jobs.values()].find(({ progress }) => progress.state === 'cloning')?.project;
  }

  gitOrigin(): string | undefined {
    return this.link.current.workspace?.gitOrigin;
  }

  async available(path: string): Promise<boolean> {
    try {
      await lstat(path);
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      throw error;
    }
  }

  start(root: string, input: WorkspaceCloneInput, expectedOrigin?: string): WorkspaceCloneState {
    const { project, operationId, repository, token } = input;
    const origin = this.gitOrigin();
    if (!origin || ((token || expectedOrigin) && origin !== expectedOrigin))
      throw new ConflictException('The checkout credential is scoped to a different GitHub origin.');
    const previous = this.jobs.get(operationId);
    if (previous) {
      if (previous.project !== project || previous.repository !== repository)
        throw new ConflictException('Start a new checkout to change the repository.');
      return previous.progress;
    }
    if (this.pendingProject()) throw new ConflictException('Wait for the current workspace checkout to finish.');
    const oldest = this.jobs.keys().next().value;
    if (this.jobs.size >= RECENT_CHECKOUTS && oldest) this.jobs.delete(oldest);
    const job: Checkout = { project, repository, progress: { state: 'cloning' } };
    this.jobs.set(operationId, job);
    void this.clone(root, project, new URL(`/${repository}.git`, origin), token).then(
      () => (job.progress = { state: 'ready' }),
      (error: unknown) => {
        const message =
          error instanceof ConflictException
            ? error.message
            : 'Checkout failed. Check the repository URL, token access, and workspace connectivity, then try again.';
        job.progress = { state: 'failed', message };
      },
    );
    return job.progress;
  }

  progress(input: WorkspaceCloneId): WorkspaceCloneState {
    const job = this.jobs.get(input.operationId);
    return job?.project === input.project ? job.progress : { state: 'unknown' };
  }

  private async clone(root: string, project: string, remote: URL, token: string | undefined): Promise<void> {
    const destination = join(root, project);
    if (!(await this.available(destination))) throw new ConflictException('This project already has a checkout.');
    const staging = await mkdtemp(join(root, '.pikit-checkout-'));
    const signal = AbortSignal.timeout(WorkspaceCheckoutService.cloneTimeoutMs);
    const transport = new WorkspaceGitTransport(remote, token, signal);
    const git = new HardenedGit({
      protocol: 'http',
      signal,
      env: { PATH: this.config.searchPath, GIT_LFS_SKIP_SMUDGE: '1' },
    });
    try {
      const local = await transport.listen();
      await git.run('clone', '--no-recurse-submodules', '--template=', '--', local, staging);
      await git.run('-C', staging, 'remote', 'set-url', 'origin', remote.href);
      if (!(await this.available(destination))) throw new ConflictException('This project already has a checkout.');
      await rename(staging, destination);
    } finally {
      transport.close();
      await rm(staging, { recursive: true, force: true }).catch(() =>
        this.logger.warn('Checkout staging cleanup failed.'),
      );
    }
  }
}
