import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { RemoteOverview, RemoteTeamRole } from '@pi-kit/remote-protocol';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CloudProblem } from '../app/cloud-problem';
import { PERSONAL_HOST, type HostConnectionsService } from '../hosts/host-connections.service';
import type { AccessSession } from '../identity/access.service';
import type { RemotePrincipalService } from '../identity/remote-principal.service';
import type { TeamAccess } from '../teams/team-access.service';
import type { TeamAudit } from '../teams/team-audit.service';
import { AuthorizedDispatch, type DispatchNeed, type HostGrant } from './authorized-dispatch.service';

class Desk {
  readonly host = randomUUID();
  readonly team = randomUUID();
  readonly calls: string[] = [];
  readonly session: AccessSession = {
    mode: 'mobile',
    expiresAt: Date.now() + 60_000,
    revoked: new AbortController(),
    principal: { subject: 'member', personal: false, canAccessTeams: true, canCreateTeam: false },
  };
  grants: (HostGrant | undefined)[];
  overview: RemoteOverview = { state: 'online', threads: [] };
  readonly dispatch: AuthorizedDispatch;

  constructor(role: RemoteTeamRole = 'operator') {
    this.grants = [this.grant(role)];
    this.dispatch = new AuthorizedDispatch(
      {
        teamsEnabled: true,
        requireSession: () => this.session,
        checkWriteOrigin: (_session: AccessSession, origin: string | undefined) => {
          if (origin === 'elsewhere') throw CloudProblem.forbidden('identity.origin-mismatch');
        },
      } as unknown as RemotePrincipalService,
      {
        hostAccess: async () => {
          this.calls.push('access');
          return this.grants.length > 1 ? this.grants.shift() : this.grants[0];
        },
      } as unknown as TeamAccess,
      {
        record: async (_team: string, _actor: string, action: string, target: string) => {
          this.calls.push(`audit:${action}:${target}`);
        },
      } as unknown as TeamAudit,
      { snapshot: () => this.overview } as unknown as HostConnectionsService,
    );
  }

  grant(role: RemoteTeamRole): HostGrant {
    return { id: this.host, teamId: this.team, name: 'build-host', role };
  }

  send = async () => {
    this.calls.push('send');
    return 'sent';
  };
}

