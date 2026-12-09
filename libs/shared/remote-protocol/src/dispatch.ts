import * as z from 'zod';
import { RemoteActivityReplySchema, RemoteActivityRequestSchema } from './activity';
import {
  RemoteCommandResultSchema,
  RemoteCommandSchema,
  type RemoteCommand,
  type RemoteCommandResult,
} from './chat-commands';
import {
  RemoteTransferCommandSchema,
  RemoteTransferResultSchema,
  type RemoteTransferCommand,
  type RemoteTransferResult,
} from './session-transfer';
import { RemoteTeamPolicySchema } from './teams-policy';
import {
  WorkspaceCloneCommandSchema,
  WorkspaceCloneReplySchema,
  type WorkspaceCloneCommand,
} from './workspace-checkout';
import { RemoteWorkspaceSettingsCommandSchema, RemoteWorkspaceSettingsReplySchema } from './workspace-configuration';
import {
  RemoteWorkspaceCommandSchema,
  RemoteWorkspaceResultSchema,
  type RemoteWorkspaceCommand,
} from './workspace-session';

export type RemoteHostRequest =
  | RemoteCommand
  | z.infer<typeof RemoteActivityRequestSchema>
  | RemoteTransferCommand
  | RemoteWorkspaceCommand
  | WorkspaceCloneCommand
  | z.infer<typeof RemoteWorkspaceSettingsCommandSchema>;
export type RemoteHostResult =
  | RemoteCommandResult
  | z.infer<typeof RemoteActivityReplySchema>
  | RemoteTransferResult
  | z.infer<typeof RemoteWorkspaceResultSchema>
  | z.infer<typeof WorkspaceCloneReplySchema>
  | z.infer<typeof RemoteWorkspaceSettingsReplySchema>;

export const RemoteDispatchSchema = z.object({
  version: z.literal(1),
  type: z.literal('dispatch'),
  id: z.uuid(),
  command: z.union([
    RemoteCommandSchema,
    RemoteActivityRequestSchema,
    RemoteTransferCommandSchema,
    RemoteWorkspaceCommandSchema,
    WorkspaceCloneCommandSchema,
    RemoteWorkspaceSettingsCommandSchema,
  ]),
  policy: RemoteTeamPolicySchema.optional(),
  meter: z.literal(true).optional(),
});
export const RemoteReplySchema = z.object({
  version: z.literal(1),
  type: z.literal('reply'),
  id: z.uuid(),
  result: z.union([
    RemoteCommandResultSchema,
    RemoteActivityReplySchema,
    RemoteTransferResultSchema,
    RemoteWorkspaceResultSchema,
    WorkspaceCloneReplySchema,
    RemoteWorkspaceSettingsReplySchema,
  ]),
});
