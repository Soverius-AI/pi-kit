import { Inject, Injectable } from '@nestjs/common';
import { workbenchRoute } from '@pi-kit/protocol';
import {
  RemoteThreadIdSchema,
  WorkbenchRequestSchema,
  WorkbenchRunSchema,
  type WorkbenchReply,
} from '@pi-kit/remote-protocol';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { CloudConfig } from '../app/cloud-config';
import { CloudProblem } from '../app/cloud-problem';
import { HostConnectionsService } from '../hosts/host-connections.service';
import { BrowserCookies } from '../identity/browser-session';
import type { CloudCredentials } from '../identity/cloud-credentials';
import { RemotePrincipalService } from '../identity/remote-principal.service';
import { TeamPolicyService } from '../teams/team-policy.service';
import { UsageLedger } from '../usage/usage-ledger';
import { AuthorizedDispatch, type AuditMark } from './authorized-dispatch.service';
import { LiveGrantWatch } from './live-grant-watch.service';
import { WorkbenchTickets } from './workbench-tickets';

export type WorkbenchCall = { method: string; path: string; body: unknown };
export type WorkbenchSink = { write: (frame: WorkbenchReply) => void; revoked: () => void };

@Injectable()
export class WorkbenchService {
  static readonly ASSETS = '/workbench-assets/';
  private static readonly UNAUDITED = ['seen', 'feedback'];

  constructor(
    @Inject(CloudConfig) private readonly config: CloudConfig,
    @Inject(AuthorizedDispatch) private readonly dispatch: AuthorizedDispatch,
    @Inject(LiveGrantWatch) private readonly watches: LiveGrantWatch,
    @Inject(RemotePrincipalService) private readonly principal: RemotePrincipalService,
    @Inject(HostConnectionsService) private readonly connections: HostConnectionsService,
    @Inject(TeamPolicyService) private readonly policies: TeamPolicyService,
    @Inject(WorkbenchTickets) private readonly tickets: WorkbenchTickets,
    @Inject(UsageLedger) private readonly usage: UsageLedger,
  ) {}

  async ticket(host: string, auth: CloudCredentials): Promise<{ token: string }> {
    const { access } = await this.authorize(host, auth);
    if (access.session.mode !== 'mobile' || !auth.authorization?.startsWith('Bearer '))
      throw CloudProblem.forbidden('thread.workbench-mobile-only');
    return { token: this.tickets.issue(host, access.session) };
  }

  exchange(host: string, auth: CloudCredentials): string | undefined {
    const ticket = /^Workbench ([A-Za-z0-9_-]{43})$/.exec(auth.authorization ?? '')?.[1];
    if (!ticket) return undefined;
    const key = this.tickets.exchange(host, ticket);
    if (!key) throw CloudProblem.forbidden('thread.workbench-ticket-invalid', 'Open pi-kit again from the mobile app.');
    return key;
  }

  async page(host: string, auth: CloudCredentials, thread: unknown): Promise<string> {
    const { access } = await this.authorize(host, auth);
    if (!RemoteThreadIdSchema.optional().safeParse(thread).success)
      throw CloudProblem.badRequest('thread.workbench-thread-invalid', 'Invalid session.');
    const index = await readFile(resolve(this.config.workbenchDirectory, 'index.html'), 'utf8').catch(() => undefined);
    if (!index)
      throw CloudProblem.unavailable(
        'thread.workbench-missing',
        'The pi-kit workbench has not been installed on this relay.',
      );
    // A mobile workbench ticket is valid for one host only.
    const directory = access.session.mode === 'browser' ? '<meta name="pi-kit-cloud-directory" content="account">' : '';
    // A room may contain the owner's private assistant, mailbox and pending approvals.
    const rooms = access.grant.role === 'owner' ? '<meta name="pi-kit-cloud-rooms" content="owner">' : '';
    const meta = `<meta name="pi-kit-connection" content="device"><meta name="pi-kit-cloud-host" content="${host}">${directory}${rooms}`;
    return index
      .replace(/<base\s+href="[^"]*"\s*\/?\s*>/, `<base href="${WorkbenchService.ASSETS}">`)
      .replace('<head>', '<head>' + meta);
  }

