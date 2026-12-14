import { RemoteOverviewSchema, type RemoteOverview } from '@pi-kit/remote-protocol';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type { BackendClient } from './backend-client';
import { localEngineOf, OverviewThreadsSchema } from './backend-schemas';
import { ConnectorLog } from './connector-log';
import type { WorkspaceConnector } from './workspace';

export class HostOverview {
  static readonly intervalMs = 1500;
  static readonly timeoutMs = 3000;
  static readonly desktopChatTimeoutMs = 2000;
  static readonly titleLength = 120;
  static readonly projectLength = 100;
  private readonly log = new ConnectorLog('overview');
  private readonly desktopChatLog = new ConnectorLog('desktop chat');

  constructor(
    private readonly backend: BackendClient,
    private readonly canControl: boolean,
    private readonly managed: boolean,
    private readonly workspace?: WorkspaceConnector,
  ) {}

  async supportsDesktopChat(): Promise<boolean> {
    try {
      const supported = await this.backend.desktopChat(AbortSignal.timeout(HostOverview.desktopChatTimeoutMs));
      this.desktopChatLog.recovered();
      return supported;
    } catch (error) {
      this.desktopChatLog.recurring(error);
      return false;
    }
  }

  async read(desktopChat: boolean): Promise<RemoteOverview> {
    try {
      const listed = await this.backend.threads(OverviewThreadsSchema, AbortSignal.timeout(HostOverview.timeoutMs));
      const workspace = await this.workspace?.setup();
      const threads = listed.map((thread) => {
        const attention = thread.state?.dialog?.id ?? thread.updatedAt;
        return {
          id: thread.id,
          archived: !!thread.archived,
          title: (thread.title || 'Untitled thread').slice(0, HostOverview.titleLength),
          project:
            this.managed && thread.cwd
              ? basename(thread.cwd).replace(/[\\/]/g, '_').slice(0, HostOverview.projectLength) || undefined
              : undefined,
          activity: thread.waiting ? 'waiting' : thread.running ? 'running' : 'idle',
          attentionId:
            thread.waiting && attention !== undefined
              ? createHash('sha256').update(String(attention)).digest('hex')
              : undefined,
          localEngine: localEngineOf(thread.harness),
          cloudAcp:
            this.managed &&
            thread.cloudAcp &&
            thread.harness?.kind === 'acp' &&
            workspace?.acpAgents?.some(
              (a) => a.id === (thread.harness?.kind === 'acp' ? thread.harness.agentId : undefined),
            )
              ? true
              : undefined,
        };
      });
      const overview = RemoteOverviewSchema.parse({
        state: 'online',
        threads: threads.filter(({ archived }) => !archived),
        archivedThreads: threads.filter(({ archived }) => archived),
        canControl: this.canControl,
        canReportSessionActivity: this.managed ? true : undefined,
        canTransferSessions: this.managed && this.canControl ? true : undefined,
        canStreamChat: true,
        canUseDesktopChat: desktopChat ? true : undefined,
        canOpenWorkbench: this.managed && desktopChat ? true : undefined,
        canDeleteThreads: this.managed && desktopChat && this.canControl ? true : undefined,
        workspace,
      });
      this.log.recovered();
      return overview;
    } catch (error) {
      this.log.recurring(error);
      return { state: 'offline' };
    }
  }
}
