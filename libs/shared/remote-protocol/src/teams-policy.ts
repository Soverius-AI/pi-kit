import * as z from 'zod';
import { RemoteThreadSchema } from './hosts-overview';
import { RemoteCapabilityTokenSchema, RemoteTeamIdSchema, RemoteThreadIdSchema } from './primitives';
import { RemoteSkillInstallsSchema } from './team-skill-policy';
import { RemoteWorkspaceSetupSchema } from './workspace-session';

export const RemoteTeamRoleSchema = z.enum(['owner', 'operator', 'viewer']);
export const RemoteMemberRoleSchema = z.enum(['operator', 'viewer']);
export const RemoteSubjectSchema = z.string().trim().min(1).max(255);
export const RemoteOwnerTransferSchema = z.object({ subject: RemoteSubjectSchema }).strict();
export const RemoteNameSchema = z.string().trim().min(1).max(80);
export const RemoteProviderSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/);
export const RemoteSkillNamesSchema = z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/)).max(12);
export const RemoteHostPolicySchema = z
  .object({
    roomsDisabled: z.boolean(),
    attendantDisabled: z.boolean(),
    directAccessLocked: z.boolean().optional(),
    localModelsDisabled: z.boolean().optional(),
    acpAllowed: z.boolean().optional(),
  })
  .strict();
export const DEFAULT_REMOTE_HOST_POLICY = { roomsDisabled: false, attendantDisabled: false } as const;
const RemotePolicyRevisionSchema = z.number().int().min(1).max(2_147_483_647);
export const RemoteRequiredSkillsSchema = z.object({
  requiredSkills: RemoteSkillNamesSchema,
  skillInstalls: RemoteSkillInstallsSchema.optional(),
});
export type RemoteRequiredSkills = z.infer<typeof RemoteRequiredSkillsSchema>;
export const RemoteVersionedHostPolicySchema = z
  .object({
    policy: RemoteHostPolicySchema,
    revision: RemotePolicyRevisionSchema,
    requiredSkills: RemoteSkillNamesSchema.optional(),
    skillInstalls: RemoteSkillInstallsSchema.optional(),
  })
  .strict();
export type RemoteVersionedHostPolicy = z.infer<typeof RemoteVersionedHostPolicySchema>;
export const RemoteHostPolicyReceiptSchema = z
  .object({
    revision: RemotePolicyRevisionSchema,
    skillsInstalled: z.literal(true).optional(),
    localSkills: z.literal(true).optional(),
  })
  .strict();
export type RemoteHostPolicyReceipt = z.infer<typeof RemoteHostPolicyReceiptSchema>;
export const CloudHostPolicyPushSchema = RemoteVersionedHostPolicySchema.partial({ revision: true });
export type CloudHostPolicyPush = z.infer<typeof CloudHostPolicyPushSchema>;
export const CloudHostPolicyAppliedSchema = z.object({
  changed: z.boolean(),
  receipt: RemoteHostPolicyReceiptSchema.optional(),
});
export type CloudHostPolicyApplied = z.infer<typeof CloudHostPolicyAppliedSchema>;
const RemoteHostPolicyStateSchema = z.object({
  state: z.enum(['applied', 'stale', 'unconfirmed']),
  revision: RemotePolicyRevisionSchema,
  appliedRevision: RemotePolicyRevisionSchema.nullable(),
  confirmedAt: z.iso.datetime().nullable(),
});
export const CLOUD_HOST_POLICY_SETTING = 'pi-kit.cloudHostPolicy';
export const CloudHostPolicyStatusSchema = z.object({
  policy: RemoteHostPolicySchema,
  sync: z.enum(['pending', 'current', 'cached']),
  revision: RemotePolicyRevisionSchema.optional(),
  requiredSkills: RemoteSkillNamesSchema.optional(),
});

