import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { request, type Server } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { join } from 'node:path';
import { app, BrowserWindow } from 'electron';
import { RemoteGateway } from '../../libs/shared/service-host/src/remote-gateway';
import { RemoteAccessStores } from '../../libs/shared/service-host/src/remote-access-store';
import { InstanceKeyStore } from '../../libs/shared/service-host/src/instance-key';
import { fixtureEncryption, startBackend, until, type Backend } from './instance';

const root = process.env['PI_KIT_MOBILE_DEVICES_TEST_ROOT']!,
  scratch = process.env['PI_KIT_MOBILE_DEVICES_TEST_DIR']!,
  udid = process.env['PI_KIT_MOBILE_DEVICES_E2E_UDID']!;
app.commandLine.appendSwitch('host-resolver-rules', 'MAP *.fixture.ts.net 127.0.0.1');
const step = (label: string) => console.log('STEP ' + label);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const osKey = randomBytes(32);
const encryption = fixtureEncryption(() => osKey);
const owned: { stop(): Promise<void> }[] = [];

async function instance(label: string) {
  const directory = join(scratch, label);
  await mkdir(directory, { recursive: true });
  const keys = new InstanceKeyStore(() => join(directory, 'instance-key.enc'), encryption);
  const backend: Backend = await startBackend({
    root,
    directory,
    label,
    keys: () => keys,
    args: ['--require', join(scratch, 'lookup.cjs')],
    env: { NODE_EXTRA_CA_CERTS: join(scratch, 'cert.pem') },
  });
  const id = (await backend.owner('/api/instance')).instanceId as string;
  await backend.owner('/api/instance', 'PATCH', { name: label });
  const gate: { local?: URL } = {};
  const tls = createTlsServer(
    { key: await readFile(join(scratch, 'key.pem')), cert: await readFile(join(scratch, 'cert.pem')) },
    (req, res) => {
      const local = gate.local;
      if (!local) {
        res.writeHead(503).end();
        return;
      }
      const upstream = request(
        { hostname: '127.0.0.1', port: local.port, path: req.url, method: req.method, headers: req.headers },
        (response) => {
          res.writeHead(response.statusCode ?? 502, response.headers);
          response.pipe(res);
        },
      );
      upstream.on('error', () => res.destroy());
      res.once('close', () => upstream.destroy());
      req.pipe(upstream);
    },
  );
  await new Promise<void>((resolve) => tls.listen(0, '127.0.0.1', resolve));
  const origin = `https://${label.toLowerCase()}.fixture.ts.net:${(tls.address() as { port: number }).port}`;
  const connection = () => ({ url: backend.url, token: backend.token });
  const stores = new RemoteAccessStores(connection);
  const gateway = new RemoteGateway({
    rendererRoot: join(root, 'dist/apps/renderer/browser'),
    publicOrigin: origin,
    backend: connection,
    grants: stores.grants,
    cookieScope: stores.cookieScope,
  });
  gate.local = new URL(await gateway.listen());
  await stores.published(origin);
  const call = async (path: string, method = 'GET', body?: unknown) => {
    const response = await fetch(backend.url + path, {
      method,
      headers: { authorization: `Bearer ${backend.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let value: any;
    try {
      value = text ? JSON.parse(text) : null;
    } catch {
      value = text;
    }
    return { status: response.status, value };
  };
  const result = {
    label,
    id,
    project: backend.project,
    url: backend.url,
    token: backend.token,
    origin,
    gateway,
    backend,
    owner: (path: string, method?: string, body?: unknown) => backend.owner(path, method, body),
    call,
    async stop() {
      await gateway.close();
      await new Promise<void>((resolve) => {
        (tls as unknown as Server).close(() => resolve());
        (tls as unknown as Server).closeAllConnections();
      });
      await backend.stop();
    },
  };
  owned.push(result);
  return result;
}

type Instance = Awaited<ReturnType<typeof instance>>;

function watch(from: Instance, path: string) {
  const controller = new AbortController();
  const lines: any[] = [];
  let viewer: string | undefined;
  const done = (async () => {
    const response = await fetch(from.url + path, {
      headers: { authorization: `Bearer ${from.token}` },
      signal: controller.signal,
    });
    lines.push({ at: Date.now(), type: 'http', status: response.status });
    if (!response.ok || !response.body) return;
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const event = JSON.parse(line);
        lines.push({ at: Date.now(), ...event, data: event.data ? event.data.length : undefined });
        if (event.type === 'ready') viewer = event.viewer;
        if (event.type === 'frame' && event.sequence % 10 === 0)
          void from.call(path.replace(/\/stream$/, '/ack'), 'POST', { viewer, sequence: event.sequence });
      }
    }
    lines.push({ at: Date.now(), type: 'closed' });
  })().catch(() => lines.push({ at: Date.now(), type: 'aborted' }));
  const frames = (since = 0) => lines.filter((line) => line.type === 'frame' && line.at >= since);
  return { lines, frames, stop: () => controller.abort(), done };
}

app.on('window-all-closed', () => undefined);
async function main() {
  await app.whenReady();
  let phone: BrowserWindow | undefined;
  try {
    const alpha = await instance('Alpha'),
      beta = await instance('Beta');
    const invitation = await alpha.owner('/api/instances/invitations', 'POST');
    await beta.owner('/api/instances/connect', 'POST', { invitation: invitation.invitation, allowRelay: true });
    const manager = await alpha.owner('/api/instances');
    await alpha.owner(`/api/instances/requests/${manager.requests[0].pairId}/approve`, 'POST', { allowRelay: true });
    await until(
      async () =>
        (await beta.owner('/api/instances')).peers.some(
          (peer: any) => peer.peerId === alpha.id && peer.state === 'active',
        ),
      'reciprocal confirmation',
    );
    step('two isolated instances paired');
    const viaBeta = `/api/instances/${alpha.id}/proxy`;
    const state = `${viaBeta}/api/mobile-devices`;
    const device = `/api/mobile-devices/devices/${udid}`;

    await until(async () => (await alpha.call('/api/mobile-devices')).value?.installed === true, 'the package', 60000);
    assert.equal((await beta.call(state)).status, 404, 'off: a paired instance gets nothing');
    await alpha.call('/api/mobile-devices', 'PUT', { enabled: true });
    await until(
      async () => (await alpha.call('/api/mobile-devices')).value?.runtime?.status === 'ready',
      'the device runtime',
      180000,
    );
    assert.equal((await beta.call(state)).status, 404, 'on but not shared: a paired instance gets nothing');
    assert.equal((await beta.call(`${state}/devices`)).status, 404);
    await alpha.call('/api/mobile-devices', 'PUT', { shareWithPeers: true });
    assert.equal((await beta.call(state)).value?.enabled, true);
    const devices = await beta.call(`${state}/devices`);
    assert.ok(
      devices.value.some((entry: any) => entry.id === udid),
      'the paired instance lists the device',
    );
    assert.equal((await beta.call(state, 'PUT', { enabled: false })).status, 403, 'only the owner switches it');
    assert.equal((await alpha.call('/api/mobile-devices')).value?.enabled, true);
    step('shared devices are listed through the peer session, and the switch stays with the owner');

    const direct = watch(alpha, `${device}/stream`);
    const relayed = watch(beta, `${viaBeta}${device}/stream`);
    await until(async () => relayed.frames().length > 0 && direct.frames().length > 0, 'the first frames', 240000);
    assert.equal(relayed.frames()[0].keyframe, true, 'a viewer starts at a keyframe');
    assert.deepEqual(
      relayed.lines.slice(1, 3).map((line) => line.type),
      ['ready', 'driver'],
    );
    await sleep(8000);
    const mark = Date.now();
    await beta.call(`${viaBeta}${device}/input`, 'POST', { events: [{ kind: 'button', name: 'home' }] });
    await sleep(1500);
    const drag: any[] = [{ kind: 'touch', phase: 'start', x: 0.5, y: 0.45 }];
    for (let index = 1; index <= 12; index += 1)
      drag.push({ kind: 'touch', phase: 'move', x: 0.5, y: 0.45 + index * 0.02, afterMs: 16 });
    drag.push({ kind: 'touch', phase: 'end', x: 0.5, y: 0.7, afterMs: 16 });
    assert.equal((await beta.call(`${viaBeta}${device}/input`, 'POST', { events: drag })).status, 204);
    await until(async () => relayed.frames(mark).length > 0, 'frames after input from the paired instance', 15000);
    const shot = await beta.call(`${viaBeta}${device}/screenshot?format=jpeg`);
    assert.equal(shot.status, 200);
    assert.ok(Buffer.from(shot.value.data, 'base64').length > 1000);
    await beta.call(`${viaBeta}${device}/input`, 'POST', { events: [{ kind: 'button', name: 'home' }] });
    step('a paired instance streams, operates and captures the device');

    const thread = await alpha.owner('/api/threads', 'POST', { cwd: alpha.project, title: 'Devices on a phone' });
    phone = new BrowserWindow({
      show: false,
      width: 390,
      height: 844,
      useContentSize: true,
      webPreferences: {
        offscreen: true,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition: 'devices-' + randomBytes(8).toString('hex'),
      },
    });
    phone.webContents.session.setCertificateVerifyProc((details, callback) =>
      callback(/^(alpha|beta)\.fixture\.ts\.net$/.test(details.hostname) ? 0 : -3),
    );
    const page = <T>(code: string): Promise<T> => phone!.webContents.executeJavaScript(code) as Promise<T>;
    await phone.loadURL(alpha.gateway.beginPairing().url);
    await page(`document.querySelector('form').requestSubmit()`);
    await until(async () => alpha.gateway.status().requests.length === 1, 'phone request');
    alpha.gateway.approve(alpha.gateway.status().requests[0].id);
    await until(
      async () =>
        new URL(phone!.webContents.getURL()).pathname === '/' &&
        (await page<boolean>(`!!document.querySelector('pk-thread-sidebar')`)),
      'approved PWA',
    );
    const api = (path: string) =>
      page<number>(
        `(async()=>{const {token}=await fetch('/phone/session').then(r=>r.json());return (await fetch('${path}',{headers:{authorization:'Bearer '+token}})).status})()`,
      );
    assert.equal(await api('/api/mobile-devices'), 200, 'a paired phone reads the state while shared');
    assert.equal(await api('/api/mobile-devices/devices'), 200);
    const ref = { instanceId: alpha.id, cwd: alpha.project, threadId: thread.id };
    await phone.loadURL(alpha.origin + '/#' + new URLSearchParams({ workbench: JSON.stringify(ref) }));
    await until(async () => await page<boolean>(`!!document.querySelector('pk-thread-sidebar')`), 'the PWA');
    await until(
      async () =>
        await page<boolean>(
          `(()=>{const button=[...document.querySelectorAll('button')].find(b=>/^artifacts$/i.test(b.getAttribute('aria-label')||''));if(!button||button.disabled)return false;button.click();return true})()`,
        ),
      'the Artifacts button on the phone',
    );
    await until(
      async () => await page<boolean>(`!!document.querySelector('[data-testid="artifact-view-mobile-devices"]')`),
      'the Mobile devices view on the phone',
    );
    await page(`document.querySelector('[data-testid="artifact-view-mobile-devices"]').click()`);
    await until(
      async () => await page<boolean>(`!!document.querySelector('[data-testid="mobile-device-picker"] option')`),
      'the device list on the phone',
    );
    await until(
      async () =>
        await page<boolean>(
          `(()=>{const s=document.querySelector('[data-testid="mobile-device-picker"]');return !!s&&s.disabled&&s.value==='${udid}'})()`,
        ),
      'the device the computer already holds, shown on the phone without pressing Start',
    );
    await until(
      async () =>
        await page<boolean>(
          `(()=>{const c=document.querySelector('[data-testid="mobile-device-screen"]');return !!c&&c.width>300&&!document.querySelector('[data-testid="mobile-device-starting"]')})()`,
        ),
      'a rendered frame on the phone',
      60000,
    );
    assert.equal(
      await page<boolean>(`document.documentElement.scrollWidth <= innerWidth + 1`),
      true,
      'the view fits a phone',
    );
    const canvas = await page<{ x: number; y: number; width: number; height: number }>(
      `(()=>{const r=document.querySelector('[data-testid="mobile-device-screen"]').getBoundingClientRect();return {x:r.left,y:r.top,width:r.width,height:r.height}})()`,
    );
    await writeFile(join(scratch, 'phone-stream.png'), (await phone.webContents.capturePage()).toPNG());
    const before = direct.frames().length;
    const x = Math.round(canvas.x + canvas.width * 0.5),
      y = Math.round(canvas.y + canvas.height * 0.12);
    phone.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    phone.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    await until(async () => direct.frames().length > before, 'frames after the tap from the phone', 15000);
    step('a paired phone watches and operates the device in Artifacts');

    await alpha.call('/api/mobile-devices', 'PUT', { shareWithPeers: false });
    await until(async () => relayed.lines.some((line) => line.type === 'end'), 'the end of the shared stream');
    assert.equal(
      relayed.lines.find((line) => line.type === 'end').reason,
      'This environment does not share its mobile devices.',
    );
    assert.equal((await beta.call(state)).status, 404);
    assert.equal(await api('/api/mobile-devices'), 404);
    assert.equal(
      direct.lines.some((line) => line.type === 'end' || line.type === 'closed'),
      false,
      'the owner keeps watching',
    );
    const audit = alpha.backend.log();
    assert.match(audit, /paired instance [0-9a-f-]{36} watches the device/);
    assert.match(audit, /paired device \S+ watches the device/);
    step('switching sharing off ends the streams of the phone and the paired instance');

    direct.stop();
    relayed.stop();
    await Promise.all([direct.done, relayed.done]);
    assert.equal((await alpha.call(`${device}/release`, 'POST')).status, 204);
    assert.equal((await alpha.call('/api/mobile-devices', 'PUT', { enabled: false })).value?.enabled, false);
    console.log('PASS mobile devices across instances and a phone');
    process.exitCode = 0;
  } catch (error) {
    console.log('FAIL ' + (error instanceof Error ? (error.stack ?? error.message) : String(error)));
    process.exitCode = 1;
  } finally {
    phone?.destroy();
    await Promise.allSettled(owned.map((item) => item.stop()));
    app.exit(process.exitCode ?? 1);
  }
}
void main();
