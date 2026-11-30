import { randomUUID } from 'node:crypto';
import { MobileDevicesError } from '../protocol.js';
import type { TapflowSocket, TapflowSocketConstructor } from './tapflow-runtime.js';

export type TapflowMessage = { type: string; sessionId?: string; requestId?: string; [key: string]: unknown };

interface Waiter {
  match: (message: TapflowMessage) => boolean;
  resolve: (message: TapflowMessage) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class TapflowConnection {
  private static readonly OPEN = 1;
  private readonly waiters = new Set<Waiter>();
  private closed = false;
  onFrame: ((data: Buffer) => void) | undefined;
  onMessage: ((message: TapflowMessage) => void) | undefined;
  onClose: ((reason: string) => void) | undefined;

  private constructor(private readonly socket: TapflowSocket) {
    socket.on('message', (data, binary) => this.receive(data, binary));
    socket.on('close', (code) => this.finish(`the relay connection closed (${code})`));
    socket.on('error', (error) => this.finish(`the relay connection failed: ${error.message}`));
  }

  static open(url: string, Socket: TapflowSocketConstructor, timeoutMs = 10_000): Promise<TapflowConnection> {
    return new Promise((resolve, reject) => {
      const address = new URL(url);
      address.searchParams.set('client', `pi-kit-${randomUUID()}`);
      const socket = new Socket(address.toString());
      const timer = setTimeout(() => {
        socket.close();
        reject(new MobileDevicesError('timeout', 'The device relay did not accept a connection in time.'));
      }, timeoutMs);
      socket.on('open', () => {
        clearTimeout(timer);
        resolve(new TapflowConnection(socket));
      });
      socket.on('error', (error) => {
        clearTimeout(timer);
        reject(new MobileDevicesError('unavailable', `The device relay refused a connection: ${error.message}`));
      });
    });
  }

  get open(): boolean {
    return !this.closed && this.socket.readyState === TapflowConnection.OPEN;
  }

  send(message: TapflowMessage): void {
    if (!this.open) throw new MobileDevicesError('unavailable', 'The device relay connection is closed.');
    this.socket.send(JSON.stringify(message));
  }

  request(
    message: TapflowMessage,
    match: (reply: TapflowMessage) => boolean,
    timeoutMs: number,
    what: string,
  ): Promise<TapflowMessage> {
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        match,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters.delete(waiter);
          reject(new MobileDevicesError('timeout', `${what} was not answered within ${timeoutMs / 1000}s.`));
        }, timeoutMs),
      };
      this.waiters.add(waiter);
      try {
        this.send(message);
      } catch (error) {
        clearTimeout(waiter.timer);
        this.waiters.delete(waiter);
        reject(error as Error);
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.socket.close();
    this.finish('the relay connection was closed');
  }

  private receive(data: Buffer, binary: boolean): void {
    if (binary) {
      this.onFrame?.(data);
      return;
    }
    let message: TapflowMessage;
    try {
      message = JSON.parse(data.toString('utf8')) as TapflowMessage;
    } catch {
      return;
    }
    if (typeof message?.type !== 'string') return;
    this.onMessage?.(message);
    for (const waiter of [...this.waiters]) {
      if (!waiter.match(message)) continue;
      clearTimeout(waiter.timer);
      this.waiters.delete(waiter);
      waiter.resolve(message);
    }
  }

  private finish(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(new MobileDevicesError('unavailable', reason));
    }
    this.waiters.clear();
    this.onClose?.(reason);
  }
}
