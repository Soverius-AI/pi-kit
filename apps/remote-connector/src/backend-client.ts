import type { RunAgentInput } from '@ag-ui/core';
import {
  cloudHostPolicyApply,
  cloudModelsChatSupport,
  cloudModelsModels,
  cloudWorkspaceConfigure,
  cloudWorkspaceExecute,
  cloudWorkspaceSetup,
  sessionModels,
  sessionSetModel,
  sessionTransferExecute,
  threadsGet,
  threadsList,
  threadsPatch,
  treeGet,
  treeNavigate,
} from '@pi-kit/api/generated';
import {
  WORKBENCH_CONNECT,
  REPLAY_CURSOR_METADATA,
  REPLAY_CURSOR_HEADER,
  workbenchCursor,
  THREAD_HYDRATION_HEADER,
  ModelListSchema,
  SessionTreeSchema,
  ThreadsEventSchema,
  type ModelList,
  type SessionTree,
  type ThreadsEvent,
} from '@pi-kit/protocol';
import {
  CLOUD_CHAT_REPLAY_HEADER,
  CloudChatSupportSchema,
  CloudHostPolicyAppliedSchema,
  RemoteWorkspaceSetupSchema,
  type CloudHostPolicyApplied,
  type CloudHostPolicyPush,
  type RemoteCommand,
  type RemoteTeamPolicy,
  type RemoteTransferCommand,
  type RemoteWorkspaceCommand,
  type RemoteWorkspaceSettingsCommand,
  type WorkspaceCloneCommand,
} from '@pi-kit/remote-protocol';
import { z } from 'zod';
import {
  BackendEventSchema,
  BackendFailureSchema,
  BackendThreadSchema,
  type BackendEvent,
  type BackendThread,
} from './backend-schemas';
import { HostRefusal, OversizedEvent } from './host-refusal';

const Navigation = z.object({ cancelled: z.boolean() });

export interface BackendReply {
  ok: boolean;
  status: number;
  data: unknown;
}

interface BackendCall {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  keyed?: boolean;
}

interface BackendAnswer {
  data?: unknown;
  error?: unknown;
  response?: Response;
}

export class BackendClient {
  static readonly commandTimeoutMs = 9000;
  static readonly maxEventLength = 10 * 1024 * 1024;
  private static readonly json = { 'Content-Type': 'application/json' };
  private static readonly events = { Accept: 'text/event-stream' };
  private static readonly stream = { ...BackendClient.json, ...BackendClient.events };
  private static readonly hydration = {
    ...BackendClient.stream,
    [THREAD_HYDRATION_HEADER]: '1',
    [CLOUD_CHAT_REPLAY_HEADER]: '1',
  };

  constructor(
    private readonly port: number,
    private readonly token: string,
    private readonly connectorKey?: string,
  ) {}

  static runInput(threadId: string, runId: string): RunAgentInput {
    return { threadId, runId, state: {}, tools: [], context: [], forwardedProps: {}, messages: [] };
  }

  get enrolled(): boolean {
    return !!this.connectorKey;
  }

  async thread(threadId: string, signal: AbortSignal): Promise<BackendThread> {
    return BackendThreadSchema.parse(await this.command(threadsGet({ ...this.call(signal), path: { id: threadId } })));
  }

  async threadExists(threadId: string, signal: AbortSignal): Promise<boolean> {
    return (await this.reply(threadsGet({ ...this.call(signal), path: { id: threadId } }))).ok;
  }

  async threads<T>(schema: z.ZodType<T>, signal: AbortSignal): Promise<T> {
    const reply = await this.reply(threadsList({ ...this.call(signal), query: { archived: '1' } }));
    if (!reply.ok) throw new Error(`The host answered the thread list with status ${reply.status}.`);
    return schema.parse(reply.data);
  }

  async *threadEvents(signal: AbortSignal): AsyncGenerator<ThreadsEvent> {
    const response = await this.open('threads/events', signal);
    for await (const line of this.lines(response)) yield ThreadsEventSchema.parse(JSON.parse(line));
  }

  async connect(threadId: string, signal: AbortSignal, visit: (event: BackendEvent) => boolean): Promise<void> {
    const response = await this.open('copilotkit/agent/pi/connect', signal, {
      headers: BackendClient.hydration,
      body: BackendClient.runInput(threadId, crypto.randomUUID()),
    });
    await this.events(response, visit);
  }

