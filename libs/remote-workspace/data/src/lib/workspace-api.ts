import { CloudHttp, CloudProblem } from '@pi-kit/remote-cloud-http';
import {
  REMOTE_CHAT_MAX_BYTES,
  RemoteCommandResultSchema,
  RemoteChatUpdateSchema,
  RemoteOverviewSchema,
  type RemoteChatUpdate,
  type RemoteCommand,
  type RemoteCommandResult,
  type RemoteOverview,
} from '@pi-kit/remote-protocol';

export type WorkspaceAccess = { origin: string; session: { expiresAt: number; token?: string } };

export class WorkspaceRequestError extends CloudProblem {
  constructor(readonly status: number) {
    super({
      key:
        status === 401
          ? 'cloud.workspace.problems.sessionExpired'
          : status === 403 || status === 404
            ? 'cloud.workspace.problems.accessChanged'
            : 'cloud.workspace.problems.hostUnreachable',
    });
  }
}

export class WorkspaceFrameError extends CloudProblem {
  constructor() {
    super({ key: 'cloud.workspace.problems.unreadable' });
  }
}

export class WorkspaceApi {
  private static readonly commandTimeoutMs = 15_000;

  static watchOverview(
    access: WorkspaceAccess,
    host: string,
    signal: AbortSignal,
    receive: (overview: RemoteOverview) => void,
  ): Promise<void> {
    return WorkspaceApi.watchFrames(access, host, 'overview', signal, (line) =>
      receive(WorkspaceApi.frame(RemoteOverviewSchema, line)),
    );
  }

  static watchChat(
    access: WorkspaceAccess,
    host: string,
    thread: string,
    signal: AbortSignal,
    receive: (frame: RemoteChatUpdate) => void,
  ): Promise<void> {
    return WorkspaceApi.watchFrames(access, host, `chat/${encodeURIComponent(thread)}`, signal, (line) =>
      receive(WorkspaceApi.frame(RemoteChatUpdateSchema, line)),
    );
  }

  static async sendCommand(
    access: WorkspaceAccess,
    host: string,
    command: RemoteCommand,
    signal: AbortSignal,
  ): Promise<RemoteCommandResult> {
    const auth = WorkspaceApi.credentials(access);
    const response = await fetch(`${access.origin}/api/remote/hosts/${encodeURIComponent(host)}/command`, {
      ...auth,
      method: 'POST',
      headers: { ...auth.headers, 'Content-Type': 'application/json' },
      signal: CloudHttp.signal(WorkspaceApi.commandTimeoutMs, signal),
      redirect: 'error',
      body: JSON.stringify(command),
    });
    if (!response.ok) throw new WorkspaceRequestError(response.status);
    return RemoteCommandResultSchema.parse(await response.json());
  }

  private static async watchFrames(
    access: WorkspaceAccess,
    host: string,
    route: string,
    signal: AbortSignal,
    receive: (line: string) => void,
  ): Promise<void> {
    const response = await fetch(`${access.origin}/api/remote/hosts/${encodeURIComponent(host)}/${route}`, {
      ...WorkspaceApi.credentials(access),
      signal,
      redirect: 'error',
    });
    if (!response.ok) throw new WorkspaceRequestError(response.status);
    if (!response.body) throw new Error('Stream unavailable.');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done || signal.aborted) break;
        pending += decoder.decode(value, { stream: true });
        let end = pending.indexOf('\n');
        while (end >= 0) {
          if (end > REMOTE_CHAT_MAX_BYTES) throw new WorkspaceFrameError();
          const line = pending.slice(0, end);
          pending = pending.slice(end + 1);
          if (line) receive(line);
          end = pending.indexOf('\n');
        }
        if (pending.length > REMOTE_CHAT_MAX_BYTES) throw new WorkspaceFrameError();
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  private static frame<T>(schema: { parse(value: unknown): T }, line: string): T {
    try {
      return schema.parse(JSON.parse(line));
    } catch {
      throw new WorkspaceFrameError();
    }
  }

  private static credentials(access: WorkspaceAccess): {
    headers: Record<string, string>;
    credentials: RequestCredentials;
  } {
    const { token } = access.session;
    return { headers: token ? { Authorization: `Bearer ${token}` } : {}, credentials: token ? 'omit' : 'same-origin' };
  }
}
