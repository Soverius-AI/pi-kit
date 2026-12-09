import { TestBed } from '@angular/core/testing';
import type { ModelInfo, ModelList } from '@pi-kit/protocol';
import { CloudPlatform, WebCloudPlatform } from '@pi-kit/remote-platform';
import type { RemoteCommand, RemoteCommandResult, RemoteOverview, RemoteTranscript } from '@pi-kit/remote-protocol';
import type { WorkspaceAccess } from '../workspace-api';
import { RemoteWorkspaceStore, type RemoteWorkspaceStoreType } from '../workspace.store';
import type { DraftImage } from './workspace-state';

type CommandReply = RemoteCommandResult | number | Error;
type CommandHandler = (command: RemoteCommand) => CommandReply | Promise<CommandReply>;
type CloudAnswer = (init: RequestInit) => Response | Promise<Response>;
type Message = RemoteTranscript['messages'][number];

export class FrameStream {
  readonly response: Response;
  private controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  private readonly encoder = new TextEncoder();

  constructor() {
    this.response = new Response(
      new ReadableStream<Uint8Array>({
        start: (controller) => {
          this.controller = controller;
        },
      }),
    );
  }

  send(...frames: unknown[]): void {
    for (const frame of frames) this.write(`${JSON.stringify(frame)}\n`);
  }

  write(text: string): void {
    this.controller?.enqueue(this.encoder.encode(text));
  }

  end(): void {
    this.controller?.close();
    this.controller = undefined;
  }

  drop(): void {
    this.controller?.error(new Error('Stream dropped.'));
    this.controller = undefined;
  }
}

export class WorkspaceBackend {
  static readonly access: WorkspaceAccess = { origin: 'https://cloud.test', session: { expiresAt: 4_102_444_800_000 } };
  static readonly host = 'host-1';
  static readonly polled: RemoteOverview = { state: 'online', threads: [] };
  static readonly online: RemoteOverview = { state: 'online', threads: [], canStreamChat: true };
  static readonly desktop: RemoteOverview = {
    state: 'online',
    threads: [],
    canStreamChat: true,
    canUseDesktopChat: true,
  };
  static readonly model: ModelInfo = {
    provider: 'anthropic',
    id: 'claude',
    name: 'Claude',
    contextWindow: 200_000,
    reasoning: true,
    levels: ['off'],
  };

  private static readonly later = setTimeout.bind(globalThis);

  readonly store: RemoteWorkspaceStoreType;
  readonly expired = vi.fn();
  readonly requests: string[] = [];
  readonly cloudRequests: string[] = [];
  readonly inits: RequestInit[] = [];
  readonly commands: RemoteCommand[] = [];
  private readonly overviews: (FrameStream | number)[] = [];
  private readonly chats: (FrameStream | number)[] = [];
  private readonly replies = new Map<RemoteCommand['type'], CommandHandler>();
  private readonly answers = new Map<string, CloudAnswer>();

  constructor(platform?: Partial<CloudPlatform>) {
    TestBed.configureTestingModule({
      providers: [
        platform
          ? { provide: CloudPlatform, useValue: platform }
          : { provide: CloudPlatform, useClass: WebCloudPlatform },
      ],
    });
    this.store = TestBed.inject(RemoteWorkspaceStore);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => this.fetch(String(input), init));
  }

  static transcript(patch: Partial<RemoteTranscript> = {}): RemoteTranscript {
    return { messages: [], interrupt: null, running: false, ...patch };
  }

  static message(id: string, text: string, role: Message['role'] = 'assistant'): Message {
    return { id, role, text };
  }

  static catalog(models: ModelInfo[] = [WorkspaceBackend.model]): ModelList {
    return { models, providers: [], current: null, thinkingLevel: 'off', thinkingLevels: [], pinned: [], defaults: {} };
  }

  static image(id: string, bytes = 3): DraftImage {
    return { id, name: `${id}.png`, bytes, mimeType: 'image/png', data: 'AAAA' };
  }

  static async settle(): Promise<void> {
    for (let turn = 0; turn < 4; turn++) await new Promise<void>((resolve) => WorkspaceBackend.later(resolve, 0));
  }

  static async advance(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    await WorkspaceBackend.settle();
  }

  overviewStream(): FrameStream {
    const stream = new FrameStream();
    this.overviews.push(stream);
    return stream;
  }

  overviewStatus(status: number): void {
    this.overviews.push(status);
  }

  chatStream(): FrameStream {
    const stream = new FrameStream();
    this.chats.push(stream);
    return stream;
  }

  chatStatus(status: number): void {
    this.chats.push(status);
  }

  reply(type: RemoteCommand['type'], handler: CommandHandler): void {
    this.replies.set(type, handler);
  }

  answer(path: string, answer: CloudAnswer): void {
    this.answers.set(path, answer);
  }

  sent<Type extends RemoteCommand['type']>(type: Type): Extract<RemoteCommand, { type: Type }>[] {
    return this.commands.filter((command): command is Extract<RemoteCommand, { type: Type }> => command.type === type);
  }

  async follow(overview: RemoteOverview = WorkspaceBackend.online, host = WorkspaceBackend.host): Promise<FrameStream> {
    const stream = this.overviewStream();
    this.store.followHost(WorkspaceBackend.access, host, this.expired);
    stream.send(overview);
    await WorkspaceBackend.settle();
    return stream;
  }

  async open(thread: string): Promise<FrameStream> {
    const stream = this.chatStream();
    this.store.selectThread(thread);
    await WorkspaceBackend.settle();
    return stream;
  }

  dispose(): void {
    this.store.reset();
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }

  private async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const [, host, route] = /\/api\/remote\/hosts\/([^/]+)\/(.+)$/.exec(url) ?? [];
    if (!host) return this.cloud(url, init);
    this.requests.push(`${init.method ?? 'GET'} ${host}/${route}`);
    this.inits.push(init);
    if (route === 'command') return this.command(JSON.parse(String(init.body)));
    const next = (route === 'overview' ? this.overviews : this.chats).shift() ?? new FrameStream();
    if (typeof next === 'number') return new Response(null, { status: next });
    init.signal?.addEventListener('abort', () => next.drop(), { once: true });
    return next.response;
  }

  private async cloud(url: string, init: RequestInit): Promise<Response> {
    const { pathname } = new URL(url, WorkspaceBackend.access.origin);
    this.cloudRequests.push(`${init.method ?? 'GET'} ${pathname}`);
    return (await this.answers.get(pathname)?.(init)) ?? new Response(null, { status: 404 });
  }

  private async command(command: RemoteCommand): Promise<Response> {
    this.commands.push(command);
    const reply = await (this.replies.get(command.type) ?? WorkspaceBackend.accept)(command);
    if (reply instanceof Error) throw reply;
    if (typeof reply === 'number') return new Response(null, { status: reply });
    return new Response(JSON.stringify(reply), { headers: { 'Content-Type': 'application/json' } });
  }

  private static accept(command: RemoteCommand): RemoteCommandResult {
    if (command.type === 'transcript') return { status: 'transcript', transcript: WorkspaceBackend.transcript() };
    if (command.type === 'models') return { status: 'models', catalog: WorkspaceBackend.catalog() };
    if (command.type === 'branches') return { status: 'branches', branches: [] };
    return { status: 'accepted' };
  }
}
