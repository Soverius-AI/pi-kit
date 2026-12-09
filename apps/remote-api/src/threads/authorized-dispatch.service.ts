import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  RemoteTeamIdSchema,
  type CloudErrorCode,
  type RemoteOverview,
  type RemoteTeamRole,
} from '@pi-kit/remote-protocol';
import { CloudProblem } from '../app/cloud-problem';
import { HostConnectionsService, PERSONAL_HOST } from '../hosts/host-connections.service';
import type { AccessSession } from '../identity/access.service';
import type { CloudCredentials } from '../identity/cloud-credentials';
import { RemotePrincipalService } from '../identity/remote-principal.service';
import { TeamAccess } from '../teams/team-access.service';
import { TeamAudit } from '../teams/team-audit.service';

export type HostGrant = { id: string; teamId: string; name: string; role: RemoteTeamRole };
export type DispatchRefusal = { code: CloudErrorCode; message: string };
export type DispatchNeed = {
  role: RemoteTeamRole;
  refusal?: DispatchRefusal;
  ready?: (overview: RemoteOverview, grant: HostGrant | undefined) => void;
};
export type AuditMark = { action: string; target: string };
export type DispatchSteps<Result> = {
  audit?: AuditMark & { result?: (result: Result) => AuditMark | undefined };
  prepare?: () => Promise<void>;
  send: () => Promise<Result>;
};
export type StreamSteps<Stream> = {
  audit?: AuditMark;
  prepare?: () => Promise<void>;
  open: (settle: (outcome: AuditMark) => void) => Stream;
};

export class AuthorizedHost {
  need: DispatchNeed = { role: 'viewer' };

  constructor(
    readonly host: string,
    readonly session: AccessSession,
    readonly grant: HostGrant | undefined,
  ) {}

  get subject(): string | undefined {
    return this.session.principal?.subject;
  }

  get live(): boolean {
    return !this.session.revoked.signal.aborted && this.session.expiresAt > Date.now();
  }
}

export class TeamHostAccess extends AuthorizedHost {
  constructor(
    host: string,
    session: AccessSession,
    override readonly grant: HostGrant,
    readonly actor: string,
  ) {
    super(host, session, grant);
  }

  get teamId(): string {
    return this.grant.teamId;
  }
}

@Injectable()
export class AuthorizedDispatch {
  private static readonly RANK: Record<RemoteTeamRole, number> = { viewer: 0, operator: 1, owner: 2 };

  private readonly logger = new Logger(AuthorizedDispatch.name);

  constructor(
    @Inject(RemotePrincipalService) private readonly principal: RemotePrincipalService,
    @Inject(TeamAccess) private readonly access: TeamAccess,
    @Inject(TeamAudit) private readonly audit: TeamAudit,
    @Inject(HostConnectionsService) private readonly connections: HostConnectionsService,
  ) {}

  async resolve(host: string, auth: CloudCredentials, write: boolean, known?: AccessSession): Promise<AuthorizedHost> {
    const session = known ?? this.principal.requireSession(auth.authorization, auth.cookies);
    const personal = host === PERSONAL_HOST && (session.mode === 'paired' || !!session.principal?.personal);
    const grant = personal ? undefined : await this.grant(host, session);
    if (write) this.principal.checkWriteOrigin(session, auth.origin);
    const subject = session.principal?.subject;
    return grant && subject
      ? new TeamHostAccess(host, session, grant, subject)
      : new AuthorizedHost(host, session, grant);
  }

  authorize<Access extends AuthorizedHost>(authorized: Access, need: DispatchNeed): Access {
    authorized.need = need;
    if (!authorized.live || (authorized.grant && !this.permits(authorized.grant.role, need))) throw this.refuse(need);
    need.ready?.(this.connections.snapshot(authorized.host), authorized.grant);
    return authorized;
  }

  async open(host: string, auth: CloudCredentials, need: DispatchNeed & { write: boolean }): Promise<AuthorizedHost> {
    return this.authorize(await this.resolve(host, auth, need.write), need);
  }

  async openTeamHost(
    host: string,
    auth: CloudCredentials,
    need: DispatchNeed & { write: boolean },
    known?: AccessSession,
  ): Promise<TeamHostAccess> {
    return this.authorize(this.teamHost(await this.resolve(host, auth, need.write, known)), need);
  }

  teamHost(authorized: AuthorizedHost): TeamHostAccess {
    if (!(authorized instanceof TeamHostAccess)) throw CloudProblem.notFound('host.not-found');
    return authorized;
  }

  async recheck(...authorized: AuthorizedHost[]): Promise<void> {
    for (const access of authorized) {
      const { host, session, grant, need } = access;
      const current = grant && session.principal && (await this.access.hostAccess(host, session.principal.subject));
      if (!access.live || (grant && (!current || !this.permits(current.role, need)))) throw this.refuse(need);
      need.ready?.(this.connections.snapshot(host), current ?? grant);
    }
  }

  async run<Result>(authorized: AuthorizedHost | AuthorizedHost[], steps: DispatchSteps<Result>): Promise<Result> {
    const hosts = Array.isArray(authorized) ? authorized : [authorized];
    const recorder = await this.admit(hosts, steps);
    const result = await steps.send();
    const outcome = steps.audit?.result?.(result);
    if (recorder && outcome) await this.audit.record(recorder.teamId, recorder.actor, outcome.action, outcome.target);
    await this.recheck(...hosts);
    return result;
  }

  async stream<Stream>(authorized: AuthorizedHost, steps: StreamSteps<Stream>): Promise<Stream> {
    const recorder = await this.admit([authorized], steps);
    return steps.open(({ action, target }) => {
      if (!recorder) return;
      void this.audit
        .record(recorder.teamId, recorder.actor, action, target)
        .catch((error: unknown) =>
          this.logger.warn(
            `The outcome ${action} was not audited (${error instanceof Error ? error.name : 'unknown'}).`,
          ),
        );
    });
  }

  private async admit(
    hosts: AuthorizedHost[],
    { audit, prepare }: { audit?: AuditMark; prepare?: () => Promise<void> },
  ): Promise<TeamHostAccess | undefined> {
    const [first] = hosts;
    const recorder = audit && first instanceof TeamHostAccess ? first : undefined;
    if (recorder && audit) await this.audit.record(recorder.teamId, recorder.actor, audit.action, audit.target);
    await this.recheck(...hosts);
    if (prepare) {
      await prepare();
      await this.recheck(...hosts);
    }
    return recorder;
  }

  private async grant(host: string, session: AccessSession): Promise<HostGrant> {
    const subject = session.principal?.canAccessTeams ? session.principal.subject : undefined;
    if (!this.principal.teamsEnabled || !subject || !RemoteTeamIdSchema.safeParse(host).success)
      throw CloudProblem.notFound('host.not-found');
    const grant = await this.access.hostAccess(host, subject);
    if (!grant || session.revoked.signal.aborted) throw CloudProblem.notFound('host.not-found');
    return grant;
  }

  private permits(role: RemoteTeamRole, need: DispatchNeed): boolean {
    return AuthorizedDispatch.RANK[role] >= AuthorizedDispatch.RANK[need.role];
  }

  private refuse({ refusal }: DispatchNeed) {
    return refusal
      ? CloudProblem.forbidden(refusal.code, refusal.message)
      : CloudProblem.forbidden('thread.not-permitted');
  }
}
