import fs from 'node:fs';
import type { Server } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MobileDevicesError } from '../protocol.js';

export interface TapflowStatement {
  run(...values: unknown[]): { lastInsertRowid: number | bigint };
  get(...values: unknown[]): Record<string, unknown> | undefined;
}

export interface TapflowDatabase {
  prepare(sql: string): TapflowStatement;
}

export interface TapflowRelayServer {
  httpServer: Server;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface TapflowRelayModule {
  initDb(file: string): void;
  getDb(): TapflowDatabase;
  closeDb(): void;
  RelayServer: new (options: {
    port: number;
    publicDir: string;
    uploadsDir: string;
    idleTimeoutMs: number;
    screenshotTimeoutMs: number;
    uiTreeTimeoutMs: number;
  }) => TapflowRelayServer;
}

export interface TapflowAgent {
  connect(relayUrl: string): Promise<void>;
  disconnect(): void;
}

export interface TapflowAgentOptions {
  deviceFilter?: string;
  lean: boolean;
  sleepBlocker: { acquire(): void; release(): void };
}

export interface TapflowIosModule {
  IOSAgent: new (options: TapflowAgentOptions) => TapflowAgent;
}

export interface TapflowAndroidModule {
  AndroidAgent: new (options: TapflowAgentOptions) => TapflowAgent;
}

export interface TapflowSocket {
  readonly readyState: number;
  on(event: 'open', listener: () => void): this;
  on(event: 'message', listener: (data: Buffer, binary: boolean) => void): this;
  on(event: 'close', listener: (code: number) => void): this;
  on(event: 'error', listener: (error: Error) => void): this;
  send(data: string): void;
  close(): void;
}

export type TapflowSocketConstructor = new (url: string) => TapflowSocket;

export class TapflowRuntime {
  private readonly require: NodeJS.Require;

  constructor(readonly directory: string) {
    this.require = createRequire(path.join(directory, 'package.json'));
  }

  has(name: string): boolean {
    return fs.existsSync(this.entry(name));
  }

  async load<Module>(name: string): Promise<Module> {
    if (!this.has(name)) throw new MobileDevicesError('unavailable', `The device runtime does not include ${name}.`);
    return (await import(pathToFileURL(this.entry(name)).href)) as Module;
  }

  async loadFile<Module>(name: string, file: string): Promise<Module> {
    return (await import(
      pathToFileURL(path.join(this.directory, 'node_modules', ...name.split('/'), 'dist', file)).href
    )) as Module;
  }

  socket(): TapflowSocketConstructor {
    const ws = this.require('ws') as TapflowSocketConstructor & { WebSocket?: TapflowSocketConstructor };
    return ws.WebSocket ?? ws;
  }

  private entry(name: string): string {
    return path.join(this.directory, 'node_modules', ...name.split('/'), 'dist', 'index.js');
  }
}
