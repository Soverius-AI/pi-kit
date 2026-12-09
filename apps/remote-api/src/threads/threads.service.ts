import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { RemoteCommandResultSchema } from '@pi-kit/remote-protocol';
import type {
  RemoteActivityDays,
  RemoteChatUpdate,
  RemoteCommand,
  RemoteCommandResult,
  RemoteOverview,
  RemoteSessionActivityResult,
} from '@pi-kit/remote-protocol';
import { CloudProblem } from '../app/cloud-problem';
import { HostConnectionsService } from '../hosts/host-connections.service';
import type { CloudCredentials } from '../identity/cloud-credentials';
import { TeamPolicyService } from '../teams/team-policy.service';
import { UsageLedger } from '../usage/usage-ledger';
import { AuthorizedDispatch, TeamHostAccess } from './authorized-dispatch.service';
import { LiveGrantWatch } from './live-grant-watch.service';

@Injectable()
export class ThreadsService {
  private static readonly READS: RemoteCommand['type'][] = ['transcript', 'models', 'branches'];

  constructor(
    @Inject(AuthorizedDispatch) private readonly dispatch: AuthorizedDispatch,
    @Inject(LiveGrantWatch) private readonly watches: LiveGrantWatch,
    @Inject(HostConnectionsService) private readonly connections: HostConnectionsService,
    @Inject(TeamPolicyService) private readonly policies: TeamPolicyService,
    @Inject(UsageLedger) private readonly usage: UsageLedger,
  ) {}

  async open(
    id: string,
    auth: CloudCredentials,
    update: (overview: RemoteOverview) => void,
    revoked: () => void,
    signal: AbortSignal,
  ) {
    const open = await this.watch(id, auth, revoked, signal, (end) => this.connections.subscribe(id, update, end));
    return open ? this.connections.snapshot(id) : undefined;
  }

  async openChat(
    id: string,
    threadId: string,
    auth: CloudCredentials,
    update: (frame: RemoteChatUpdate) => void,
    end: () => void,
    signal: AbortSignal,
  ): Promise<boolean | undefined> {
    return this.watch(id, auth, end, signal, (close) => {
      const overview = this.connections.snapshot(id);
      if (overview.state === 'online' && !overview.canStreamChat)
        throw CloudProblem.notImplemented('thread.chat-stream-unsupported', 'This host uses transcript polling.');
      return this.connections.followChat(id, threadId, update, close);
    });
  }

  async command(
    id: string,
    auth: CloudCredentials,
    origin: string | undefined,
    command: RemoteCommand,
  ): Promise<RemoteCommandResult> {
    const mutating = !ThreadsService.READS.includes(command.type);
    const access = await this.dispatch.open(
      id,
      { ...auth, origin },
      { role: mutating ? 'operator' : 'viewer', write: true },
    );
    const overview = this.connections.snapshot(id);
    const refusal = this.unsupported(command, overview, mutating);
    if (refusal) return { status: 'rejected', message: refusal };
    const team = access instanceof TeamHostAccess ? access : undefined;
    const usesModels = command.type === 'models' || command.type === 'setModel';
    const policy =
      team && (command.type === 'prompt' || usesModels)
        ? await this.policies.get(team.teamId, undefined, command.type === 'prompt' ? id : undefined)
        : undefined;
    if (
      command.type === 'setModel' &&
      policy &&
      Object.keys(policy.keys).length &&
      !Object.hasOwn(policy.keys, command.provider) &&
      !(overview.state === 'online' && overview.workspace?.localProviders?.includes(command.provider))
    )
      return { status: 'rejected', message: 'This provider is unavailable under the team policy.' };
    const operation = `${id}/${command.threadId}/${'operationId' in command ? command.operationId : randomUUID()}`;
    const metered = team && (command.type === 'prompt' || command.type === 'answer') ? command : undefined;
    const project =
      overview.state === 'online'
        ? overview.threads.find((thread) => thread.id === command.threadId)?.project
        : undefined;
    return this.dispatch.run<RemoteCommandResult>(access, {
      audit: mutating
        ? {
            action: `thread.${command.type}.requested`,
            target: operation,
            result: (result) => ({
              action: `thread.${command.type}.${result.status === 'rejected' && result.delivery === 'unknown' ? 'unconfirmed' : result.status}`,
              target: operation,
            }),
          }
        : undefined,
      prepare:
        team && metered
          ? () =>
              this.usage.attributeInteractive({
                teamId: team.teamId,
                actor: team.actor,
                hostId: id,
                hostName: team.grant.name,
                project: project ?? 'Unknown project',
                threadId: metered.threadId,
                operationId: metered.operationId,
              })
          : undefined,
      send: async () => {
        const result = await this.connections.dispatch(id, command, policy, metered ? true : undefined);
        const parsed = RemoteCommandResultSchema.safeParse(result);
        return parsed.success
          ? parsed.data
          : { status: 'rejected', delivery: 'unknown', message: 'The host returned an unexpected response.' };
      },
    });
  }

  async sessionActivity(
    id: string,
    auth: CloudCredentials,
    days: RemoteActivityDays,
  ): Promise<RemoteSessionActivityResult> {
    const access = await this.dispatch.openTeamHost(id, auth, { role: 'viewer', write: false });
    const overview = this.connections.snapshot(id);
    if (overview.state !== 'online') return { status: 'offline' };
    if (!overview.canReportSessionActivity) return { status: 'unsupported' };
    const result = await this.dispatch.run(access, {
      send: () => this.connections.dispatch(id, { type: 'sessionActivity', days }),
    });
    return result.status === 'sessionActivity' ? result.report : { status: 'unavailable' };
  }

  private unsupported(command: RemoteCommand, overview: RemoteOverview, mutating: boolean): string | undefined {
    const online = overview.state === 'online' ? overview : undefined;
    if (mutating && online?.canControl === false) return 'Remote commands are disabled on this host.';
    const desktopChat =
      command.type === 'models' ||
      command.type === 'setModel' ||
      command.type === 'branches' ||
      command.type === 'switchBranch' ||
      (command.type === 'prompt' && !!(command.images || command.branchFrom));
    if (desktopChat && !online?.canUseDesktopChat) return 'Update the pi-kit connector to use these chat controls.';
    if (command.type === 'archive' && !online?.archivedThreads)
      return 'Update the pi-kit connector to manage archived sessions.';
    return undefined;
  }

  private async watch(
    id: string,
    auth: CloudCredentials,
    revoked: () => void,
    signal: AbortSignal,
    subscribe: (end: () => void) => (() => void) | undefined,
  ): Promise<true | undefined> {
    const access = await this.dispatch.open(id, auth, { role: 'viewer', write: false });
    const watch = await this.watches.open(access, signal, revoked);
    if (!watch) return undefined;
    try {
      const unsubscribe = subscribe(watch.end);
      if (!unsubscribe)
        throw CloudProblem.unavailable('thread.stream-unavailable', 'The host is offline or at its live viewer limit.');
      watch.onClose(unsubscribe);
      return true;
    } catch (error) {
      watch.close();
      throw error;
    }
  }
}
