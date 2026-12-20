import { ForbiddenException } from '@nestjs/common';
import type { RemoteOverview, RemoteTeamRole, WorkbenchReply } from '@pi-kit/remote-protocol';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { CloudConfig } from '../app/cloud-config';
import type { CloudDatabase } from '../database/cloud-database';
import type { HostConnectionsService } from '../hosts/host-connections.service';
import type { AccessSession, RemoteAccessService } from '../identity/access.service';
import type { RemoteOidcService } from '../identity/oidc.service';
import { RemotePrincipalService } from '../identity/remote-principal.service';
import type { TeamAccess } from '../teams/team-access.service';
import type { TeamAudit } from '../teams/team-audit.service';
import { TeamMembersService } from '../teams/team-members.service';
import type { TeamPolicyService } from '../teams/team-policy.service';
import type { UsageLedger } from '../usage/usage-ledger';
import { AuthorizedDispatch } from './authorized-dispatch.service';
import { LiveGrantWatch } from './live-grant-watch.service';
import { WorkbenchTickets } from './workbench-tickets';
import { WorkbenchService } from './workbench.service';

class Relay {
  static readonly origin = 'https://cloud.example.test';
  static readonly thread = 'thread-1';

  readonly host = randomUUID();
  readonly team = randomUUID();
  readonly run = randomUUID();
  readonly calls: string[] = [];
  readonly audited: { action: string; target: string }[] = [];
  readonly written: WorkbenchReply[] = [];
  readonly policies: unknown[] = [];
  readonly revoked = vi.fn();
  readonly cancel = vi.fn();
  readonly members = new TeamMembersService();
  readonly session: AccessSession = {
    mode: 'mobile',
    expiresAt: Date.now() + 60_000,
    revoked: new AbortController(),
    principal: { subject: 'member', personal: false, canAccessTeams: true, canCreateTeam: false },
  };
  canDelete: true | undefined = true;
  roles: RemoteTeamRole[] = ['operator'];
  onAudit: () => void = () => undefined;
  frames: (frame: WorkbenchReply) => void = () => undefined;
  readonly workbench: WorkbenchService;

