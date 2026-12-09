import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { TeamAccess } from '../teams/team-access.service';
import type { TeamAudit } from '../teams/team-audit.service';
import type { GitCredentialsService } from '../credentials/git-credentials.service';
import type { RemotePrincipalService } from '../identity/remote-principal.service';
import type { HostConnectionsService } from '../hosts/host-connections.service';
import { AuthorizedDispatch } from './authorized-dispatch.service';
import { HostCheckoutsService } from './host-checkouts.service';

const origin = 'https://github.com';
const host = randomUUID();
const input = {
  project: 'project',
  repository: 'release/private-demo',
  operationId: randomUUID(),
  useSavedToken: true,
} as const;

function fixture(cloneOrigin: string | undefined) {
  const session = {
    mode: 'mobile',
    principal: { subject: 'team-owner', canAccessTeams: true },
    expiresAt: Date.now() + 60_000,
    revoked: new AbortController(),
  };
  const principal = { teamsEnabled: true, requireSession: () => session, checkWriteOrigin: vi.fn() };
  const access = {
    hostAccess: vi.fn().mockResolvedValue({ id: host, teamId: 'team', name: 'workspace', role: 'owner' }),
  };
  const sessions = {
    snapshot: vi.fn().mockReturnValue({
      state: 'online',
      canControl: true,
      workspace: { cloneOrigin, projects: [], cloneProjects: ['project'] },
    }),
    dispatch: vi.fn().mockResolvedValue({ status: 'workspaceCloneState', progress: { state: 'cloning' } }),
  };
  const audit = { record: vi.fn() };
  const credentials = {
    gitOrigin: vi.fn().mockReturnValue(origin),
    checkoutToken: vi.fn().mockResolvedValue('fixture-token'),
  };
  const service = new HostCheckoutsService(
    new AuthorizedDispatch(
      principal as unknown as RemotePrincipalService,
      access as unknown as TeamAccess,
      audit as unknown as TeamAudit,
      sessions as unknown as HostConnectionsService,
    ),
    sessions as unknown as HostConnectionsService,
    credentials as unknown as GitCredentialsService,
  );
  return { service, credentials, sessions };
}

it.each([undefined, 'https://other.example.test'])(
  'keeps saved tokens in the vault for workspace origin %s',
  async (cloneOrigin) => {
    const { service, credentials, sessions } = fixture(cloneOrigin);
    await expect(service.start(host, {}, input)).rejects.toThrow('GitHub origin configured for Cloud checkout');
    expect(credentials.checkoutToken).not.toHaveBeenCalled();
    expect(sessions.dispatch).not.toHaveBeenCalled();
  },
);

it('resolves a saved token for the exact team, repository and matching origin', async () => {
  const { service, credentials, sessions } = fixture(origin);
  await expect(service.start(host, {}, input)).resolves.toEqual({ state: 'cloning' });
  expect(credentials.checkoutToken).toHaveBeenCalledWith('team', 'team-owner', 'release/private-demo', origin);
  expect(sessions.dispatch).toHaveBeenCalledWith(host, {
    type: 'workspaceClone',
    origin,
    input: {
      project: 'project',
      repository: 'release/private-demo',
      operationId: expect.any(String),
      token: 'fixture-token',
    },
  });
});
