import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  REMOTE_DISPATCH_MAX_BYTES,
  REMOTE_CHAT_MAX_BYTES,
  REMOTE_WORKSPACE_TIMEOUT_MS,
  type RemoteChatFrame,
  type RemoteChatUpdate,
  type RemoteHostRequest,
  type RemoteHostResult,
  type RemoteOverview,
  type RemoteTeamPolicy,
  type WorkbenchReply,
  type WorkbenchRequest,
} from '@pi-kit/remote-protocol';

export const PERSONAL_HOST = 'personal';
type SendCommand = (payload: string) => boolean;
const OFFLINE: RemoteOverview = { state: 'offline' };
const MAX_STREAMS = 512;
const MAX_STREAMS_PER_HOST = 64;
const MAX_COMMANDS = 128;
const MAX_COMMANDS_PER_HOST = 16;

@Injectable()
export class HostConnectionsService {
  private workbenchAvailable = false;

  enableWorkbench(): void {
    this.workbenchAvailable = true;
  }

  private readonly overviews = new Map<string, RemoteOverview>();
  private readonly listeners = new Set<{ host: string; update: (overview: RemoteOverview) => void; end: () => void }>();
  private readonly chatListeners = new Map<
    string,
    { host: string; update: (update: RemoteChatUpdate) => void; end: () => void }
  >();
  private readonly connectors = new Map<string, { send: SendCommand; close: () => void }>();
  private readonly waiting = new Map<string, { host: string; done: (result: RemoteHostResult) => void }>();

  private readonly workbenches = new Map<
    string,
    { host: string; write: (frame: WorkbenchReply) => void; timer: ReturnType<typeof setTimeout> }
  >();

