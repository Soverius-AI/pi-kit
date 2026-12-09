import type { RemoteTeamPolicy, RunnerJob, RunnerJobInput } from '@pi-kit/remote-protocol';

type GroupScope = { mode: 'machine' | 'kubernetes'; repositories: string[] };
type StoredJob = {
  id: string;
  spec: RunnerJobInput;
  state: RunnerJob['state'];
  attempt: number;
  createdAt: Date;
  pullRequest: string | null;
};
export type WorkPolicy = Pick<RemoteTeamPolicy, 'requiredSkills' | 'skillInstalls' | 'keys'>;

export type ReleaseOutlook = { released: number; readers: number };

export class RunnerJobRules {
  static readonly MAX_ATTEMPTS = 3;
  static readonly MAX_RELEASES = 3;
  static readonly ENROLLMENT_MINUTES = 15;
  static readonly POOL_RUNNER_MINUTES = 40;
  static readonly PUBLISH_CLAIM_MINUTES = 5;
  static readonly OFFLINE_AFTER_SECONDS = 65;
  static readonly POOL_RUNNER_LISTED_DAYS = 1;
  static readonly RUNNER_LIST_LIMIT = 200;
  static readonly JOB_LIST_LIMIT = 100;

  static admission(group: GroupScope, spec: RunnerJobInput): 'accepted' | 'outside-group' | 'labels-unsupported' {
    if (!group.repositories.includes(spec.repository)) return 'outside-group';
    return group.mode === 'kubernetes' && spec.labels.length ? 'labels-unsupported' : 'accepted';
  }

  static afterRelease({ released, readers }: ReleaseOutlook): 'queued' | 'unreadable' {
    return released >= RunnerJobRules.MAX_RELEASES || readers === 0 ? 'unreadable' : 'queued';
  }

  static runnerLabels(enrolled: readonly string[], platform: string, arch: string): string[] {
    return [...new Set([...enrolled, platform, arch])];
  }

  static publication(job: {
    state: RunnerJob['state'];
    pullRequest: string | null;
    diff: string | undefined;
  }): { existing: string } | { diff: string } | 'not-publishable' {
    if (job.pullRequest) return { existing: job.pullRequest };
    return job.state === 'succeeded' && job.diff ? { diff: job.diff } : 'not-publishable';
  }

  static workPolicy(
    policy: WorkPolicy,
    runner: { skillInstalls: boolean; provider?: string },
  ): WorkPolicy | 'skills-unsupported' | 'provider-not-approved' {
    const { requiredSkills, skillInstalls, keys } = policy;
    if (skillInstalls?.length && !runner.skillInstalls) return 'skills-unsupported';
    const providers = Object.keys(keys);
    const selected = runner.provider ?? (providers.length === 1 ? providers[0] : undefined);
    if (providers.length && (!selected || !Object.hasOwn(keys, selected))) return 'provider-not-approved';
    return {
      requiredSkills,
      ...(skillInstalls?.length ? { skillInstalls } : {}),
      keys: selected && keys[selected] ? { [selected]: keys[selected] } : {},
    };
  }

  static view(job: StoredJob): RunnerJob {
    const { groupId, repository, commit, branch, title, labels } = job.spec;
    return {
      id: job.id,
      groupId,
      repository,
      commit,
      branch,
      title,
      labels,
      state: job.state,
      attempt: job.attempt,
      createdAt: job.createdAt.toISOString(),
      pullRequest: job.pullRequest,
    };
  }
}