describe('AuthorizedDispatch.open', () => {
  it('hides a host without a grant and refuses a role below the one needed with the given sentence', async () => {
    const desk = new Desk('viewer');
    const refusal = { code: 'thread.transfer-role', message: 'Not with this role.' } as const;
    await expect(desk.dispatch.open(desk.host, {}, { role: 'operator', write: true, refusal })).rejects.toThrow(
      new ForbiddenException('Not with this role.'),
    );
    await expect(desk.dispatch.open(desk.host, {}, { role: 'viewer', write: true })).resolves.toMatchObject({
      grant: desk.grant('viewer'),
    });
    desk.grants = [undefined];
    await expect(desk.dispatch.open(desk.host, {}, { role: 'viewer', write: false })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(desk.dispatch.open('not-a-host', {}, { role: 'viewer', write: false })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('checks the write origin after the grant and only for a write', async () => {
    const desk = new Desk();
    const need = { role: 'viewer' } as const;
    await expect(
      desk.dispatch.open(desk.host, { origin: 'elsewhere' }, { ...need, write: true }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(desk.calls).toEqual(['access']);
    await expect(
      desk.dispatch.open(desk.host, { origin: 'elsewhere' }, { ...need, write: false }),
    ).resolves.toBeDefined();
  });

  it('lets a paired session reach the personal host without a team grant, but not a team operation', async () => {
    const desk = new Desk();
    desk.session.mode = 'paired';
    desk.session.principal = undefined;
    const need = { role: 'operator', write: true } as const;
    await expect(desk.dispatch.open(PERSONAL_HOST, {}, need)).resolves.toMatchObject({ grant: undefined });
    await expect(desk.dispatch.openTeamHost(PERSONAL_HOST, {}, need)).rejects.toBeInstanceOf(NotFoundException);
    await expect(desk.dispatch.open(desk.host, {}, need)).rejects.toBeInstanceOf(NotFoundException);
    expect(desk.calls).toEqual([]);
  });

  it('applies the precondition of the operation to the current overview', async () => {
    const desk = new Desk('owner');
    const ready: DispatchNeed['ready'] = (overview) => {
      if (overview.state !== 'online') throw new ConflictException('This workspace is offline.');
    };
    desk.overview = { state: 'offline' };
    await expect(desk.dispatch.open(desk.host, {}, { role: 'owner', write: true, ready })).rejects.toThrow(
      'This workspace is offline.',
    );
  });
});

describe('AuthorizedDispatch.run', () => {
  const audit = {
    action: 'thing.requested',
    target: 'target',
    result: (result: string) => ({ action: `thing.${result}`, target: 'other' }),
  };

  it('audits the request, rechecks, dispatches, audits the result and rechecks again', async () => {
    const desk = new Desk();
    const access = await desk.dispatch.open(desk.host, {}, { role: 'operator', write: true });
    await expect(desk.dispatch.run(access, { audit, send: desk.send })).resolves.toBe('sent');
    expect(desk.calls).toEqual([
      'access',
      'audit:thing.requested:target',
      'access',
      'send',
      'audit:thing.sent:other',
      'access',
    ]);
  });

  it('rechecks once more after a preparation step and rechecks without an audit too', async () => {
    const desk = new Desk();
    const access = await desk.dispatch.open(desk.host, {}, { role: 'viewer', write: false });
    const prepare = async () => {
      desk.calls.push('prepare');
    };
    await desk.dispatch.run(access, { prepare, send: desk.send });
    expect(desk.calls).toEqual(['access', 'access', 'prepare', 'access', 'send', 'access']);
  });

  it('does not dispatch when the grant is gone or below the needed role at the recheck', async () => {
    for (const second of [undefined, 'viewer'] as const) {
      const desk = new Desk();
      desk.grants = [desk.grant('operator'), second && desk.grant(second)];
      const access = await desk.dispatch.open(desk.host, {}, { role: 'operator', write: true });
      await expect(desk.dispatch.run(access, { audit, send: desk.send })).rejects.toBeInstanceOf(ForbiddenException);
      expect(desk.calls).toEqual(['access', 'audit:thing.requested:target', 'access']);
    }
  });

  it('does not dispatch for a session that was revoked or expired after the first check', async () => {
    for (const end of [
      (desk: Desk) => desk.session.revoked.abort(),
      (desk: Desk) => (desk.session.expiresAt = Date.now() - 1),
    ]) {
      const desk = new Desk();
      const access = await desk.dispatch.open(desk.host, {}, { role: 'operator', write: true });
      end(desk);
      await expect(desk.dispatch.run(access, { send: desk.send })).rejects.toBeInstanceOf(ForbiddenException);
      expect(desk.calls).not.toContain('send');
    }
  });

  it('withholds the result when the grant is removed during the dispatch, after auditing what happened', async () => {
    const desk = new Desk();
    desk.grants = [desk.grant('operator'), desk.grant('operator'), undefined];
    const access = await desk.dispatch.open(desk.host, {}, { role: 'operator', write: true });
    await expect(desk.dispatch.run(access, { audit, send: desk.send })).rejects.toBeInstanceOf(ForbiddenException);
    expect(desk.calls.slice(-3)).toEqual(['send', 'audit:thing.sent:other', 'access']);
  });

  it('skips the result audit and the last recheck when the dispatch fails', async () => {
    const desk = new Desk();
    const access = await desk.dispatch.open(desk.host, {}, { role: 'operator', write: true });
    const send = async (): Promise<string> => {
      throw new ConflictException('The remote did not confirm.');
    };
    await expect(desk.dispatch.run(access, { audit, send })).rejects.toBeInstanceOf(ConflictException);
    expect(desk.calls).toEqual(['access', 'audit:thing.requested:target', 'access']);
  });

  it('applies the precondition again at every recheck', async () => {
    const desk = new Desk('owner');
    const ready: DispatchNeed['ready'] = (overview) => {
      if (overview.state !== 'online') throw new ConflictException('This workspace is offline.');
    };
    const access = await desk.dispatch.open(desk.host, {}, { role: 'owner', write: true, ready });
    desk.overview = { state: 'offline' };
    await expect(desk.dispatch.run(access, { send: desk.send })).rejects.toThrow('This workspace is offline.');
    expect(desk.calls).not.toContain('send');
  });

  it('rechecks every host of a two-host operation and audits for the first', async () => {
    const desk = new Desk();
    const source = await desk.dispatch.open(desk.host, {}, { role: 'operator', write: true });
    const destination = await desk.dispatch.open(desk.host, {}, { role: 'operator', write: false });
    desk.calls.length = 0;
    await desk.dispatch.run([source, destination], { audit, send: desk.send });
    expect(desk.calls).toEqual([
      'audit:thing.requested:target',
      'access',
      'access',
      'send',
      'audit:thing.sent:other',
      'access',
      'access',
    ]);
  });

  it('dispatches for the personal host without an audit or a grant lookup', async () => {
    const desk = new Desk();
    desk.session.mode = 'paired';
    desk.session.principal = undefined;
    const access = await desk.dispatch.open(PERSONAL_HOST, {}, { role: 'operator', write: true });
    await expect(desk.dispatch.run(access, { audit, send: desk.send })).resolves.toBe('sent');
    expect(desk.calls).toEqual(['send']);
  });
});
