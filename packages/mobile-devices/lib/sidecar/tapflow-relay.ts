import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { LoopbackGuard } from './loopback-guard.js';
import type { TapflowRelayModule, TapflowRelayServer, TapflowRuntime } from './tapflow-runtime.js';

export class TapflowRelay {
  private static readonly OWNER = 'mobile-devices@pi-kit.invalid';
  private static readonly NEVER_IDLE_MS = 2 ** 31 - 1;
  static readonly SCREENSHOT_MS = 30_000;

  private constructor(
    private readonly module: TapflowRelayModule,
    private readonly server: TapflowRelayServer,
    readonly port: number,
    readonly token: string,
  ) {}

  get socketUrl(): string {
    return `ws://${LoopbackGuard.HOST}:${this.port}`;
  }

  get httpUrl(): string {
    return `http://${LoopbackGuard.HOST}:${this.port}`;
  }

  static async start(runtime: TapflowRuntime, dataDir: string, env: NodeJS.ProcessEnv): Promise<TapflowRelay> {
    const home = path.join(dataDir, 'relay');
    const data = path.join(home, 'data');
    const empty = path.join(home, 'public');
    fs.mkdirSync(data, { recursive: true });
    fs.mkdirSync(empty, { recursive: true });
    env['TAPFLOW_HOME'] = home;
    env['TAPFLOW_DATA_DIR'] = data;
    env['JWT_SECRET'] = randomBytes(32).toString('hex');
    env['TAPFLOW_AUDIO'] = 'off';
    const module = await runtime.load<TapflowRelayModule>('@tapflowio/relay');
    module.initDb(path.join(data, 'tapflow.db'));
    const server = new module.RelayServer({
      port: await LoopbackGuard.freePort(),
      publicDir: empty,
      uploadsDir: path.join(data, 'uploads'),
      idleTimeoutMs: TapflowRelay.NEVER_IDLE_MS,
      screenshotTimeoutMs: TapflowRelay.SCREENSHOT_MS,
    });
    await server.start();
    try {
      const port = LoopbackGuard.assert(server.httpServer);
      LoopbackGuard.rejectBrowsers(server.httpServer);
      return new TapflowRelay(module, server, port, TapflowRelay.mint(module));
    } catch (error) {
      await server.stop().catch(() => undefined);
      module.closeDb();
      throw error;
    }
  }

  requestKeyframe(sessionId: string): boolean {
    const requester = (this.server as { idrRequester?: (id: string) => (() => void) | undefined }).idrRequester;
    const request = typeof requester === 'function' ? requester.call(this.server, sessionId) : undefined;
    if (typeof request !== 'function') return false;
    request();
    return true;
  }

  async stop(): Promise<void> {
    await this.server.stop().catch(() => undefined);
    this.module.closeDb();
  }

  private static mint(module: TapflowRelayModule): string {
    const db = module.getDb();
    db.prepare('INSERT OR IGNORE INTO users (email, display_name, role, password_hash) VALUES (?, ?, ?, ?)').run(
      TapflowRelay.OWNER,
      'pi-kit',
      'Admin',
      randomBytes(24).toString('hex'),
    );
    const owner = db.prepare('SELECT id FROM users WHERE email = ?').get(TapflowRelay.OWNER);
    db.prepare('DELETE FROM personal_access_tokens WHERE user_id = ?').run(owner?.['id']);
    const token = `tflw_pat_${randomBytes(32).toString('hex')}`;
    db.prepare(
      'INSERT INTO personal_access_tokens (user_id, name, token_hash, scope, expires_at) VALUES (?, ?, ?, ?, ?)',
    ).run(owner?.['id'], 'pi-kit', createHash('sha256').update(token).digest('hex'), 'view', null);
    return token;
  }
}
