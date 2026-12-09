import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { request } from 'node:https';

export class WorkspaceGitTransport {
  private readonly route = `/${randomBytes(24).toString('hex')}.git`;
  private readonly server = createServer((incoming, outgoing) => this.forward(incoming, outgoing));

  constructor(
    private readonly repository: URL,
    private readonly token: string | undefined,
    private readonly signal: AbortSignal,
  ) {}

  async listen(): Promise<string> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', resolve);
    });
    const address = this.server.address();
    if (!address || typeof address === 'string') throw new Error('Checkout transport is unavailable.');
    return `http://127.0.0.1:${address.port}${this.route}`;
  }

  close(): void {
    this.server.close();
    this.server.closeAllConnections();
  }

  private forward(incoming: IncomingMessage, outgoing: ServerResponse): void {
    const discover = incoming.method === 'GET' && incoming.url === this.route + '/info/refs?service=git-upload-pack';
    const fetch = incoming.method === 'POST' && incoming.url === this.route + '/git-upload-pack';
    if ((!discover && !fetch) || this.signal.aborted) {
      outgoing.writeHead(404).end();
      return;
    }

    const suffix = discover ? '/info/refs?service=git-upload-pack' : '/git-upload-pack';
    const upstream = request(
      this.repository.href + suffix,
      {
        method: incoming.method,
        signal: this.signal,
        headers: {
          ...(this.token
            ? { Authorization: `Basic ${Buffer.from('x-access-token:' + this.token).toString('base64')}` }
            : {}),
          ...(incoming.headers['git-protocol'] ? { 'git-protocol': incoming.headers['git-protocol'] } : {}),
          ...(incoming.headers['content-type'] ? { 'content-type': incoming.headers['content-type'] } : {}),
          ...(incoming.headers['content-length'] ? { 'content-length': incoming.headers['content-length'] } : {}),
        },
      },
      (reply) => {
        outgoing.writeHead(reply.statusCode ?? 502, {
          'content-type': reply.headers['content-type'] ?? 'application/octet-stream',
        });
        reply.on('error', () => outgoing.destroy());
        reply.pipe(outgoing);
      },
    );
    upstream.on('error', () => {
      if (!outgoing.headersSent) outgoing.writeHead(502);
      outgoing.end();
    });
    outgoing.once('close', () => upstream.destroy());
    incoming.pipe(upstream);
  }
}
