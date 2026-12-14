import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { redact, redactValue } from '@pi-kit/protocol';
import { SessionArchiveSnapshot } from '@pi-kit/remote-protocol';
import { CloudProblem } from '../app/cloud-problem';
import { CloudDatabase } from '../database/cloud-database';
import { TeamAccess } from '../teams/team-access.service';
import { TeamHosts } from '../teams/team-hosts.service';
import { TeamPolicyService } from '../teams/team-policy.service';
import { TeamVaultService, type TeamVault } from '../teams/team-vault.service';
import { TeamAudit } from '../teams/team-audit.service';
import { SessionArchiveRepository, type ArchiveTarget } from './session-archive.repository';

@Injectable()
export class SessionArchiveService implements OnModuleInit {
  constructor(
    @Inject(SessionArchiveRepository) private readonly archive: SessionArchiveRepository,
    @Inject(TeamHosts) private readonly hosts: TeamHosts,
    @Inject(TeamPolicyService) private readonly policies: TeamPolicyService,
    @Inject(TeamAccess) private readonly access: TeamAccess,
    @Inject(TeamVaultService) private readonly vault: TeamVaultService,
    @Inject(CloudDatabase) private readonly database: CloudDatabase,
    @Inject(TeamAudit) private readonly audit: TeamAudit,
  ) {}

  static scope(host: string, thread: string): string {
    return `session/${host}/${thread}`;
  }

  onModuleInit(): void {
    this.policies.registerRewrap((tx, team, vault) =>
      this.archive.rewrap(tx, team, (host, thread, sealed) => {
        try {
          return vault.rewrap(team, SessionArchiveService.scope(host, thread), sealed);
        } catch {
          throw CloudProblem.unavailable(
            'team.vault-keys-missing',
            'Retain the previous encryption keys before rotating the team vault.',
          );
        }
      }),
    );
  }

  policyForHost(host: string, keyDigest: string): Promise<{ team: string; enabled: boolean }> {
    return this.hosts.archiveFor(host, keyDigest);
  }

  async submit(host: string, keyDigest: string, body: unknown): Promise<void> {
    const { team, enabled } = await this.policyForHost(host, keyDigest);
    if (!enabled) return;
    const vault = this.requireVault();
    const parsed = SessionArchiveSnapshot.safeParse(body);
    if (!parsed.success) throw CloudProblem.badRequest('thread.archive-snapshot-invalid', 'Invalid session snapshot.');
    const snapshot = {
      ...parsed.data,
      title: redact(parsed.data.title).slice(0, 200),
      messages: redactValue(parsed.data.messages),
    };
    const sealed = vault.seal(team, SessionArchiveService.scope(host, snapshot.thread), JSON.stringify(snapshot));
    await this.database.transaction(async (tx) => {
      const hostName = await this.hosts.lockArchiving(tx, host, team, keyDigest);
      if (hostName === undefined) return;
      await this.archive.save(tx, {
        teamId: team,
        hostId: host,
        hostName,
        threadId: snapshot.thread,
        title: snapshot.title,
        updatedMs: snapshot.updatedAt,
        sealed,
      });
    });
  }

  async enable(team: string, subject: string, enabled: boolean): Promise<void> {
    if (enabled) this.requireVault();
    await this.policies.setArchiveSessions(team, subject, enabled);
  }

  async list(team: string, subject: string) {
    await this.access.requireMembership(team, subject);
    const enabled = await this.policies.archivesSessions(team);
    return { enabled, sessions: await this.archive.list(team) };
  }

  async erase(team: string, subject: string, target: ArchiveTarget): Promise<void> {
    await this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, team, subject);
      const count = await this.archive.erase(tx, team, target);
      if (count)
        await this.audit.record(
          team,
          subject,
          target === 'all' ? 'sessions.archive.cleared' : 'sessions.archive.deleted',
          String(count),
          tx,
        );
    });
  }

  async read(team: string, subject: string, host: string, thread: string): Promise<SessionArchiveSnapshot> {
    const member = await this.access.membership(team, subject);
    const sealed = member && (await this.archive.find(team, host, thread));
    if (!sealed) throw CloudProblem.notFound('thread.archive-session-not-found');
    try {
      return SessionArchiveSnapshot.parse(
        JSON.parse(this.requireVault().open(team, SessionArchiveService.scope(host, thread), sealed)),
      );
    } catch {
      throw CloudProblem.unavailable('thread.archive-session-unavailable', 'The saved session is unavailable.');
    }
  }

  private requireVault(): TeamVault {
    return this.vault.require('thread.archive-vault-unavailable', 'The session archive vault is unavailable.');
  }
}