  openWorkbench(
    host: string,
    request: Omit<WorkbenchRequest, 'id'>,
    policy: RemoteTeamPolicy | undefined,
    write: (frame: WorkbenchReply) => void,
  ): (() => void) | undefined {
    const connector = this.connectors.get(host);
    if (
      !connector ||
      this.workbenches.size >= MAX_STREAMS ||
      [...this.workbenches.values()].filter((item) => item.host === host).length >= 24
    )
      return;
    const id = randomUUID();
    const payload = JSON.stringify({ ...request, id, policy });
    if (Buffer.byteLength(payload) > REMOTE_CHAT_MAX_BYTES) return;
    const cancel = () => {
      const pending = this.workbenches.get(id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.workbenches.delete(id);
      connector.send(JSON.stringify({ type: 'workbenchCancel', id }));
    };
    const timer = setTimeout(() => {
      cancel();
      write({ type: 'workbenchEnd', id, failed: true });
    }, 15_000);
    this.workbenches.set(id, { host, write, timer });
    if (connector.send(payload)) return cancel;
    cancel();
    return undefined;
  }

  receiveWorkbench(host: string, frame: WorkbenchReply): void {
    const pending = this.workbenches.get(frame.id);
    if (pending?.host !== host) return;
    if (frame.type !== 'workbenchChunk') clearTimeout(pending.timer);
    if (frame.type === 'workbenchEnd') this.workbenches.delete(frame.id);
    pending.write(frame);
  }

  publish(host: string, overview: RemoteOverview): void {
    if (overview.state === 'online' && !this.workbenchAvailable && overview.canOpenWorkbench)
      overview = { ...overview, canOpenWorkbench: undefined };
    if (overview.state === 'offline') this.overviews.delete(host);
    else this.overviews.set(host, overview);
    for (const entry of this.listeners) {
      if (entry.host === host) entry.update(overview);
    }
  }

  subscribe(host: string, update: (overview: RemoteOverview) => void, end: () => void): (() => void) | undefined {
    if (
      this.listeners.size >= MAX_STREAMS ||
      [...this.listeners].filter((listener) => listener.host === host).length >= MAX_STREAMS_PER_HOST
    )
      return;
    const entry = { host, update, end };
    this.listeners.add(entry);
    return () => this.listeners.delete(entry);
  }

  snapshot(host: string): RemoteOverview {
    return this.overviews.get(host) ?? OFFLINE;
  }

  followChat(
    host: string,
    threadId: string,
    update: (update: RemoteChatUpdate) => void,
    end: () => void,
  ): (() => void) | undefined {
    const connector = this.connectors.get(host);
    if (
      !connector ||
      this.chatListeners.size >= MAX_STREAMS ||
      [...this.chatListeners.values()].filter((listener) => listener.host === host).length >= 24
    )
      return;
    const id = randomUUID();
    this.chatListeners.set(id, { host, update, end });
    if (!connector.send(JSON.stringify({ version: 1, type: 'followChat', id, threadId, desktopChat: true }))) {
      this.chatListeners.delete(id);
      return;
    }
    return () => {
      if (this.chatListeners.delete(id)) connector.send(JSON.stringify({ version: 1, type: 'unfollowChat', id }));
    };
  }

  receiveChat(host: string, frame: RemoteChatFrame): void {
    const listener = this.chatListeners.get(frame.id);
    if (listener?.host !== host) return;
    if (frame.type === 'chat') listener.update(frame.update);
    else {
      this.chatListeners.delete(frame.id);
      listener.end();
    }
  }

  attach(host: string, send: SendCommand, close: () => void): boolean {
    if (this.connectors.has(host)) return false;
    this.connectors.set(host, { send, close });
    return true;
  }

  disconnect(host: string): void {
    this.connectors.get(host)?.close();
  }

  revoke(host: string): void {
    this.disconnect(host);
    for (const listener of this.listeners) {
      if (listener.host === host) listener.end();
    }
  }

  detach(host: string): void {
    this.connectors.delete(host);
    for (const [id, listener] of this.chatListeners) {
      if (listener.host !== host) continue;
      this.chatListeners.delete(id);
      listener.end();
    }
    for (const [id, pending] of this.workbenches) {
      if (pending.host !== host) continue;
      clearTimeout(pending.timer);
      this.workbenches.delete(id);
      pending.write({ type: 'workbenchEnd', id, failed: true });
    }
    this.publish(host, OFFLINE);
    for (const pending of this.waiting.values()) {
      if (pending.host === host)
        pending.done({
          status: 'rejected',
          delivery: 'unknown',
          message: 'The host disconnected before confirming the request.',
        });
    }
  }

  dispatch(
    host: string,
    command: RemoteHostRequest,
    policy?: RemoteTeamPolicy,
    meter?: true,
  ): Promise<RemoteHostResult> {
    const connector = this.connectors.get(host);
    if (!connector) return Promise.resolve({ status: 'rejected', message: 'The host is offline.' });
    if (
      this.waiting.size >= MAX_COMMANDS ||
      [...this.waiting.values()].filter((pending) => pending.host === host).length >= MAX_COMMANDS_PER_HOST
    )
      return Promise.resolve({ status: 'rejected', message: 'The relay is busy.' });
    const id = randomUUID();
    const payload = JSON.stringify({ version: 1, type: 'dispatch', id, command, policy, meter });
    if (
      Buffer.byteLength(payload) >
      (command.type === 'prompt' && command.images ? REMOTE_CHAT_MAX_BYTES : REMOTE_DISPATCH_MAX_BYTES)
    ) {
      return Promise.resolve({ status: 'rejected', message: 'The command exceeds the relay size limit.' });
    }
    return new Promise((resolve) => {
      const workspace = ['workspaceCheck', 'workspaceCreate', 'workspaceSettings'].includes(command.type);
      const timeout = setTimeout(
        () =>
          done({ status: 'rejected', delivery: 'unknown', message: 'The host did not confirm the request in time.' }),
        workspace ? REMOTE_WORKSPACE_TIMEOUT_MS - 2_000 : 12_000,
      );
      const done = (result: RemoteHostResult) => {
        clearTimeout(timeout);
        this.waiting.delete(id);
        resolve(result);
      };
      this.waiting.set(id, { host, done });
      try {
        if (connector.send(payload)) return;
      } catch {
        connector.close();
      }
      done({ status: 'rejected', message: 'The relay could not deliver the command.' });
    });
  }

  receive(host: string, id: string, result: RemoteHostResult): void {
    const pending = this.waiting.get(id);
    if (pending?.host === host) pending.done(result);
  }
}
