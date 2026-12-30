import type { RemoteCommand, RemoteCommandResult, RemoteTeamPolicy, RemoteUsageFrame } from '@pi-kit/remote-protocol';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { BackendClient } from '../backend-client';
import { ChatFollow } from '../chat-follow';
import { HostCommands } from '../host-commands';
import { MeteredRun } from '../metered-run';
import { FakeBackend, type BackendReply } from './fake-backend';
import { FrameLog } from './frame-log';

type Command<T extends RemoteCommand['type']> = Extract<RemoteCommand, { type: T }>;

interface ThreadState {
  activity: 'idle' | 'running' | 'waiting';
  run: string | null;
  question: string | null;
  dialog: { id: string; method: 'confirm' | 'select' | 'input' | 'editor'; options?: string[] } | null;
}

export class Connector {
  static readonly key = 'k'.repeat(43);
  static readonly thread = 'thread-1';
  static readonly dialog = { id: 'dialog-1', method: 'confirm' as const };
  static readonly policy: RemoteTeamPolicy = { requiredSkills: [], keys: { anthropic: 'team-key' } };
  static readonly bearer = { authorization: `Bearer ${FakeBackend.token}` };
  static readonly posted = { ...Connector.bearer, 'content-type': 'application/json', accept: 'text/event-stream' };
  static readonly hydrated = { ...Connector.posted, 'x-pi-kit-hydrate': '1', 'x-pi-kit-cloud-chat': '1' };
  static readonly keyed = { ...Connector.posted, 'x-pi-kit-connector': Connector.key };
  static readonly threadRoute = 'GET /api/threads/thread-1';
  static readonly connectRoute = 'POST /api/copilotkit/agent/pi/connect';
  static readonly runRoute = 'POST /api/copilotkit/agent/pi/run';
  static readonly policyRefusal = {
    statusCode: 403,
    message: 'The enrolled Cloud connector must authorize the run policy.',
    error: 'Forbidden',
    code: 'host.run-policy-refused',
  };
  private static readonly Run = z.object({ runId: z.string(), messages: z.array(z.unknown()).default([]) });

  readonly usage = new FrameLog<RemoteUsageFrame>();
  readonly client: BackendClient;
  readonly chat: ChatFollow;
  readonly commands: HostCommands;

  private constructor(
    readonly backend: FakeBackend,
    control: boolean,
    managed: boolean,
  ) {
    this.client = new BackendClient(backend.port, FakeBackend.token, managed ? Connector.key : undefined);
    this.chat = new ChatFollow(this.client);
    this.commands = new HostCommands(
      this.client,
      control,
      this.chat,
      managed ? new MeteredRun(this.client, this.usage.push) : undefined,
    );
  }

  static async start(options: { control?: boolean; managed?: boolean; reachable?: boolean } = {}): Promise<Connector> {
    const backend = await FakeBackend.start();
    if (options.reachable === false) await backend.stop();
    return new Connector(backend, options.control ?? true, options.managed ?? false);
  }

  static input(runId: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      threadId: Connector.thread,
      runId,
      state: {},
      tools: [],
      context: [],
      forwardedProps: {},
      messages: [],
      ...extra,
    };
  }

  static hydrate(value: Record<string, unknown>): Record<string, unknown> {
    return { type: 'CUSTOM', name: 'pi.thread.hydrate', value };
  }

  /** A run whose start takes the message, as a host from before receipts starts it. An answer has no message to take. */
  static started(...events: unknown[]): BackendReply {
    return Connector.starting({}, events);
  }

  /** A run whose start only shows the message. The host names it with `Connector.receipt` once it took it. */
  static pending(...events: unknown[]): BackendReply {
    return Connector.starting({ metadata: { piKitAccepted: false } }, events);
  }

  static receipt(message: string): Record<string, unknown> {
    return { type: 'CUSTOM', name: 'pi.accepted', value: {}, metadata: { piKitAccepted: message } };
  }

  private static starting(start: Record<string, unknown>, events: unknown[]): BackendReply {
    return (response, request) => {
      const { runId, messages } = Connector.Run.parse(request.body);
      const shown = {
        type: 'RUN_STARTED',
        threadId: Connector.thread,
        runId,
        ...(messages.length && { input: { messages } }),
        ...start,
      };
      return FakeBackend.events(shown, ...events)(response, request);
    };
  }

  static flush(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
  }

  thread(state: Partial<ThreadState> = {}, extra: Record<string, unknown> = {}): this {
    this.backend.reply(
      Connector.threadRoute,
      FakeBackend.json({
        id: Connector.thread,
        title: 'Fix the build',
        ...extra,
        state: { activity: 'idle', run: null, question: null, dialog: null, ...state },
      }),
    );
    return this;
  }

  transcript(value: Record<string, unknown>): this {
    this.backend.reply(Connector.connectRoute, FakeBackend.events(Connector.hydrate(value)));
    return this;
  }

  prompt(extra: Partial<Command<'prompt'>> = {}): Command<'prompt'> {
    return { type: 'prompt', threadId: Connector.thread, operationId: randomUUID(), text: 'run the tests', ...extra };
  }

  answer(interruptId = 'dialog-1'): Command<'answer'> {
    return {
      type: 'answer',
      threadId: Connector.thread,
      operationId: randomUUID(),
      interruptId,
      answer: { confirmed: true },
    };
  }

  run(command: RemoteCommand, policy?: RemoteTeamPolicy, meter?: true): Promise<RemoteCommandResult> {
    return this.commands.run(command, policy, meter);
  }
}