  async run(input: unknown, signal: AbortSignal, visit: (event: BackendEvent) => boolean): Promise<void> {
    const response = await this.open('copilotkit/agent/pi/run', signal, {
      headers: BackendClient.stream,
      body: input,
      keyed: true,
    });
    await this.events(response, visit);
  }

  async stop(threadId: string, runId: string | undefined, signal: AbortSignal): Promise<void> {
    const response = await this.open(`copilotkit/agent/pi/stop/${encodeURIComponent(threadId)}`, signal, {
      headers: BackendClient.stream,
      body: { runId },
    });
    await response.body?.cancel();
  }

  async models(threadId: string, signal: AbortSignal): Promise<ModelList> {
    return ModelListSchema.parse(
      await this.command(sessionModels({ ...this.call(signal), query: { thread: threadId } })),
    );
  }

  async cloudModels(
    policy: RemoteTeamPolicy,
    command: Extract<RemoteCommand, { type: 'models' | 'setModel' }>,
    signal: AbortSignal,
  ): Promise<ModelList> {
    return ModelListSchema.parse(
      await this.command(
        cloudModelsModels({ ...this.call(signal), headers: BackendClient.events, body: { policy, command } }),
      ),
    );
  }

  async setModel(threadId: string, provider: string, modelId: string, signal: AbortSignal): Promise<void> {
    await this.command(
      sessionSetModel({
        ...this.call(signal),
        headers: BackendClient.events,
        path: { id: threadId },
        body: { provider, modelId },
      }),
    );
  }

  async tree(threadId: string, signal: AbortSignal): Promise<SessionTree> {
    return SessionTreeSchema.parse(await this.command(treeGet({ ...this.call(signal), path: { id: threadId } })));
  }

  async navigate(threadId: string, targetId: string, signal: AbortSignal): Promise<boolean> {
    return Navigation.parse(
      await this.command(
        treeNavigate({
          ...this.call(signal),
          headers: BackendClient.events,
          path: { id: threadId },
          body: { targetId },
        }),
      ),
    ).cancelled;
  }

  async setArchived(threadId: string, archived: boolean, signal: AbortSignal): Promise<void> {
    await this.command(
      threadsPatch({
        ...this.call(signal),
        headers: BackendClient.events,
        path: { id: threadId },
        body: { archived },
      }),
    );
  }

  async desktopChat(signal: AbortSignal): Promise<boolean> {
    const reply = await this.reply(cloudModelsChatSupport(this.call(signal)));
    return reply.ok && CloudChatSupportSchema.safeParse(reply.data).success;
  }

  async workspaceSetup(signal: AbortSignal): Promise<z.infer<typeof RemoteWorkspaceSetupSchema> | undefined> {
    const reply = await this.reply(cloudWorkspaceSetup({ ...this.call(signal), fetch: BackendClient.typedRead }));
    return reply.ok ? RemoteWorkspaceSetupSchema.parse(reply.data) : undefined;
  }

  workspace(
    command: RemoteWorkspaceCommand | WorkspaceCloneCommand | RemoteWorkspaceSettingsCommand,
    policy: RemoteTeamPolicy | undefined,
    signal: AbortSignal,
  ): Promise<BackendReply> {
    return this.reply(
      command.type === 'workspaceSettings'
        ? cloudWorkspaceConfigure({ ...this.call(signal), body: { command, policy } })
        : cloudWorkspaceExecute({ ...this.call(signal), body: { command, policy } }),
    );
  }

  sessionTransfer(command: RemoteTransferCommand, signal: AbortSignal): Promise<BackendReply> {
    return this.reply(sessionTransferExecute({ ...this.call(signal), body: command }));
  }

  async applyHostPolicy(policy: CloudHostPolicyPush, signal: AbortSignal): Promise<CloudHostPolicyApplied> {
    const reply = await this.reply(cloudHostPolicyApply({ ...this.call(signal), body: policy }));
    if (!reply.ok) throw new Error(`The host did not accept the team policy (${reply.status}).`);
    return CloudHostPolicyAppliedSchema.parse(reply.data);
  }

