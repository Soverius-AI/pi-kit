import { getTableConfig } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { browserSessions } from '../identity/browser-sessions.schema';
import { teamMembers } from '../teams/teams.schema';
import { RuntimePrivileges } from './runtime-privileges';

it('derives the runtime privileges of every table from the schema modules', () => {
  const all = ['select', 'insert', 'update', 'delete'];
  const keep = ['select', 'insert', 'update'];
  const append = ['select', 'insert'];
  expect(RuntimePrivileges.tables().map(({ table, privileges }) => [table, privileges])).toEqual([
    ['remote_account_deletion', ['select', 'delete']],
    ['remote_browser_session', ['select', 'insert', 'delete']],
    ['remote_cloud_account', keep],
    ['remote_installation', ['select']],
    ['remote_notification_delivery', all],
    ['remote_notification_device', all],
    ['remote_runner', keep],
    ['remote_runner_attempt', keep],
    ['remote_runner_enrollment', all],
    ['remote_runner_group', keep],
    ['remote_runner_job', keep],
    ['remote_session_archive', keep],
    ['remote_team', keep],
    ['remote_team_audit', append],
    ['remote_team_deletion', ['select']],
    ['remote_team_host', all],
    ['remote_team_invitation', keep],
    ['remote_team_key', all],
    ['remote_team_member', all],
    ['remote_usage_line', append],
    ['remote_usage_operation', append],
    ['remote_usage_report', append],
    ['remote_workspace_git_credential', all],
  ]);
  expect(RuntimePrivileges.tables().flatMap(({ sequences }) => sequences)).toEqual(['remote_team_audit_id_seq']);
});

it('keeps one owner per team and only a digest of each browser session', () => {
  const owner = getTableConfig(teamMembers).indexes.find(({ config }) => config.name === 'remote_team_single_owner');
  expect(owner?.config.unique).toBe(true);
  expect(owner?.config.where).toBeDefined();
  expect(getTableConfig(browserSessions).columns.map(({ name }) => name)).toEqual([
    'token_digest',
    'subject',
    'claims',
    'expires_at',
  ]);
});