  constructor() {
    const access = {
      hostAccess: async () => {
        this.calls.push('access');
        const role = this.roles.length > 1 ? this.roles.shift() : this.roles[0];
        return role ? { id: this.host, teamId: this.team, name: 'build-host', role } : undefined;
      },
    };
    const audit = {
      record: async (_team: string, _actor: string, action: string, target: string) => {
        this.calls.push(`audit:${action}`);
        this.audited.push({ action, target });
        this.onAudit();
      },
    };
    const connections = {
      snapshot: () =>
        ({
          state: 'online',
          canControl: true,
          canDeleteThreads: this.canDelete,
          canOpenWorkbench: true,
          threads: [{ id: Relay.thread, project: 'pi-kit' }],
        }) as unknown as RemoteOverview,
      openWorkbench: (
        _host: string,
        request: { method: string; path: string },
        _policy: unknown,
        write: (frame: WorkbenchReply) => void,
      ) => {
        this.calls.push(`open:${request.method} ${request.path}`);
        this.policies.push(_policy);
        this.frames = write;
        return this.cancel;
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
      connections as unknown as HostConnectionsService,
    );
    this.workbench = new WorkbenchService(
      {} as CloudConfig,
      dispatch,
      new LiveGrantWatch(this.members, dispatch),
      principal,
      connections as unknown as HostConnectionsService,
      {
        get: async () => {
          this.calls.push('policy');
          return { requiredSkills: [], keys: {} };
        },
      } as unknown as TeamPolicyService,
      new WorkbenchTickets(),
      {
        attributeInteractive: async () => {
          this.calls.push('usage');
        },
      } as unknown as UsageLedger,
    );
  }

  call(method: string, path: string, body?: unknown) {
    return this.workbench.open(
      this.host,
      { origin: Relay.origin },
      { method, path, body },
      new AbortController().signal,
      { write: (frame) => this.written.push(frame), revoked: this.revoked },
    );
  }

  start() {
    return this.call('POST', '/api/copilotkit/agent/pi/run', { threadId: Relay.thread, runId: this.run });
  }

  headers(status: number): WorkbenchReply {
    return { type: 'workbenchHeaders', id: randomUUID(), status, contentType: 'application/json' };
  }
}

describe('workbench requests', () => {
  it('audits a run before it reaches the computer and its outcome once the computer answers', async () => {
    const relay = new Relay();
    await relay.start();
    expect(relay.calls).toEqual([
      'access',
      'policy',
      'access',
      'audit:workbench.run.requested',
      'access',
      'usage',
      'access',
      'open:POST /api/copilotkit/agent/pi/run',
    ]);
    const target = `${relay.host}/${Relay.thread}/${relay.run}`;
    expect(relay.audited).toEqual([{ action: 'workbench.run.requested', target }]);
    relay.frames(relay.headers(200));
    relay.frames({ type: 'workbenchChunk', id: randomUUID(), data: 'e30=' });
    relay.frames({ type: 'workbenchEnd', id: randomUUID() });
    expect(relay.audited).toEqual([
      { action: 'workbench.run.requested', target },
      { action: 'workbench.run.accepted', target },
    ]);
    expect(relay.written.map(({ type }) => type)).toEqual(['workbenchHeaders', 'workbenchChunk', 'workbenchEnd']);
  });

  it.each([
    ['DELETE', '/api/threads/thread-1', { confirm: 'thread-1' }, 'workbench.thread.delete', 'thread-1'],
    ['PATCH', '/api/threads/thread-1', { title: 'Renamed' }, 'workbench.thread.update', 'thread-1'],
    ['POST', '/api/threads/thread-1/fork', {}, 'workbench.thread.fork', 'thread-1'],
    ['POST', '/api/threads/thread-1/queue/clear', {}, 'workbench.thread.queue.clear', 'thread-1'],
    ['POST', '/api/copilotkit/agent/pi/stop/run-7', {}, 'workbench.stop', 'run-7'],
  ])('audits %s %s as its own action', async (method, path, body, action, subject) => {
    const relay = new Relay();
    await relay.call(method, path, body);
    relay.frames(relay.headers(409));
    const target = `${relay.host}/${subject}`;
    expect(relay.audited).toEqual([
      { action: `${action}.requested`, target },
      { action: `${action}.rejected`, target },
    ]);
    expect(relay.calls.indexOf(`audit:${action}.requested`)).toBeLessThan(
      relay.calls.indexOf(`open:${method} ${path}`),
    );
  });

  it.each([
    ['/api/threads/thread-1/compact', true],
    ['/api/threads/thread-1/navigate', true],
    ['/api/threads/thread-1/fork', false],
    ['/api/threads/thread-1/seen', false],
  ])('sends the team policy with POST %s only when the call asks a model: %s', async (path, carried) => {
    const relay = new Relay();
    await relay.call('POST', path, {});
    expect(relay.policies).toEqual([carried ? { requiredSkills: [], keys: {} } : undefined]);
    expect(relay.calls.includes('policy')).toBe(carried);
    expect(relay.calls).not.toContain('usage');
  });

  it('audits a request the computer never answered as unconfirmed', async () => {
    const relay = new Relay();
    await relay.start();
    relay.frames({ type: 'workbenchEnd', id: randomUUID(), failed: true });
    expect(relay.audited.map(({ action }) => action)).toEqual(['workbench.run.requested', 'workbench.run.unconfirmed']);
  });

  it.each([
    ['POST', '/api/threads/thread-1/seen'],
    ['PUT', '/api/threads/thread-1/feedback'],
  ])('checks the grant for %s %s and leaves it out of the audit', async (method, path) => {
    {
      const relay = new Relay();
      await relay.call(method, path, {});
      relay.frames(relay.headers(200));
      expect(relay.audited).toEqual([]);
      expect(relay.calls.filter((call) => call.startsWith('open:'))).toHaveLength(1);
      const viewer = new Relay();
      viewer.roles = ['viewer'];
      await expect(viewer.call(method, path, {})).rejects.toBeInstanceOf(ForbiddenException);
      expect(viewer.calls.filter((call) => call.startsWith('open:'))).toEqual([]);
    }
  });

  it.each([
    ['POST', 'clone'],
    ['POST', 'compact'],
    ['POST', 'complete'],
    ['PATCH', 'model'],
    ['POST', 'navigate'],
    ['POST', 'queue/merge'],
    ['POST', 'queue/clear'],
  ])('audits %s /api/threads/thread-1/%s', async (method, operation) => {
    const relay = new Relay();
    await relay.call(method, `/api/threads/thread-1/${operation}`, {});
    expect(relay.audited).toEqual([
      { action: `workbench.thread.${operation.replace('/', '.')}.requested`, target: `${relay.host}/thread-1` },
    ]);
  });

  it('rejects deletion by viewers and on connectors without session deletion support', async () => {
    for (const role of ['operator', 'viewer'] as const) {
      const relay = new Relay();
      relay.roles = [role];
      if (role === 'operator') relay.canDelete = undefined;
      await expect(relay.call('DELETE', '/api/threads/thread-1', { confirm: 'thread-1' })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(relay.calls.some((call) => call.startsWith('open:'))).toBe(false);
    }
  });

  it('protects personal rooms from other members and audits owner actions without message content', async () => {
    const id = randomUUID();
    const path = '/api/rooms/' + id + '/messages';
    const body = { text: 'private', route: 'lead' };
    const relay = new Relay();
    for (const role of ['viewer', 'operator'] as const) {
      relay.roles = [role];
      await expect(relay.call('GET', '/api/rooms/directory')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(relay.call('POST', path, body)).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(relay.policies).toEqual([]);
    relay.roles = ['owner'];
    await relay.call('POST', path, body);
    relay.frames(relay.headers(201));
    expect(relay.policies).toEqual([{ requiredSkills: [], keys: {} }]);
    expect(relay.audited).toEqual(
      ['requested', 'accepted'].map((state) => ({
        action: 'workbench.room.messages.' + state,
        target: relay.host + '/' + id,
      })),
    );
  });

  it('leaves reads out of the audit', async () => {
    const relay = new Relay();
    relay.roles = ['viewer'];
    await relay.call('GET', '/api/threads');
    await relay.call('POST', '/api/copilotkit/agent/pi/connect', {});
    relay.frames(relay.headers(200));
    expect(relay.audited).toEqual([]);
    expect(relay.calls.filter((call) => call.startsWith('open:'))).toHaveLength(2);
  });

  it('sends nothing to the computer when the grant is lost while the request is audited', async () => {
    const relay = new Relay();
    relay.onAudit = () => (relay.roles = ['viewer']);
    await expect(relay.start()).rejects.toBeInstanceOf(ForbiddenException);
    expect(relay.calls.filter((call) => call.startsWith('open:'))).toEqual([]);
    expect(relay.calls).not.toContain('usage');
  });

  it('keeps the stream tied to the grant after it opened', async () => {
    const relay = new Relay();
    await relay.start();
    relay.members.changed(relay.team, 'member');
    expect(relay.revoked).toHaveBeenCalledTimes(1);
    expect(relay.cancel).toHaveBeenCalledTimes(1);
    relay.frames(relay.headers(200));
    expect(relay.written).toEqual([]);
    expect(relay.audited.map(({ action }) => action)).toEqual(['workbench.run.requested']);
  });
});