  forward(method: string, path: string, body: unknown, keyed: boolean, signal: AbortSignal): Promise<Response> {
    const connect = path === WORKBENCH_CONNECT;
    let cursor: string | undefined;
    if (connect && body && typeof body === 'object' && REPLAY_CURSOR_METADATA in body) {
      const { [REPLAY_CURSOR_METADATA]: value, ...input } = body;
      cursor = workbenchCursor(value);
      body = input;
    }
    return this.request(path, signal, {
      method,
      // The embedded renderer expects the same snapshot as desktop, including A2UI activity messages.
      headers: connect
        ? {
            ...BackendClient.json,
            [THREAD_HYDRATION_HEADER]: '1',
            ...(cursor ? { [REPLAY_CURSOR_HEADER]: cursor } : {}),
          }
        : BackendClient.json,
      body: method === 'GET' ? undefined : body,
      keyed,
    });
  }

  private request(path: string, signal: AbortSignal, options: BackendCall = {}): Promise<Response> {
    return fetch(`http://127.0.0.1:${this.port}${path}`, {
      method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(options.keyed && this.connectorKey ? { 'x-pi-kit-connector': this.connectorKey } : {}),
        ...options.headers,
        'x-pi-kit-relayed': '1',
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      redirect: 'error',
      signal,
    });
  }

  private static typedRead(this: void, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const request = new Request(input, init);
    request.headers.set('x-pi-kit-relayed', '1');
    request.headers.set('Content-Type', 'application/json');
    return fetch(request);
  }

  private static refusal(status: number, failure: unknown): HostRefusal {
    if (status === 403) {
      const code = BackendFailureSchema.safeParse(failure).data?.code;
      return code === 'host.run-policy-refused'
        ? new HostRefusal('Managed team policy has not been enabled on the host.', false, code)
        : new HostRefusal('The host rejected the command.');
    }
    if (status === 404) return new HostRefusal('The thread no longer exists on this host.');
    return new HostRefusal('The host rejected the command.', status >= 500);
  }

  private call(signal: AbortSignal) {
    return {
      baseUrl: `http://127.0.0.1:${this.port}`,
      auth: (scheme: { type: 'apiKey' | 'http' }) => (scheme.type === 'apiKey' ? this.connectorKey : this.token),
      parseAs: 'json' as const,
      redirect: 'error' as const,
      signal,
    };
  }

  private async reply(call: Promise<BackendAnswer>): Promise<BackendReply> {
    const { data, error, response } = await call;
    if (!response || (response.ok && error !== undefined)) throw error;
    return { ok: response.ok, status: response.status, data: response.ok ? data : error };
  }

  private async command(call: Promise<BackendAnswer>): Promise<unknown> {
    const reply = await this.reply(call);
    if (reply.ok) return reply.data;
    throw BackendClient.refusal(reply.status, reply.data);
  }

  private async open(path: string, signal: AbortSignal, options?: BackendCall): Promise<Response> {
    const response = await this.request(`/api/${path}`, signal, options);
    if (response.ok) return response;
    if (response.status === 403)
      throw BackendClient.refusal(response.status, await response.json().catch(() => undefined));
    await response.body?.cancel();
    throw BackendClient.refusal(response.status, undefined);
  }

  private async *lines(response: Response): AsyncGenerator<string> {
    const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
    if (!reader) throw new HostRefusal('The host returned no event stream.');
    let buffer = '';
    try {
      for (;;) {
        const row = await reader.read();
        if (row.done) break;
        buffer += row.value;
        let end = buffer.indexOf('\n');
        while (end >= 0) {
          if (end > BackendClient.maxEventLength) throw new OversizedEvent();
          const line = buffer.slice(0, end).trimEnd();
          buffer = buffer.slice(end + 1);
          if (line) yield line;
          end = buffer.indexOf('\n');
        }
        if (buffer.length > BackendClient.maxEventLength) throw new OversizedEvent();
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  private async events(response: Response, visit: (event: BackendEvent) => boolean): Promise<void> {
    for await (const line of this.lines(response)) {
      if (!line.startsWith('data:')) continue;
      const event = BackendEventSchema.safeParse(JSON.parse(line.slice(5)));
      if (event.success && visit(event.data)) return;
    }
  }
}
