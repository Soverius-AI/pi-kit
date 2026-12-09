import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { RemotePrincipalService } from '../identity/remote-principal.service';
import type { CloudAccountsRepository } from '../identity/cloud-accounts.repository';
import { CloudAccountsService } from '../identity/cloud-accounts.service';
import type { TeamAccess } from '../teams/team-access.service';
import type { TeamAudit } from '../teams/team-audit.service';
import type { UsageEmailService } from './usage-email.service';
import { UsageReportsService } from './usage-reports.service';
import type { UsageReader } from './usage-reader.service';

const TEAM = '1d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01';
const range = { from: '2026-11-01', to: '2026-11-30' };

function controller(role: 'owner' | 'operator' | 'viewer' | null) {
  const principal = {
    account: vi.fn(() => ({ subject: 'member-a' })),
    publicOrigin: 'https://cloud.example',
  } as unknown as RemotePrincipalService;
  const teams = {
    membership: vi.fn(async () => (role ? { teamId: TEAM, name: 'Team', role } : undefined)),
  } as unknown as TeamAccess;
  const usage = {
    report: vi.fn(async () => ({})),
    csv: vi.fn(async () => ({ rows: [], truncated: false })),
    summary: vi.fn(),
  } as unknown as UsageReader & { report: ReturnType<typeof vi.fn>; csv: ReturnType<typeof vi.fn> };
  return {
    api: new UsageReportsService(
      principal,
      teams,
      {} as TeamAudit,
      new CloudAccountsService({} as CloudAccountsRepository),
      usage,
      {} as UsageEmailService,
    ),
    usage,
    teams,
  };
}

describe('usage access', () => {
  it('lets every member read only their own usage', async () => {
    for (const role of ['viewer', 'operator', 'owner'] as const) {
      const { api, usage } = controller(role);
      await api.report(TEAM, { ...range, scope: 'mine' }, { cookies: 'cookie' });
      expect(usage.report).toHaveBeenCalledWith(TEAM, 'member-a', expect.objectContaining({ scope: 'mine' }));
    }
  });

  it('keeps team-wide usage and the CSV export for owners', async () => {
    for (const role of ['viewer', 'operator'] as const) {
      const { api, usage } = controller(role);
      await expect(api.report(TEAM, { ...range, scope: 'team' }, { cookies: 'cookie' })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(api.export(TEAM, range, { cookies: 'cookie' })).rejects.toBeInstanceOf(ForbiddenException);
      expect(usage.report).not.toHaveBeenCalled();
      expect(usage.csv).not.toHaveBeenCalled();
    }
    const { api, usage } = controller('owner');
    await api.report(TEAM, { ...range, scope: 'team' }, { cookies: 'cookie' });
    expect(usage.report).toHaveBeenCalledWith(TEAM, 'member-a', expect.objectContaining({ scope: 'team' }));
  });

  it('withholds team data when ownership changes during the read', async () => {
    const { api, teams, usage } = controller('owner');
    vi.mocked(teams.membership).mockResolvedValueOnce({ teamId: TEAM, name: 'Team', role: 'owner' });
    vi.mocked(teams.membership).mockResolvedValueOnce({ teamId: TEAM, name: 'Team', role: 'viewer' });
    await expect(api.report(TEAM, { ...range, scope: 'team' }, { cookies: 'cookie' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(usage.report).toHaveBeenCalledOnce();
  });

  it('requires a verified account email for a personal usage email', async () => {
    const { api, usage } = controller('operator');
    await expect(
      api.sendEmail(TEAM, { ...range, scope: 'mine' }, { cookies: 'cookie', origin: 'https://cloud.example' }),
    ).rejects.toThrow('Sign in with a verified email address.');
    expect(usage.summary).not.toHaveBeenCalled();
  });

  it('rejects people outside the team', async () => {
    const { api, usage } = controller(null);
    await expect(api.report(TEAM, { ...range, scope: 'mine' }, { cookies: 'cookie' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(usage.report).not.toHaveBeenCalled();
  });
});
