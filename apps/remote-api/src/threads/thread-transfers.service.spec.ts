import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { RemoteOverview, RemoteTeamRole, RemoteTransferCommand } from '@pi-kit/remote-protocol';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { CloudDatabase } from '../database/cloud-database';
import type { HostConnectionsService } from '../hosts/host-connections.service';
import type { AccessSession, RemoteAccessService } from '../identity/access.service';
import type { RemoteOidcService } from '../identity/oidc.service';
import { RemotePrincipalService } from '../identity/remote-principal.service';
import type { TeamAccess } from '../teams/team-access.service';
import type { TeamAudit } from '../teams/team-audit.service';
import { AuthorizedDispatch } from './authorized-dispatch.service';
import { ThreadTransfersService } from './thread-transfers.service';

class Relay {
  static readonly checkpoint = 'c'.repeat(64);
  static readonly checkout = 'd'.repeat(64);

  readonly team = randomUUID();
  readonly source = randomUUID();
  readonly destination = randomUUID();
  readonly calls: string[] = [];
  readonly session: AccessSession = {
    mode: 'mobile',
    expiresAt: Date.now() + 60_000,
    revoked: new AbortController(),
    principal: { subject: 'member', personal: false, canAccessTeams: true, canCreateTeam: false },
  };
  readonly history = {
    source: {
      repository: 'a'.repeat(64),
      commit: 'b'.repeat(40),
      checkpoint: Relay.checkpoint,
      title: 'Session',
      summary: '',
      messages: 1,
      omitted: 0,
      shortened: 0,
    },
    messages: [{ role: 'user' as const, text: 'hello', timestamp: 1 }],
  };
  roles: RemoteTeamRole[] = ['operator'];
  onAudit: () => void = () => undefined;
  readonly transfers: ThreadTransfersService;

  constructor() {
    const access = {
      hostAccess: async (host: string) => {
        this.calls.push('access');
        const role = this.roles.length > 1 ? this.roles.shift() : this.roles[0];
        return role ? { id: host, teamId: this.team, name: 'host', role } : undefined;
      },
    };
    const audit = {
      record: async (_team: string, _actor: string, action: string) => {
        this.calls.push(`audit:${action}`);
        this.onAudit();
      },
    };
    const connections = {
      snapshot: () => ({ state: 'online', canTransferSessions: true }) as unknown as RemoteOverview,
      dispatch: async (_host: string, command: RemoteTransferCommand) => {
        this.calls.push(`dispatch:${command.type}`);
        return command.type === 'transferRead'
          ? { status: 'transferHistory', history: this.history }
          : command.type === 'transferImport'
            ? { status: 'transferComplete', receipt: { thread: command.input.id, title: 'Session' } }
            : { status: 'rejected', message: 'unexpected' };
      },
    };
    const principal = new RemotePrincipalService(
      { session: () => this.session } as unknown as RemoteAccessService,
      { publicOrigin: 'https://cloud.example.test' } as unknown as RemoteOidcService,
      { enabled: true } as unknown as CloudDatabase,
    );
    this.transfers = new ThreadTransfersService(
      new AuthorizedDispatch(
        principal,
        access as unknown as TeamAccess,
        audit as unknown as TeamAudit,
        connections as unknown as HostConnectionsService,
      ),
      principal,
      connections as unknown as HostConnectionsService,
    );
  }

  confirm() {
    return this.transfers.confirm(
      {
        source: this.source,
        destination: this.destination,
        thread: 'thread-1',
        checkpoint: Relay.checkpoint,
        checkout: Relay.checkout,
      },
      {},
    );
  }
}

describe('confirming a session transfer', () => {
  it('reads the source only after the request is audited and the grant rechecked', async () => {
    const relay = new Relay();
    const receipt = await relay.confirm();
    expect(receipt.title).toBe('Session');
    expect(relay.calls).toEqual([
      'access',
      'access',
      'audit:session.transfer.requested',
      'access',
      'access',
      'dispatch:transferRead',
      'dispatch:transferImport',
      'audit:session.transfer.completed',
      'access',
      'access',
    ]);
  });

  it('reads nothing from the source when the grant is lost while the request is audited', async () => {
    const relay = new Relay();
    relay.onAudit = () => (relay.roles = ['viewer']);
    await expect(relay.confirm()).rejects.toBeInstanceOf(ForbiddenException);
    expect(relay.calls.filter((call) => call.startsWith('dispatch:'))).toEqual([]);
  });

  it('imports nothing when the source no longer holds the confirmed checkpoint', async () => {
    const relay = new Relay();
    relay.history.source.checkpoint = 'e'.repeat(64);
    await expect(relay.confirm()).rejects.toBeInstanceOf(ConflictException);
    expect(relay.calls.filter((call) => call.startsWith('dispatch:'))).toEqual(['dispatch:transferRead']);
    expect(relay.calls).not.toContain('audit:session.transfer.completed');
  });
});
