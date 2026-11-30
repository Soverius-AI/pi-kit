import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MobileDevicesError, type MobileDeviceScreenshot, type MobileDeviceScreenshotFormat } from '../protocol.js';
import { LoopbackGuard } from './loopback-guard.js';
import type { TapflowRelayModule, TapflowRelayServer, TapflowRuntime } from './tapflow-runtime.js';

export class TapflowRelay {
  private static readonly OWNER = 'mobile-devices@pi-kit.invalid';
  private static readonly NEVER_IDLE_MS = 2 ** 31 - 1;
  static readonly SCREENSHOT_MS = 30_000;
  static readonly ELEMENTS_MS = 330_000;
  private static readonly SCREENSHOT_GRACE_MS = 10_000;
  private static readonly PNG_FIRST_BYTE = 0x89;

  private constructor(
    private readonly module: TapflowRelayModule,
    private readonly server: TapflowRelayServer,
    readonly port: number,
    private readonly token: string,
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
      uiTreeTimeoutMs: TapflowRelay.ELEMENTS_MS,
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

  async screenshot(sessionId: string, format: MobileDeviceScreenshotFormat): Promise<MobileDeviceScreenshot> {
    let response: Response;
    try {
      response = await fetch(
        `${this.httpUrl}/api/v1/sessions/${encodeURIComponent(sessionId)}/screenshot?format=${format}`,
        {
          headers: { authorization: `Bearer ${this.token}` },
          signal: AbortSignal.timeout(TapflowRelay.SCREENSHOT_MS + TapflowRelay.SCREENSHOT_GRACE_MS),
        },
      );
    } catch (cause) {
      throw new MobileDevicesError('failed', 'The screenshot could not be taken.', { cause });
    }
    if (!response.ok) throw new MobileDevicesError('failed', `The screenshot failed: HTTP ${response.status}.`);
    const data = new Uint8Array(await response.arrayBuffer());
    return { mime: data[0] === TapflowRelay.PNG_FIRST_BYTE ? 'image/png' : 'image/jpeg', data };
  }

  async elements(sessionId: string): Promise<{ elements: unknown[]; interfaceTurn?: unknown }> {
    let response: Response;
    try {
      response = await fetch(`${this.httpUrl}/api/v1/sessions/${encodeURIComponent(sessionId)}/ui-tree`, {
        headers: { authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(TapflowRelay.ELEMENTS_MS + TapflowRelay.SCREENSHOT_GRACE_MS),
      });
    } catch (cause) {
      throw new MobileDevicesError('failed', 'The elements of the screen could not be read.', { cause });
    }
    const answer = (await response.json().catch(() => ({}))) as { elements?: unknown; error?: unknown };
    if (!response.ok)
      throw new MobileDevicesError(
        response.status === 504 ? 'timeout' : 'failed',
        typeof answer.error === 'string' ? answer.error : `The elements could not be read: HTTP ${response.status}.`,
      );
    return { ...answer, elements: Array.isArray(answer.elements) ? answer.elements : [] };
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
