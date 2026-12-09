import { ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { RemoteCommand, RemoteOverview, RemoteTeamRole } from '@pi-kit/remote-protocol';
import type { AccessSession, RemoteAccessService } from '../identity/access.service';
import type { RemoteOidcService } from '../identity/oidc.service';
import { TeamMembersService } from '../teams/team-members.service';
import type { TeamPolicyService } from '../teams/team-policy.service';
import type { TeamAccess } from '../teams/team-access.service';
import type { TeamAudit } from '../teams/team-audit.service';
import type { UsageLedger } from '../usage/usage-ledger';
import { RemotePrincipalService } from '../identity/remote-principal.service';
import type { CloudDatabase } from '../database/cloud-database';
import { AuthorizedDispatch } from './authorized-dispatch.service';
import { LiveGrantWatch } from './live-grant-watch.service';
import { ThreadsService } from './threads.service';
import { PERSONAL_HOST, type HostConnectionsService } from '../hosts/host-connections.service';

type Grant = { id: string; teamId: string; name: string; role: RemoteTeamRole };

class Relay {
  static readonly origin = 'https://cloud.example.test';
  static readonly subject = 'member';
  static readonly thread = 'thread-1';

  readonly host = randomUUID();
  readonly team = randomUUID();
  readonly calls: string[] = [];
  readonly members = new TeamMembersService();
  readonly unsubscribe = vi.fn();
  readonly session: AccessSession = {
    mode: 'mobile',
    expiresAt: Date.now() + 60_000,
    revoked: new AbortController(),
    principal: { subject: Relay.subject, personal: false, canAccessTeams: true, canCreateTeam: false },
  };
  grants: (Grant | undefined)[];
  overview = {
    state: 'online',
    canControl: true,
    canReportSessionActivity: true,
    threads: [{ id: Relay.thread, project: 'pi-kit' }],
  } as unknown as RemoteOverview;
  online = true;
  keys: Record<string, string> = {};
  onAudit: () => void = () => undefined;
  readonly threads: ThreadsService;

  constructor(role: RemoteTeamRole = 'operator') {
    this.grants = [this.grant(role)];
    const access = {
      hostAccess: async () => {
        this.calls.push('access');
        return this.grants.length > 1 ? this.grants.shift() : this.grants[0];
      },
    };
    const audit = {
      record: async (_team: string, _actor: string, action: string) => {
        this.calls.push(`audit:${action}`);
        this.onAudit();
      },
    };
    const sessions = {
      snapshot: () => this.overview,
      subscribe: () => (this.online ? this.unsubscribe : undefined),
      dispatch: async (_host: string, command: { type: string }) => {
        this.calls.push('dispatch');
        return command.type === 'sessionActivity'
          ? { status: 'sessionActivity', report: { status: 'unavailable' } }
          : { status: 'accepted' };
      },
    };
    const principal = new RemotePrincipalService(
      { session: () => this.session } as unknown as RemoteAccessService,
      { publicOrigin: Relay.origin } as unknown as RemoteOidcService,
      { enabled: true } as unknown as CloudDatabase,
    );
    const dispatch = new AuthorizedDispatch(
      principal,
      access as unknown as TeamAccess,
      audit as unknown as TeamAudit,
      sessions as unknown as HostConnectionsService,
    );
    this.threads = new ThreadsService(
      dispatch,
      new LiveGrantWatch(this.members, dispatch),
      sessions as unknown as HostConnectionsService,
      {
        get: async () => {
          this.calls.push('policy');
          return { requiredSkills: [], keys: this.keys };
        },
      } as unknown as TeamPolicyService,
      {
        attributeInteractive: async () => {
          this.calls.push('usage');
        },
      } as unknown as UsageLedger,
    );
  }

  grant(role: RemoteTeamRole): Grant {
    return { id: this.host, teamId: this.team, name: 'build-host', role };
  }

  paired(): this {
    this.session.mode = 'paired';
    this.session.principal = undefined;
    return this;
  }

  prompt(): RemoteCommand {
    return { type: 'prompt', threadId: Relay.thread, operationId: randomUUID(), text: 'run the tests' };
  }

  send(command: RemoteCommand = this.prompt(), host: string = this.host, origin?: string) {
    return this.threads.command(host, {}, origin, command);
  }

  open(revoked: () => void, signal = new AbortController().signal) {
    return this.threads.open(this.host, {}, () => undefined, revoked, signal);
  }
}

class KeyedRelay extends Relay {
  constructor(localProviders = ['llama-swap']) {
    super();
    this.keys = { anthropic: 'team-key' };
    this.overview = {
      state: 'online',
      canControl: true,
      canUseDesktopChat: true,
      threads: [{ id: Relay.thread, title: 'Thread', activity: 'idle' }],
      workspace: { projects: [], canConfigure: true, localProviders },
    };
  }

  setModel(provider: string) {
    return this.send({
      type: 'setModel',
      threadId: Relay.thread,
      operationId: randomUUID(),
      provider,
      modelId: 'model',
    });
  }
}

describe('ThreadsService.command', () => {
  it('rechecks the grant before the dispatch and again before returning the result', async () => {
    const relay = new Relay();
    await expect(relay.send()).resolves.toEqual({ status: 'accepted' });
    expect(relay.calls).toEqual([
      'access',
      'policy',
      'audit:thread.prompt.requested',
      'access',
      'usage',
      'access',
      'dispatch',
      'audit:thread.prompt.accepted',
      'access',
    ]);
  });

  it("refuses a viewer's mutating command before anything is recorded", async () => {
    const relay = new Relay('viewer');
    await expect(relay.send()).rejects.toBeInstanceOf(ForbiddenException);
    expect(relay.calls).toEqual(['access']);
  });

  it('lets a viewer read a transcript without an audit or usage record', async () => {
    const relay = new Relay('viewer');
    await expect(relay.send({ type: 'transcript', threadId: Relay.thread })).resolves.toEqual({ status: 'accepted' });
    expect(relay.calls).toEqual(['access', 'access', 'dispatch', 'access']);
  });

  it('does not dispatch when the grant is removed after the request was audited', async () => {
    const relay = new Relay();
    relay.grants = [relay.grant('operator'), undefined];
    await expect(relay.send()).rejects.toBeInstanceOf(ForbiddenException);
    expect(relay.calls).toEqual(['access', 'policy', 'audit:thread.prompt.requested', 'access']);
  });

  it('does not dispatch when the member is demoted to viewer while the command is in flight', async () => {
    const relay = new Relay();
    relay.grants = [relay.grant('operator'), relay.grant('viewer')];
    await expect(relay.send()).rejects.toBeInstanceOf(ForbiddenException);
    expect(relay.calls).not.toContain('dispatch');
  });

  it('withholds the result when the grant is removed during the dispatch', async () => {
    const relay = new Relay();
    relay.grants = [relay.grant('operator'), relay.grant('operator'), relay.grant('operator'), undefined];
    await expect(relay.send()).rejects.toBeInstanceOf(ForbiddenException);
    expect(relay.calls.slice(-3)).toEqual(['dispatch', 'audit:thread.prompt.accepted', 'access']);
  });

  it('does not dispatch for a session revoked while the command is in flight', async () => {
    const relay = new Relay();
    relay.onAudit = () => relay.session.revoked.abort();
    await expect(relay.send()).rejects.toBeInstanceOf(ForbiddenException);
    expect(relay.calls).not.toContain('dispatch');
  });

  it('does not dispatch for a session that expired while the command is in flight', async () => {
    const relay = new Relay();
    relay.onAudit = () => (relay.session.expiresAt = Date.now() - 1);
    await expect(relay.send()).rejects.toBeInstanceOf(ForbiddenException);
    expect(relay.calls).not.toContain('dispatch');
  });

  it('refuses a browser write from another origin', async () => {
    const relay = new Relay();
    relay.session.mode = 'browser';
    await expect(relay.send(relay.prompt(), relay.host, 'https://other.example.test')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(relay.calls).toEqual(['access']);
    await expect(relay.send(relay.prompt(), relay.host, Relay.origin)).resolves.toEqual({ status: 'accepted' });
  });

  it('hides a host that belongs to a team the member is not in', async () => {
    const relay = new Relay();
    relay.grants = [undefined];
    await expect(relay.send()).rejects.toBeInstanceOf(NotFoundException);
    expect(relay.calls).toEqual(['access']);
  });

  it('hides team hosts from a paired session', async () => {
    const relay = new Relay().paired();
    await expect(relay.send()).rejects.toBeInstanceOf(NotFoundException);
    expect(relay.calls).toEqual([]);
  });

  it('lets a paired session control the personal host without a team record when the connector allows control', async () => {
    const relay = new Relay().paired();
    await expect(relay.send(relay.prompt(), PERSONAL_HOST)).resolves.toEqual({ status: 'accepted' });
    expect(relay.calls).toEqual(['dispatch']);
  });

  it('rejects a paired session command when the connector runs without control', async () => {
    const relay = new Relay().paired();
    relay.overview = { ...relay.overview, canControl: false } as RemoteOverview;
    await expect(relay.send(relay.prompt(), PERSONAL_HOST)).resolves.toEqual({
      status: 'rejected',
      message: 'Remote commands are disabled on this host.',
    });
    expect(relay.calls).toEqual([]);
  });
});

describe('ThreadsService.command setModel under team keys', () => {
  it('dispatches a change to a provider the computer reports as local', async () => {
    const relay = new KeyedRelay();
    await expect(relay.setModel('llama-swap')).resolves.toEqual({ status: 'accepted' });
    expect(relay.calls).toContain('dispatch');
  });

  it('dispatches a change to a provider with a team key', async () => {
    const relay = new KeyedRelay();
    await expect(relay.setModel('anthropic')).resolves.toEqual({ status: 'accepted' });
    expect(relay.calls).toContain('dispatch');
  });

  it('rejects a provider that has no team key and is not local on that computer', async () => {
    const relay = new KeyedRelay();
    await expect(relay.setModel('openai')).resolves.toEqual({
      status: 'rejected',
      message: 'This provider is unavailable under the team policy.',
    });
    expect(relay.calls).not.toContain('dispatch');
  });

  it('rejects a local provider when the computer reports none, as it does once the team turned local models off', async () => {
    const relay = new KeyedRelay([]);
    await expect(relay.setModel('llama-swap')).resolves.toEqual({
      status: 'rejected',
      message: 'This provider is unavailable under the team policy.',
    });
    expect(relay.calls).not.toContain('dispatch');
  });

  it('leaves the choice to the computer when the team has no keys', async () => {
    const relay = new KeyedRelay([]);
    relay.keys = {};
    await expect(relay.setModel('llama-swap')).resolves.toEqual({ status: 'accepted' });
  });
});

describe('ThreadsService.open', () => {
  it("returns the snapshot and ends the stream when the member's grant changes", async () => {
    const relay = new Relay();
    const revoked = vi.fn();
    await expect(relay.open(revoked)).resolves.toBe(relay.overview);
    relay.members.changed(relay.team, 'someone-else');
    relay.members.changed(randomUUID(), Relay.subject);
    expect(revoked).not.toHaveBeenCalled();
    relay.members.changed(relay.team, Relay.subject);
    expect(revoked).toHaveBeenCalledOnce();
    expect(relay.unsubscribe).toHaveBeenCalledOnce();
  });

  it('ends the stream on a change that covers the whole team', async () => {
    const relay = new Relay();
    const revoked = vi.fn();
    await relay.open(revoked);
    relay.members.changed(relay.team);
    expect(revoked).toHaveBeenCalledOnce();
  });

  it('ends the stream when the session is revoked', async () => {
    const relay = new Relay();
    const revoked = vi.fn();
    await relay.open(revoked);
    relay.session.revoked.abort();
    expect(revoked).toHaveBeenCalledOnce();
    expect(relay.unsubscribe).toHaveBeenCalledOnce();
  });

  it('closes quietly when the client goes away', async () => {
    const relay = new Relay();
    const revoked = vi.fn();
    const client = new AbortController();
    await relay.open(revoked, client.signal);
    client.abort();
    expect(relay.unsubscribe).toHaveBeenCalledOnce();
    expect(revoked).not.toHaveBeenCalled();
  });

  it('refuses the stream when the grant is gone at the recheck', async () => {
    const relay = new Relay();
    relay.grants = [relay.grant('viewer'), undefined];
    await expect(relay.open(vi.fn())).rejects.toBeInstanceOf(ForbiddenException);
    expect(relay.unsubscribe).not.toHaveBeenCalled();
  });

  it('reports a host that is offline or at its viewer limit', async () => {
    const relay = new Relay();
    relay.online = false;
    await expect(relay.open(vi.fn())).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});

describe('ThreadsService.sessionActivity', () => {
  it('is not offered to a paired session on the personal host', async () => {
    const relay = new Relay().paired();
    await expect(relay.threads.sessionActivity(PERSONAL_HOST, {}, 7)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rechecks the grant before and after asking the host', async () => {
    const relay = new Relay('viewer');
    await expect(relay.threads.sessionActivity(relay.host, {}, 7)).resolves.toEqual({ status: 'unavailable' });
    expect(relay.calls).toEqual(['access', 'access', 'dispatch', 'access']);
  });

  it('withholds the report when the grant is removed while the host answers', async () => {
    const relay = new Relay('viewer');
    relay.grants = [relay.grant('viewer'), relay.grant('viewer'), undefined];
    await expect(relay.threads.sessionActivity(relay.host, {}, 7)).rejects.toBeInstanceOf(ForbiddenException);
    expect(relay.calls).toContain('dispatch');
  });
});