  async open(
    host: string,
    auth: CloudCredentials,
    call: WorkbenchCall,
    client: AbortSignal,
    sink: WorkbenchSink,
  ): Promise<void> {
    const route = workbenchRoute(call.method, call.path, call.body);
    if (!route) throw CloudProblem.notFound('thread.workbench-route-unknown');
    const { access, overview } = await this.authorize(host, auth);
    if (call.method !== 'GET' && (!auth.origin || auth.origin !== this.principal.publicOrigin))
      throw CloudProblem.forbidden('identity.origin-mismatch');
    if (call.method === 'DELETE' && !overview.canDeleteThreads) throw CloudProblem.forbidden('thread.not-permitted');
    if (!route.readOnly && !overview.canControl) throw CloudProblem.forbidden('thread.not-permitted');
    this.dispatch.authorize(access, { role: route.room ? 'owner' : route.readOnly ? 'viewer' : 'operator' });
    const parsed = WorkbenchRequestSchema.omit({ id: true }).safeParse({
      type: 'workbench',
      method: call.method,
      path: call.path,
      body: call.method === 'GET' ? undefined : call.body,
    });
    if (!parsed.success)
      throw CloudProblem.badRequest('thread.workbench-request-invalid', 'Invalid workbench request.');
    const policy = route.policy ? await this.policies.get(access.teamId, undefined, host) : undefined;
    const run = route.run ? WorkbenchRunSchema.safeParse(parsed.data.body) : undefined;
    if (run && !run.success) throw CloudProblem.badRequest('thread.workbench-run-invalid', 'Invalid pi-kit run.');
    const watch = await this.watches.open(access, client, sink.revoked);
    if (!watch) return;
    const mark = route.readOnly ? undefined : this.mark(host, parsed.data.path, call.method, run?.data);
    try {
      const cancel = await this.dispatch.stream(access, {
        audit: mark && { action: `${mark.action}.requested`, target: mark.target },
        prepare: run?.success
          ? () =>
              this.usage.attributeInteractive({
                teamId: access.teamId,
                actor: access.actor,
                hostId: host,
                hostName: access.grant.name,
                project:
                  overview.threads.find((thread) => thread.id === run.data.threadId)?.project ?? 'Unknown project',
                threadId: run.data.threadId,
                operationId: run.data.runId,
              })
          : undefined,
        open: (settle) => {
          if (watch.closed) return undefined;
          let settled = false;
          return this.connections.openWorkbench(host, parsed.data, policy, (frame) => {
            if (watch.closed) return;
            if (mark && !settled && frame.type !== 'workbenchChunk') {
              settled = true;
              settle({ action: `${mark.action}.${this.outcome(frame)}`, target: mark.target });
            }
            if (frame.type === 'workbenchEnd') watch.close();
            sink.write(frame);
          });
        },
      });
      if (watch.closed) return;
      if (!cancel) throw CloudProblem.unavailable('host.busy', 'The host is offline or busy.');
      watch.onClose(cancel);
    } catch (error) {
      const answered = watch.closed;
      watch.close();
      if (!answered) throw error;
    }
  }

  private mark(
    host: string,
    address: string,
    method: string,
    run?: { threadId: string; runId: string },
  ): AuditMark | undefined {
    if (run) return { action: 'workbench.run', target: `${host}/${run.threadId}/${run.runId}` };
    const segments = address.split('?')[0].split('/');
    if (segments[2] === 'rooms') {
      const room = segments[3];
      const operation = segments[4] ?? (room ? 'update' : 'create');
      return { action: 'workbench.room.' + operation, target: room ? host + '/' + room : host };
    }
    if (segments[2] !== 'threads') return { action: 'workbench.stop', target: `${host}/${segments.at(-1)}` };
    const operation = segments.length > 4 ? segments.slice(4) : [method === 'DELETE' ? 'delete' : 'update'];
    if (WorkbenchService.UNAUDITED.includes(operation[0])) return undefined;
    return { action: ['workbench.thread', ...operation].join('.'), target: `${host}/${segments[3]}` };
  }

  private outcome(frame: WorkbenchReply): 'accepted' | 'rejected' | 'unconfirmed' {
    if (frame.type !== 'workbenchHeaders') return 'unconfirmed';
    return frame.status < 400 ? 'accepted' : 'rejected';
  }

  private async authorize(host: string, auth: CloudCredentials) {
    const mobile = this.tickets.session(host, BrowserCookies.read(auth.cookies, WorkbenchTickets.COOKIE));
    const access = await this.dispatch.openTeamHost(
      host,
      auth,
      { role: 'viewer', write: false },
      mobile?.principal ? mobile : undefined,
    );
    const overview = this.connections.snapshot(host);
    if (overview.state !== 'online' || !overview.canOpenWorkbench)
      throw CloudProblem.unavailable(
        'host.workbench-unsupported',
        'Connect a workspace with the current pi-kit workbench.',
      );
    return { access, overview };
  }
}
