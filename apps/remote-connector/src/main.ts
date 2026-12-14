import {
  REMOTE_CHAT_BUFFER_BYTES,
  RemoteCapabilityTokenSchema,
  RemoteChatSubscriptionSchema,
  RemoteTeamIdSchema,
  RemoteDispatchSchema,
  type RemoteConnectorFrame,
  type RemoteChatFrame,
} from '@pi-kit/remote-protocol';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { BackendClient } from './backend-client';
import { ChatFollow } from './chat-follow';
import { ConnectorLog } from './connector-log';
import { HostCommands } from './host-commands';
import { HostOverview } from './host-overview';
import { HostPolicySync } from './host-policy-sync';
import { HostRequests } from './host-requests';
import { MeteredRun } from './metered-run';
import { SessionActivity } from './session-activity';
import { SessionArchive } from './session-archive';
import { SessionTransfer } from './session-transfer';
import { UsageOutbox } from './usage-outbox';
import { WorkbenchStreams } from './workbench-streams';
import { WorkspaceConnector } from './workspace';

class RemoteConnector {
  static readonly handshakeTimeoutMs = 5000;
  static readonly reconnectDelayMs = 2000;

  static async main(): Promise<void> {
    const port = Number(process.env['PI_KIT_PORT']);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('Invalid PI_KIT_PORT.');
    const backendToken = process.env['PI_KIT_TOKEN'];
    if (!backendToken || backendToken.length < 16) throw new Error('PI_KIT_TOKEN is required.');
    const connectorKey = RemoteCapabilityTokenSchema.safeParse(process.env['PI_KIT_REMOTE_CONNECTOR_KEY']);
    if (!connectorKey.success) throw new Error('PI_KIT_REMOTE_CONNECTOR_KEY must be a 32-byte base64url token.');
    const relay = new URL(process.env['PI_KIT_REMOTE_URL'] ?? '');
    if (
      relay.protocol !== 'https:' ||
      relay.username ||
      relay.password ||
      relay.pathname !== '/' ||
      relay.search ||
      relay.hash
    ) {
      throw new Error('PI_KIT_REMOTE_URL must be an HTTPS origin.');
    }
    relay.protocol = 'wss:';
    const managed = process.env['PI_KIT_REMOTE_HOST_ID'];
    if (managed && !RemoteTeamIdSchema.safeParse(managed).success) throw new Error('Invalid PI_KIT_REMOTE_HOST_ID.');
    relay.pathname = managed ? `/api/remote/connect/${managed}` : '/api/remote/connect';
    const canControl = process.argv.includes('--control');
    const backend = new BackendClient(port, backendToken, managed ? connectorKey.data : undefined);
    const workspace =
      managed && process.env['PI_KIT_WORKSPACE'] === '1'
        ? new WorkspaceConnector(backend, process.env['PI_KIT_WORKSPACE_CONNECTION_FILE'])
        : undefined;
    workspace?.connection(false);
    const usageLog = new ConnectorLog('usage');
    const usage = new UsageOutbox((_, total) =>
      usageLog.problem(`The usage queue is full: dropped the oldest report (${total} dropped so far).`),
    );
    const chat = new ChatFollow(backend);
    const requests = new HostRequests(
      new HostCommands(backend, canControl, chat, managed ? new MeteredRun(backend, usage.report) : undefined),
      new SessionActivity(backend),
      canControl,
      managed ? new SessionTransfer(backend) : undefined,
      workspace,
    );
    const overviews = new HostOverview(backend, canControl, !!managed, workspace);
    const relayLog = new ConnectorLog('relay');
    const frameLog = new ConnectorLog('relay frame');
    const chatLog = new ConnectorLog('chat');

    const shutdown = new AbortController();
    if (managed) {
      void new SessionArchive(`https://${relay.host}`, managed, connectorKey.data, backend).watch(shutdown.signal);
      void new HostPolicySync(`https://${relay.host}`, managed, connectorKey.data, backend).watch(shutdown.signal);
    }
    process.once('SIGINT', () => shutdown.abort());
    process.once('SIGTERM', () => shutdown.abort());
    const pair = !managed && process.argv.includes('--pair');
    while (!shutdown.signal.aborted) {
      const socket = new WebSocket(relay, {
        headers: { Authorization: `Bearer ${connectorKey.data}` },
        handshakeTimeout: RemoteConnector.handshakeTimeoutMs,
        maxPayload: REMOTE_CHAT_BUFFER_BYTES,
        perMessageDeflate: false,
      });
      const close = new Promise<void>((done) => socket.once('close', () => done()));
      const stop = () => socket.terminate();
      shutdown.signal.addEventListener('abort', stop, { once: true });
      socket.on('error', (error) => {
        relayLog.recurring(error);
        socket.terminate();
      });
      const watchers = new Map<string, AbortController>();
      const send = (frame: RemoteConnectorFrame | RemoteChatFrame) => {
        if (socket.readyState !== WebSocket.OPEN) return;
        const payload = JSON.stringify(frame);
        if (socket.bufferedAmount + Buffer.byteLength(payload) > REMOTE_CHAT_BUFFER_BYTES) socket.terminate();
        else socket.send(payload);
      };
      const workbench = new WorkbenchStreams(
        backend,
        canControl,
        (frame) =>
          new Promise<void>((resolve, reject) => {
            if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > REMOTE_CHAT_BUFFER_BYTES) {
              reject(new Error('Cloud stream disconnected.'));
              return;
            }
            socket.send(JSON.stringify(frame), (error) => (error ? reject(error) : resolve()));
          }),
      );
      let pending = 0;
      socket.on('message', (message, binary) => {
        try {
          if (binary) throw new Error('Expected text');
          const value: unknown = JSON.parse(message.toString());
          if (workbench.handle(value)) return;
          const control = RemoteChatSubscriptionSchema.safeParse(value);
          if (control.success) {
            const request = control.data;
            if (request.type === 'unfollowChat') {
              watchers.get(request.id)?.abort();
            } else if (watchers.size >= ChatFollow.maxFollowers || watchers.has(request.id)) {
              send({ version: 1, type: 'chatClosed', id: request.id });
            } else {
              const watcher = new AbortController();
              watchers.set(request.id, watcher);
              void chat
                .follow(request.threadId, watcher.signal, !!request.desktopChat, (update) => {
                  if (!watcher.signal.aborted) send({ version: 1, type: 'chat', id: request.id, update });
                })
                .catch((error: unknown) => {
                  if (!watcher.signal.aborted) chatLog.problem(error);
                })
                .finally(() => {
                  watchers.delete(request.id);
                  if (!watcher.signal.aborted) send({ version: 1, type: 'chatClosed', id: request.id });
                });
            }
            return;
          }
          const frame = RemoteDispatchSchema.parse(value);
          if ((frame.policy || frame.meter || frame.command.type === 'sessionActivity') && !managed)
            throw new Error('Expected an enrolled host.');
          if (pending >= HostRequests.maxPending) {
            socket.send(
              JSON.stringify({
                version: 1,
                type: 'reply',
                id: frame.id,
                result: { status: 'rejected', message: 'The host is busy.' },
              }),
            );
            return;
          }
          pending++;
          const result = requests.route(frame.command, frame.policy, frame.meter);
          void result
            .then((result) => {
              if (socket.readyState === WebSocket.OPEN)
                socket.send(JSON.stringify({ version: 1, type: 'reply', id: frame.id, result }));
            })
            .finally(() => {
              pending--;
            })
            .catch((error: unknown) => {
              relayLog.problem(error);
              socket.terminate();
            });
        } catch (error) {
          frameLog.problem(error);
          socket.close(1008, 'Invalid command');
        }
      });
      socket.once('open', () => {
        relayLog.recovered();
        workspace?.connection(true);
        if (managed) {
          usage.attach((frame) => {
            if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > UsageOutbox.maxBufferedBytes)
              return false;
            try {
              socket.send(JSON.stringify(frame));
              usageLog.recovered();
              return true;
            } catch (error) {
              usageLog.recurring(error);
              return false;
            }
          });
        }
        if (pair) {
          const code = randomBytes(32).toString('base64url');
          send({ version: 1, type: 'pairing', digest: createHash('sha256').update(code).digest('hex') });
          console.info(`Pairing code (valid for five minutes): ${code}`);
        }
        void (async () => {
          let previous = '';
          let desktopChat: boolean | undefined;
          while (socket.readyState === WebSocket.OPEN) {
            desktopChat ??= await overviews.supportsDesktopChat();
            const overview = await overviews.read(desktopChat);
            if (overview.state === 'offline') desktopChat = undefined;
            const next = JSON.stringify(overview);
            if (next !== previous) send({ version: 1, type: 'overview', overview });
            previous = next;
            await delay(HostOverview.intervalMs);
          }
        })().catch((error: unknown) => {
          relayLog.problem(error);
          socket.terminate();
        });
      });
      await close;
      workbench.close();
      for (const watcher of watchers.values()) watcher.abort();
      workspace?.connection(false);
      usage.detach();
      shutdown.signal.removeEventListener('abort', stop);
      await delay(RemoteConnector.reconnectDelayMs, undefined, { signal: shutdown.signal }).catch(() => undefined);
    }
  }
}

if (process.connected) process.once('disconnect', () => process.exit(0));

void RemoteConnector.main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Remote connector failed to start.');
  process.exitCode = 1;
});
