import { CloudProblem } from '../app/cloud-problem';
import type { CloudCredentials } from '../identity/cloud-credentials';
import { Inject, Injectable } from '@nestjs/common';
import {
  RemoteTeamIdSchema,
  UsageQuerySchema,
  type UsageEmailAvailability,
  type RemoteTeamRole,
  type UsageQuery,
  type UsageScope,
} from '@pi-kit/remote-protocol';
import { RemotePrincipalService } from '../identity/remote-principal.service';
import { CloudAccountsService } from '../identity/cloud-accounts.service';
import { TeamAccess } from '../teams/team-access.service';
import { TeamAudit } from '../teams/team-audit.service';
import { UsageCsv } from './usage-csv';
import { UsageEmailService } from './usage-email.service';
import { UsageReader } from './usage-reader.service';

@Injectable()
export class UsageReportsService {
  constructor(
    @Inject(RemotePrincipalService) private readonly principal: RemotePrincipalService,
    @Inject(TeamAccess) private readonly access: TeamAccess,
    @Inject(TeamAudit) private readonly audit: TeamAudit,
    @Inject(CloudAccountsService) private readonly accounts: CloudAccountsService,
    @Inject(UsageReader) private readonly usage: UsageReader,
    @Inject(UsageEmailService) private readonly email: UsageEmailService,
  ) {}

  async report(teamId: string, input: unknown, auth: CloudCredentials) {
    const member = await this.member(teamId, auth);
    const filters = this.parseQuery(input);
    this.requireScope(member.role, filters.scope);
    const report = await this.usage.report(teamId, member.subject, filters);
    const current = await this.member(teamId, auth);
    if (member.subject !== current.subject) throw CloudProblem.forbidden('usage.access-denied');
    this.requireScope(current.role, filters.scope);
    return report;
  }

  async export(teamId: string, input: Record<string, unknown>, auth: CloudCredentials) {
    const member = await this.member(teamId, auth);
    if (member.role !== 'owner')
      throw CloudProblem.forbidden('usage.export-owner-required', 'Only team owners can export team usage.');
    const filters = this.parseQuery({ ...input, scope: 'team' });
    const data = await this.usage.csv(teamId, filters);
    const current = await this.member(teamId, auth);
    if (member.subject !== current.subject || current.role !== 'owner')
      throw CloudProblem.forbidden('usage.access-denied');
    return new UsageCsv(data).download(filters);
  }

  async emailAvailability(teamId: string, auth: CloudCredentials): Promise<UsageEmailAvailability> {
    const { subject, verifiedEmail } = await this.member(teamId, auth);
    return {
      available: this.email.enabled && (await this.accounts.matchesVerifiedEmail(subject, verifiedEmail)),
    };
  }

  async sendEmail(teamId: string, input: unknown, auth: CloudCredentials): Promise<void> {
    const member = await this.member(teamId, auth);
    this.principal.account(auth, true);
    const origin = this.principal.publicOrigin;
    const filters = this.parseQuery(input);
    this.requireScope(member.role, filters.scope);
    if (!origin || !(await this.accounts.matchesVerifiedEmail(member.subject, member.verifiedEmail)))
      throw CloudProblem.forbidden('usage.verified-email-required', 'Sign in with a verified email address.');
    await this.email.send(member.subject, async () => {
      const summary = await this.usage.summary(teamId, member.subject, filters);
      await this.audit.record(teamId, member.subject, 'usage.email.requested', filters.scope);
      const current = await this.member(teamId, auth);
      if (
        current.subject !== member.subject ||
        current.verifiedEmail !== member.verifiedEmail ||
        !current.verifiedEmail ||
        !(await this.accounts.matchesVerifiedEmail(current.subject, current.verifiedEmail))
      )
        throw CloudProblem.forbidden('usage.email-access-changed', 'Usage email access changed. Sign in again.');
      this.requireScope(current.role, filters.scope);
      const locales = await this.accounts.locales([current.subject]);
      return {
        to: current.verifiedEmail,
        data: {
          team: current.name,
          filters,
          cloudUrl: origin,
          locale: locales.get(current.subject),
          ...summary,
        },
      };
    });
  }

  private async member(teamId: string, auth: CloudCredentials) {
    if (!RemoteTeamIdSchema.safeParse(teamId).success)
      throw CloudProblem.badRequest('usage.team-invalid', 'Invalid team.');
    const { subject, verifiedEmail } = this.principal.account(auth);
    const membership = await this.access.membership(teamId, subject);
    if (!membership) throw CloudProblem.forbidden('usage.access-denied');
    return { subject, verifiedEmail, name: membership.name, role: membership.role };
  }

  private requireScope(role: RemoteTeamRole, scope: UsageScope): void {
    if (scope === 'team' && role !== 'owner')
      throw CloudProblem.forbidden('usage.owner-required', 'Only team owners can access team usage.');
  }

  private parseQuery(input: unknown): UsageQuery {
    const result = UsageQuerySchema.safeParse(input);
    if (!result.success)
      throw CloudProblem.badRequest('usage.filter-invalid', result.error.issues[0]?.message ?? 'Invalid usage filter.');
    return result.data;
  }
}
