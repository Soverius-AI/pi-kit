import { RemoteOverviewSchema, type RemoteOverview } from '@pi-kit/remote-protocol';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type { BackendClient } from './backend-client';
import { OverviewThreadsSchema } from './backend-schemas';
import { ConnectorLog } from './connector-log';
import type { WorkspaceConnector } from './workspace';

export class HostOverview {
  static readonly intervalMs = 1500;
  static readonly timeoutMs = 3000;
  static readonly desktopChatTimeoutMs = 2000;
  static readonly maxThreads = 100;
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
        };
      });
      // The same bounded overview drives mobile push. Keep older approvals ahead of recent idle threads.
      const active = threads.filter(({ archived }) => !archived);
      if (active.length > HostOverview.maxThreads)
        active.sort((a, b) => Number(b.activity === 'waiting') - Number(a.activity === 'waiting'));
      const overview = RemoteOverviewSchema.parse({
        state: 'online',
        threads: active.slice(0, HostOverview.maxThreads),
        archivedThreads: threads.filter(({ archived }) => archived).slice(0, HostOverview.maxThreads),
        canControl: this.canControl,
        canReportSessionActivity: this.managed ? true : undefined,
        canTransferSessions: this.managed && this.canControl ? true : undefined,
        canStreamChat: true,
        canUseDesktopChat: desktopChat ? true : undefined,
        canOpenWorkbench: this.managed && desktopChat ? true : undefined,
        workspace: await this.workspace?.setup(),
      });
      this.log.recovered();
      return overview;
    } catch (error) {
      this.log.recurring(error);
      return { state: 'offline' };
    }
  }
}
