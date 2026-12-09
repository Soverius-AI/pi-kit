import * as accountDeletions from '../identity/account-deletions.schema';
import * as browserSessions from '../identity/browser-sessions.schema';
import * as cloudAccounts from '../identity/cloud-accounts.schema';
import * as notifications from '../notifications/notifications.schema';
import * as runners from '../runners/runners.schema';
import * as sessionArchive from '../archive/session-archive.schema';
import * as teamInvitations from '../teams/team-invitations.schema';
import * as teams from '../teams/teams.schema';
import * as usage from '../usage/usage.schema';
import * as workspaceCredentials from '../credentials/git-credentials.schema';
import * as installation from './installation.schema';
import type { RuntimePrivilegeLimits } from './runtime-privileges';

type SchemaModule = { readonly RUNTIME_PRIVILEGES?: RuntimePrivilegeLimits; readonly [name: string]: unknown };

export const cloudSchemaModules: readonly SchemaModule[] = [
  accountDeletions,
  browserSessions,
  cloudAccounts,
  installation,
  notifications,
  runners,
  sessionArchive,
  teamInvitations,
  teams,
  usage,
  workspaceCredentials,
];

export const cloudSchema = {
  ...accountDeletions,
  ...browserSessions,
  ...cloudAccounts,
  ...installation,
  ...notifications,
  ...runners,
  ...sessionArchive,
  ...teamInvitations,
  ...teams,
  ...usage,
  ...workspaceCredentials,
};
