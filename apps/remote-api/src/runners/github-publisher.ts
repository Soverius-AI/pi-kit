import { CloudProblem } from '../app/cloud-problem';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { RunnerJobInput } from '@pi-kit/remote-protocol';
import { z } from 'zod';
import { CloudConfig } from '../app/cloud-config';

const exec = promisify(execFile);
const PublishingBindings = z
  .array(
    z.strictObject({
      teamId: z.uuid(),
      repositories: z.array(RunnerJobInput.shape.repository).min(1),
      token: z.string().regex(/^[!-~]+$/),
    }),
  )
  .refine((bindings) => {
    const repositories = bindings.flatMap((binding) =>
      binding.repositories.map((repo) => `${binding.teamId}:${repo.replace(/\.git$/i, '').toLowerCase()}`),
    );
    return new Set(repositories).size === repositories.length;
  });

@Injectable()
export class GitHubPublisher {
  private readonly logger = new Logger(GitHubPublisher.name);

  constructor(@Inject(CloudConfig) private readonly config: CloudConfig) {}

  private credentialFor(team: string, repository: string): string {
    const settings = this.config.runnerPublishingBindings();
    if (!settings)
      throw CloudProblem.unavailable(
        'runner.publish-bindings-missing',
        'Runner publishing bindings are not configured.',
      );
    const bindings = PublishingBindings.safeParse(JSON.parse(settings));
    if (!bindings.success)
      throw CloudProblem.unavailable('runner.publish-bindings-invalid', 'Runner publishing bindings are invalid.');
    const match = bindings.data.find((entry) => entry.teamId === team && entry.repositories.includes(repository));
    if (!match)
      throw CloudProblem.forbidden(
        'runner.publish-not-allowed',
        'This team cannot publish to the selected repository.',
      );
    return match.token;
  }

  async publish(team: string, id: string, job: RunnerJobInput, diff: string): Promise<string> {
    const gitOrigin = this.config.runnerGitOrigin;
    const apiOrigin = this.config.runnerGitApiOrigin;
    const url = new URL(job.repository);
    const slug = url.pathname.replace(/\.git$/, '').match(/^\/([\w.-]+)\/([\w.-]+)$/);
    if (!apiOrigin || !gitOrigin || url.origin !== gitOrigin || !slug) {
      throw CloudProblem.badRequest(
        'runner.publish-repository-unsupported',
        'Publication requires a repository on the configured GitHub service.',
      );
    }
    let credential: string;
    try {
      credential = this.credentialFor(team, job.repository);
    } catch (error) {
      if (error instanceof ForbiddenException || error instanceof ServiceUnavailableException) throw error;
      throw CloudProblem.unavailable(
        'runner.publish-bindings-unavailable',
        'Runner publishing bindings are invalid or unavailable.',
      );
    }

    const [, owner, repo] = slug;
    const branch = `pi-kit/job-${id}`;
    const pulls = new URL(`/repos/${owner}/${repo}/pulls`, apiOrigin);
    const headers = { Authorization: `Bearer ${credential}`, Accept: 'application/vnd.github+json' };
    const acceptedUrl = (response: unknown) => {
      if (
        !response ||
        typeof response !== 'object' ||
        !('html_url' in response) ||
        typeof response.html_url !== 'string'
      )
        return undefined;
      const link = new URL(response.html_url);
      return link.origin === gitOrigin && link.pathname.startsWith(`/${owner}/${repo}/pull/`) ? link.href : undefined;
    };
    const existing = async (): Promise<string | undefined> => {
      const match = new URL(pulls);
      match.search = new URLSearchParams({ state: 'all', head: `${owner}:${branch}`, base: job.branch }).toString();
      const response = await fetch(match, { headers, redirect: 'error', signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error('GitHub rejected the pull request lookup.');
      const rows: unknown = await response.json();
      return Array.isArray(rows) ? acceptedUrl(rows[0]) : undefined;
    };

    let directory: string | undefined;
    let stage = 'prepare';
    try {
      directory = await mkdtemp(join(tmpdir(), 'pikit-publish-'));
      const env = {
        ...this.config.gitEnvironment,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: `http.${url.origin}/.extraheader`,
        GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from('x-access-token:' + credential).toString('base64')}`,
      };
      const git = (...args: string[]) =>
        exec(
          'git',
          [
            '-c',
            'http.followRedirects=false',
            '-c',
            'protocol.allow=never',
            '-c',
            'protocol.https.allow=always',
            ...args,
          ],
          { cwd: directory, timeout: 25000, env },
        );
      await git('init', '--template=');
      stage = 'fetch';
      await git('fetch', '--depth=1', job.repository, job.commit);
      await git('fetch', '--no-tags', '--filter=blob:none', job.repository, `refs/heads/${job.branch}`);
      try {
        await git('merge-base', '--is-ancestor', job.commit, 'FETCH_HEAD');
      } catch (error) {
        if ((error as { code?: unknown }).code !== 1) throw error;
        throw CloudProblem.conflict(
          'runner.publish-commit-stale',
          'The pinned commit is outside the current base branch. Queue a new review.',
        );
      }
      stage = 'apply';
      await git('checkout', '--detach', job.commit);
      const patch = join(directory, '.git', 'runner.patch');
      await writeFile(patch, diff, { mode: 0o600 });
      await git('apply', '--index', '--binary', patch);
      await git(
        '-c',
        'user.name=pi-kit',
        '-c',
        'user.email=pi-kit@users.noreply.github.com',
        'commit',
        '-m',
        'pi-kit runner task',
      );

      stage = 'push';
      const ref = `refs/heads/${branch}`;
      const remote = (await git('ls-remote', '--refs', job.repository, ref)).stdout.trim().split(/\s/)[0];
      if (remote) {
        await git('fetch', '--depth=1', job.repository, ref);
        const remoteTree = (await git('rev-parse', 'FETCH_HEAD^{tree}')).stdout.trim();
        const localTree = (await git('rev-parse', 'HEAD^{tree}')).stdout.trim();
        const headers = (await git('cat-file', 'commit', 'FETCH_HEAD')).stdout.split('\n\n', 1)[0].split('\n');
        if (
          remoteTree !== localTree ||
          headers.filter((line) => line.startsWith('parent ')).join() !== 'parent ' + job.commit
        )
          throw new Error('The publication branch already has different changes.');
        const prior = await existing();
        if (prior) return prior;
      } else {
        await git('push', `--force-with-lease=${ref}:`, job.repository, `HEAD:${ref}`);
      }

      stage = 'pull request';
      const response = await fetch(pulls, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          head: branch,
          base: job.branch,
          title: job.title,
          body: `Reviewed pi-kit runner job ${id}.`,
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      const link = response.ok ? acceptedUrl(await response.json()) : await existing();
      if (!link) throw new Error('GitHub did not return a pull request.');
      return link;
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      this.logger.warn(`Publication of runner job ${id} failed during ${stage}.`);
      throw CloudProblem.unavailable(
        'runner.publish-failed',
        'GitHub publication did not complete. Check repository permissions and retry.',
      );
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  }
}
