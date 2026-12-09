import { writeFileSync } from 'node:fs';
import {
  RemoteWorkspaceResultSchema,
  RemoteWorkspaceSettingsReplySchema,
  REMOTE_WORKSPACE_TIMEOUT_MS,
  type RemoteWorkspaceSettingsCommand,
  WorkspaceCloneReplySchema,
  type RemoteHostResult,
  type RemoteTeamPolicy,
  type RemoteWorkspaceCommand,
  type WorkspaceCloneCommand,
} from '@pi-kit/remote-protocol';
import type { BackendClient } from './backend-client';
import { BackendFailureSchema } from './backend-schemas';
import { ConnectorLog } from './connector-log';

export class WorkspaceConnector {
  static readonly setupTimeoutMs = 2500;
  static readonly timeoutMs = 10_000;
  static readonly modelTimeoutMs = REMOTE_WORKSPACE_TIMEOUT_MS - 4_000;
  private readonly setupLog = new ConnectorLog('workspace setup');
  private readonly log = new ConnectorLog('workspace');

  constructor(
    private readonly backend: BackendClient,
    private readonly statusFile?: string,
  ) {}

  async setup() {
    try {
      const setup = await this.backend.workspaceSetup(AbortSignal.timeout(WorkspaceConnector.setupTimeoutMs));
      this.setupLog.recovered();
      return setup;
    } catch (error) {
      this.setupLog.recurring(error);
      return undefined;
    }
  }

  connection(connected: boolean): void {
    if (this.statusFile) writeFileSync(this.statusFile, connected ? 'connected' : 'disconnected');
  }

  async execute(
    command: RemoteWorkspaceCommand | WorkspaceCloneCommand | RemoteWorkspaceSettingsCommand,
    policy?: RemoteTeamPolicy,
  ): Promise<RemoteHostResult> {
    try {
      const needsModel = ['workspaceCheck', 'workspaceCreate', 'workspaceSettings'].includes(command.type);
      const reply = await this.backend.workspace(
        command,
        policy,
        AbortSignal.timeout(needsModel ? WorkspaceConnector.modelTimeoutMs : WorkspaceConnector.timeoutMs),
      );
      if (reply.ok)
        return RemoteWorkspaceResultSchema.or(WorkspaceCloneReplySchema)
          .or(RemoteWorkspaceSettingsReplySchema)
          .parse(reply.data);
      const failure = BackendFailureSchema.safeParse(reply.data);
      if ([404, 409].includes(reply.status) && failure.success)
        return { status: 'rejected', message: failure.data.message };
    } catch (error) {
      this.log.problem(error);
      return { status: 'rejected', delivery: 'unknown', message: 'The workspace did not confirm the request.' };
    }
    return { status: 'rejected', message: 'Workspace session setup is unavailable on this host.' };
  }
}
