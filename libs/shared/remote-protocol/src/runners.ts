import { RemoteSkillInstallsSchema } from './team-skill-policy';
import * as z from 'zod';
import { RemoteCapabilityTokenSchema } from './primitives';
import {
  RunnerAttemptFactsSchema,
  RunnerJobOutcomesSchema,
  RunnerJobStateSchema,
  UsageMeasurementSchema,
} from './usage';

const name = z.string().trim().min(1).max(80);
const runnerLabel = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/);
const labels = z.array(runnerLabel).max(12);
const identifier = z.uuid();
const platform = z.enum(['linux', 'darwin', 'win32']);
const arch = z.enum(['x64', 'arm64']);
const token = RemoteCapabilityTokenSchema;
const commit = z.string().regex(/^[0-9a-f]{40}$/);

const repository = z
  .string()
  .max(512)
  .transform((value, ctx) => {
    let url: URL | undefined;
    try {
      url = new URL(value);
    } catch {
      url = undefined;
    }
    if (
      url?.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      /^\/(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\/?$/.test(url.pathname)
    )
      return url.origin + url.pathname.replace(/\/$/, '');
    ctx.addIssue({ code: 'custom', message: 'Enter an HTTPS Git repository URL.' });
    return z.NEVER;
  });

export const RunnerGroupInput = z
  .object({
    name,
    mode: z.enum(['machine', 'kubernetes']),
    repositories: z.array(repository).min(1).max(20),
    concurrency: z.number().int().min(1).max(20),
  })
  .strict();

export const RunnerEnrollmentInput = z.object({ name, platform, arch, labels }).strict();
export const RunnerRegistrationInput = z
  .object({
    name,
    platform,
    arch,
    installation: identifier,
    credential: token,
    version: z.string().regex(/^[A-Za-z0-9._+-]{1,48}$/),
  })
  .strict();

export const RunnerJobInput = z
  .object({
    requestId: identifier,
    groupId: identifier,
    repository,
    commit,
    branch: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/)
      .refine(
        (branch) =>
          !branch.includes('..') &&
          !branch.includes('//') &&
          !branch.endsWith('/') &&
          branch.split('/').every((part) => !part.startsWith('.') && !part.endsWith('.') && !part.endsWith('.lock')),
      ),
    labels,
    title: name,
    instruction: z.string().trim().min(1).max(8000),
  })
  .strict();

export const RunnerWorkInput = RunnerJobInput.omit({ requestId: true, groupId: true, labels: true })
  .extend({
    requiredSkills: z.array(name).max(12).default([]),
    skillInstalls: RemoteSkillInstallsSchema.optional(),
    keys: z.record(z.string().regex(/^[\w.-]{1,128}$/), z.string().max(8192)).default({}),
  })
  .strict();

export const RUNNER_PATCH_MAX_BYTES = 192 * 1024;
export const RUNNER_JOB_TIMEOUT_MS = 30 * 60 * 1000;
export const RUNNER_RESULT_MAX_BYTES = 320 * 1024;
export const RunnerResult = z
  .object({
    status: z.enum(['succeeded', 'failed']),
    report: z.string().max(8000),
    diff: z.string().refine((value) => new TextEncoder().encode(value).length <= RUNNER_PATCH_MAX_BYTES),
    check: z.enum(['passed', 'failed', 'skipped']),
    logs: z.array(z.string().max(300)).max(20),
    usage: UsageMeasurementSchema.optional(),
  })
  .strict();

export const RunnerAttemptInput = z.object({ attempt: z.number().int().positive() }).strict();
export const RunnerCompletionInput = RunnerAttemptInput.extend({ result: RunnerResult });
export const RunnerLease = z.object({ id: identifier, attempt: RunnerAttemptInput.shape.attempt }).strict();
export const RunnerReleaseInput = z.object({ lease: RunnerLease.optional() }).strict();
export const RunnerIdentity = z.object({ id: identifier, credential: token });
export const RunnerClaim = z
  .object({
    id: identifier,
    attempt: RunnerAttemptInput.shape.attempt,
    heartbeatMs: z.number().int().positive(),
    work: RunnerWorkInput,
  })
  .nullable();

export const RunnerGroup = RunnerGroupInput.extend({ id: identifier });
export const RunnerMachine = z.object({
  id: identifier,
  groupId: identifier,
  name,
  platform,
  arch,
  labels: z.array(runnerLabel).max(14),
  version: z.string(),
  status: z.enum(['waiting', 'online', 'busy', 'offline', 'draining', 'revoked']),
  lastSeen: z.string().nullable(),
});
export const RunnerJob = RunnerJobInput.omit({ requestId: true, instruction: true }).extend({
  id: identifier,
  state: RunnerJobStateSchema,
  attempt: z.number().int().nonnegative(),
  createdAt: z.string(),
  pullRequest: z.string().url().nullable(),
});
export const RunnerJobDetail = RunnerJob.extend({
  instruction: z.string(),
  result: RunnerResult.nullable(),
  attempts: z.array(RunnerAttemptFactsSchema),
  outcomes: RunnerJobOutcomesSchema.optional(),
  timing: z
    .object({
      queuedAt: z.string(),
      firstClaimedAt: z.string().nullable(),
      finishedAt: z.string().nullable(),
      approvedAt: z.string().nullable(),
    })
    .optional(),
});
export const RunnerDashboard = z.object({
  groups: z.array(RunnerGroup),
  runners: z.array(RunnerMachine),
  jobs: z.array(RunnerJob),
});
export const RunnerGrant = z.object({ token, expiresAt: z.string() });
export const RunnerPoolCredentials = z.object({ bootstrap: token, metrics: token });

export type RunnerGroupInput = z.infer<typeof RunnerGroupInput>;
export type RunnerEnrollmentInput = z.infer<typeof RunnerEnrollmentInput>;
export type RunnerJobInput = z.infer<typeof RunnerJobInput>;
export type RunnerRegistrationInput = z.infer<typeof RunnerRegistrationInput>;
export type RunnerWorkInput = z.infer<typeof RunnerWorkInput>;
export type RunnerResult = z.infer<typeof RunnerResult>;
export type RunnerCompletionInput = z.infer<typeof RunnerCompletionInput>;
export type RunnerLease = z.infer<typeof RunnerLease>;
export type RunnerJob = z.infer<typeof RunnerJob>;
export type RunnerGrant = z.infer<typeof RunnerGrant>;
export type RunnerPoolCredentials = z.infer<typeof RunnerPoolCredentials>;
