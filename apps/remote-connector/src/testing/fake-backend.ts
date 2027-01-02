import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { onTestFinished } from 'vitest';

export interface BackendRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: unknown;
}

export type BackendReply = (response: ServerResponse, request: BackendRequest) => void;

export class HeldStream {
  private response?: ServerResponse;
  private release: () => void = () => undefined;
  readonly closed = new Promise<void>((resolve) => (this.release = resolve));
  readonly reply: BackendReply = (response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.flushHeaders();
    response.once('close', () => this.release());
    this.response = response;
  };

  private get open(): ServerResponse {
    if (!this.response) throw new Error('The held stream has not been requested yet.');
    return this.response;
  }

  send(...events: unknown[]): void {
    for (const event of events) this.open.write(`data: ${JSON.stringify(event)}\n\n`);
  }

  end(): void {
    this.open.end();
  }
}

export class FakeBackend {
  static readonly token = 'backend-token-0123456789';
  private static readonly recorded = [
    'authorization',
    'x-pi-kit-connector',
    'x-pi-kit-hydrate',
    'x-pi-kit-replay-cursor',
    'x-pi-kit-cloud-chat',
    'content-type',
    'accept',
  ];

  readonly requests: BackendRequest[] = [];
  port = 0;
  private readonly replies = new Map<string, BackendReply[]>();
  private readonly server: Server = createServer((request, response) => void this.receive(request, response));
  private watchers: (() => boolean)[] = [];

  static async start(): Promise<FakeBackend> {
    const backend = new FakeBackend();
    await new Promise<void>((resolve) => backend.server.listen(0, '127.0.0.1', resolve));
    backend.port = (backend.server.address() as AddressInfo).port;
    onTestFinished(() => backend.stop());
    return backend;
  }

  static json(body: unknown, status = 200): BackendReply {
    return FakeBackend.text(JSON.stringify(body), status, 'application/json');
  }

  static text(body: string, status = 200, type = 'text/plain'): BackendReply {
    return (response) => {
      response.writeHead(status, { 'Content-Type': type });
      response.end(body);
    };
  }

  static events(...events: unknown[]): BackendReply {
    return FakeBackend.text(
      events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
      200,
      'text/event-stream',
    );
  }

  static lines(...rows: unknown[]): BackendReply {
    return FakeBackend.text(rows.map((row) => `${JSON.stringify(row)}\n`).join(''), 200, 'application/x-ndjson');
  }

  get log(): string[] {
    return this.requests.map(({ method, path }) => `${method} ${path}`);
  }

  reply(route: string, ...replies: BackendReply[]): this {
    this.replies.set(route, replies);
    return this;
  }

  sent(route: string): BackendRequest[] {
    return this.requests.filter(({ method, path }) => `${method} ${path}` === route);
  }

  received(route: string, count = 1): Promise<void> {
    return new Promise((resolve) => {
      const check = () => {
        if (this.sent(route).length < count) return false;
        resolve();
        return true;
      };
      if (!check()) this.watchers.push(check);
    });
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private async receive(incoming: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
    const text = Buffer.concat(chunks).toString();
    const request: BackendRequest = {
      method: incoming.method ?? '',
      path: incoming.url ?? '',
      headers: Object.fromEntries(
        FakeBackend.recorded.flatMap((name) => {
          const value = incoming.headers[name];
          return typeof value === 'string' && !(name === 'accept' && value === '*/*') ? [[name, value]] : [];
        }),
      ),
      body: text ? JSON.parse(text) : undefined,
    };
    this.requests.push(request);
    this.watchers = this.watchers.filter((check) => !check());
    const route = `${request.method} ${request.path}`;
    const replies = this.replies.get(route);
    const reply = replies && replies.length > 1 ? replies.shift() : replies?.[0];
    if (reply) reply(response, request);
    else FakeBackend.text(`No reply for ${route}`, 501)(response, request);
  }
}
