import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  REMOTE_CHAT_BUFFER_BYTES,
  REMOTE_CHAT_MAX_BYTES,
  RemoteChatFrameSchema,
  RemoteConnectorFrameSchema,
  RemoteReplySchema,
  RemoteTeamIdSchema,
  RemoteUsageFrameSchema,
  WorkbenchReplySchema,
} from '@pi-kit/remote-protocol';
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Server } from 'node:https';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { Digest } from '../app/digest';
import { RemoteAccessService } from '../identity/access.service';
import { NotificationsService } from '../notifications/notifications.service';
import { TeamHosts } from '../teams/team-hosts.service';
import { UsageLedger } from '../usage/usage-ledger';
import { HostConnectionsService, PERSONAL_HOST } from './host-connections.service';

@Injectable()
export class ConnectorGateway {
  private static readonly HEARTBEAT_MS = 15_000;

  private readonly logger = new Logger(ConnectorGateway.name);

  private readonly sockets = new WebSocketServer({
    noServer: true,
    maxPayload: REMOTE_CHAT_MAX_BYTES,
    perMessageDeflate: false,
  });
  private readonly alive = new Map<WebSocket, boolean>();
  private heartbeat?: ReturnType<typeof setInterval>;

  constructor(
    @Inject(RemoteAccessService) private readonly access: RemoteAccessService,
    @Inject(HostConnectionsService) private readonly connections: HostConnectionsService,
    @Inject(TeamHosts) private readonly hosts: TeamHosts,
    @Inject(UsageLedger) private readonly usage: UsageLedger,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
  ) {}

  attach(server: Server, connectorKey: string): void {
    const personal = Buffer.from(Digest.sha256(`Bearer ${connectorKey}`), 'hex');
    this.heartbeat = setInterval(() => this.probe(), ConnectorGateway.HEARTBEAT_MS);
    this.heartbeat.unref();
    server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      void this.upgrade(personal, request, socket, head).catch((error: unknown) => {
        this.logger.warn(`A connector upgrade failed (${ConnectorGateway.kind(error)}).`);
        socket.destroy();
      });
    });
  }

  close(): void {
    clearInterval(this.heartbeat);
    for (const connector of this.alive.keys()) connector.terminate();
    this.sockets.close();
  }

  private static kind(error: unknown): string {
    return error instanceof Error ? error.name : 'unknown';
  }

  private probe(): void {
    for (const [connector, heard] of this.alive) {
      if (connector.readyState !== WebSocket.OPEN) continue;
      if (!heard) connector.terminate();
      else {
        this.alive.set(connector, false);
        connector.ping();
      }
    }
  }

  private async upgrade(personal: Buffer, request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const authorization = request.headers.authorization ?? '';
    const hostId = request.url?.match(/^\/api\/remote\/connect\/([^/]+)$/)?.[1];
    let host = PERSONAL_HOST;
    if (hostId) {
      const bearer = authorization.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
      if (
        !RemoteTeamIdSchema.safeParse(hostId).success ||
        !bearer ||
        !(await this.hosts.authenticate(hostId, bearer))
      ) {
        socket.destroy();
        return;
      }
      host = hostId;
    } else if (
      request.url !== '/api/remote/connect' ||
      !timingSafeEqual(personal, Buffer.from(Digest.sha256(authorization), 'hex'))
    ) {
      socket.destroy();
      return;
    }
    if (socket.destroyed) return;
    this.sockets.handleUpgrade(request, socket, head, (connector) => this.accept(host, connector));
  }

  private accept(host: string, connector: WebSocket): void {
    connector.on('error', () => connector.terminate());
    const attached = this.connections.attach(
      host,
      (payload) => {
        if (
          connector.readyState !== WebSocket.OPEN ||
          connector.bufferedAmount + Buffer.byteLength(payload) > REMOTE_CHAT_BUFFER_BYTES
        )
          return false;
        connector.send(payload);
        return true;
      },
      () => connector.terminate(),
    );
    if (!attached) {
      connector.close(1008, 'The host already has a connection.');
      return;
    }
    this.alive.set(connector, true);
    connector.on('pong', () => this.alive.set(connector, true));
    connector.on('message', (message, binary) => {
      try {
        this.receive(host, message, binary);
      } catch (error) {
        this.logger.warn(`Host ${host} sent a frame the relay refused (${ConnectorGateway.kind(error)}).`);
        connector.close(1008, 'Invalid connector frame');
      }
    });
    connector.once('close', () => {
      this.alive.delete(connector);
      if (host === PERSONAL_HOST) this.access.clearPairing();
      else this.notifications.observe(host, { state: 'offline' });
      this.connections.detach(host);
    });
  }

  private receive(host: string, message: RawData, binary: boolean): void {
    if (binary) throw new Error('Expected text');
    const value: unknown = JSON.parse(message.toString());
    const type = value && typeof value === 'object' && 'type' in value ? value.type : undefined;
    if (type === 'chat' || type === 'chatClosed') {
      this.connections.receiveChat(host, RemoteChatFrameSchema.parse(value));
      return;
    }
    if (type === 'workbenchHeaders' || type === 'workbenchChunk' || type === 'workbenchEnd') {
      this.connections.receiveWorkbench(host, WorkbenchReplySchema.parse(value));
      return;
    }
    const reply = RemoteReplySchema.safeParse(value);
    if (reply.success) {
      this.connections.receive(host, reply.data.id, reply.data.result);
      return;
    }
    if (type === 'usage') {
      if (host === PERSONAL_HOST) throw new Error('Unexpected usage report');
      const frame = RemoteUsageFrameSchema.parse(value);
      void this.usage
        .measureInteractive(host, frame.threadId, frame.operationId, frame.status, frame.measurement)
        .catch((error: unknown) =>
          this.logger.warn(`Usage reported by host ${host} was not recorded (${ConnectorGateway.kind(error)}).`),
        );
      return;
    }
    const frame = RemoteConnectorFrameSchema.parse(value);
    if (frame.type === 'overview') {
      this.connections.publish(host, frame.overview);
      if (host !== PERSONAL_HOST) this.notifications.observe(host, frame.overview);
    } else if (host === PERSONAL_HOST) this.access.offerPairing(frame.digest);
  }
}