export const RemoteTeamSchema = z.object({
  id: RemoteTeamIdSchema,
  name: RemoteNameSchema,
  role: RemoteTeamRoleSchema,
});
const RemoteTeamRemoteSchema = z.object({
  id: RemoteTeamIdSchema,
  name: RemoteNameSchema,
  connected: z.boolean(),
  policyState: RemoteHostPolicyStateSchema.optional(),
  canControl: z.boolean().optional(),
  workspace: RemoteWorkspaceSetupSchema.optional(),
});
export const RemoteTeamDetailSchema = RemoteTeamSchema.extend({
  members: z.array(
    z.object({
      subject: RemoteSubjectSchema,
      role: RemoteTeamRoleSchema,
      email: z.email().optional(),
      name: z.string().optional(),
    }),
  ),
  remotes: z.array(RemoteTeamRemoteSchema),
  requiredSkills: RemoteSkillNamesSchema,
  skillInstalls: RemoteSkillInstallsSchema.default([]),
  providers: z.array(RemoteProviderSchema),
  hostPolicy: RemoteHostPolicySchema.default(DEFAULT_REMOTE_HOST_POLICY),
});
const RemoteFleetHostSchema = RemoteTeamRemoteSchema.extend({
  teamId: RemoteTeamIdSchema,
  hasWorkbenchProjects: z.literal(true).optional(),
  running: z.number().int().nonnegative(),
  waiting: z.array(RemoteThreadSchema),
});

// The desktop picker only needs display metadata. Never expose connector capabilities or credentials.
export const CloudTargetSchema = z
  .object({
    team: RemoteTeamIdSchema,
    host: RemoteTeamIdSchema,
    thread: RemoteThreadIdSchema.optional(),
  })
  .strict();
export const CloudDirectorySchema = z.array(
  z.object({
    team: RemoteTeamIdSchema,
    teamName: RemoteNameSchema,
    host: RemoteTeamIdSchema,
    name: RemoteNameSchema,
    connected: z.boolean(),
    threadAccess: z.enum(['edit', 'manage']).optional(),
    projects: RemoteWorkspaceSetupSchema.shape.projects.optional(),
    threads: z.array(
      RemoteThreadSchema.pick({ id: true, title: true, project: true, activity: true }).extend({
        id: RemoteThreadIdSchema,
        archived: z.literal(true).optional(),
      }),
    ),
  }),
);
export type CloudTarget = z.infer<typeof CloudTargetSchema>;
export type CloudDirectory = z.infer<typeof CloudDirectorySchema>;

export const RemoteCloudSchema = z.object({
  displayName: z.string().optional(),
  teams: z.array(RemoteTeamSchema),
  remotes: z.array(RemoteFleetHostSchema).default([]),
  subject: RemoteSubjectSchema,
  personal: z.boolean(),
  canCreateTeam: z.boolean().default(true),
});
export const RemoteEnrollmentSchema = z.object({ id: RemoteTeamIdSchema, connectorKey: RemoteCapabilityTokenSchema });

export const RemoteWorkspaceGrantSchema = z.object({
  id: RemoteTeamIdSchema,
  code: RemoteCapabilityTokenSchema,
  expiresAt: z.number().int().positive(),
});
export type RemoteWorkspaceGrant = z.infer<typeof RemoteWorkspaceGrantSchema>;

export const RemoteTeamPolicySchema = RemoteRequiredSkillsSchema.extend({
  acpAllowed: z.literal(true).optional(),
  keys: z.record(RemoteProviderSchema, z.string().min(1).max(4000)),
});
export type RemoteEnrollment = z.infer<typeof RemoteEnrollmentSchema>;
export type RemoteMemberRole = z.infer<typeof RemoteMemberRoleSchema>;
export type RemoteTeamRole = z.infer<typeof RemoteTeamRoleSchema>;
export type RemoteTeamDetail = z.infer<typeof RemoteTeamDetailSchema>;
export type RemoteFleetHost = z.infer<typeof RemoteFleetHostSchema>;
export type RemoteCloud = z.infer<typeof RemoteCloudSchema>;
export type RemoteTeamPolicy = z.infer<typeof RemoteTeamPolicySchema>;
export type RemoteHostPolicy = z.infer<typeof RemoteHostPolicySchema>;
export type CloudHostPolicyStatus = z.infer<typeof CloudHostPolicyStatusSchema>;
export type RemoteHostPolicyState = z.infer<typeof RemoteHostPolicyStateSchema>;
