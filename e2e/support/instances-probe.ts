import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify, stripVTControlCharacters } from 'node:util';
import { hostSocketPath, listenHostChannel, type RpcPeer } from '../../libs/shared/service-host/src/host-channel';
import { writeDiscovery } from '../../libs/shared/service-host/src/discovery';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, access, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { FixtureInstance } from './fixture-instance';
import { fixtureEncryption, until } from './instance';

const root = process.env['PI_KIT_INSTANCE_TEST_ROOT']!,
  scratch = process.env['PI_KIT_INSTANCE_TEST_DIR']!;
app.commandLine.appendSwitch('host-resolver-rules', 'MAP *.fixture.ts.net 127.0.0.1');
const osKey = randomBytes(32);
const encryption = fixtureEncryption(() => osKey);
const owned: { stop(): Promise<void> }[] = [];
async function instance(label: string) {
  const created = await FixtureInstance.start({ label, root, scratch, encryption });
  owned.push(created);
  return created;
}

const step = (label: string) => console.log('STEP ' + label);
// Without a listener Electron quits with code 0 as soon as the phone window is destroyed during cleanup, before the failure is printed.
app.on('window-all-closed', () => undefined);
async function checkConsole(alpha: FixtureInstance, beta: FixtureInstance, threadId: string, localId: string) {
  // Only service discovery is simulated. Both backends, pairing, the proxy and the terminal are real.
  const dir = join(scratch, 'console');
  await mkdir(dir);
  const socket = hostSocketPath(dir),
    token = randomUUID();
  let stall = false;
  let stalledPeer: RpcPeer | undefined;
  const server = await listenHostChannel(socket, token, (peer) =>
    peer.handle('backend', async () => {
      if (stall) {
        stall = false;
        stalledPeer = peer;
        await new Promise<void>((resolve) => peer.onClose(resolve));
      }
      return { url: alpha.url, token: alpha.token, port: Number(new URL(alpha.url).port) };
    }),
  );
  let terminal: import('node-pty').IPty | undefined;
  let output = '';
  try {
    writeDiscovery(dir, {
      socket,
      token,
      pid: process.pid,
      level: 'serve',
      version: '1.0.0',
      startedAt: new Date().toISOString(),
    });
    const env = {
      ...process.env,
      PI_KIT_DATA_DIR: dir,
      PI_KIT_SMOKE: '1',
      ELECTRON_RUN_AS_NODE: '1',
      TERM: 'xterm-256color',
    };
    const cli = join(root, 'dist/apps/cli/pi-kit.cjs');
    const list = async (name: string) =>
      (
        await promisify(execFile)(process.execPath, [cli, 'console', '--machine', name, '--list'], {
          env,
          timeout: 12000,
        })
      ).stdout;
    assert.ok((await list('beta')).includes(threadId));
    assert.ok(!(await list('local')).includes(threadId));
    await assert.rejects(list('Gamma'), /Unknown machine/);
    const pty = createRequire(join(root, 'package.json'))('node-pty') as typeof import('node-pty');
    const start = (...args: string[]) => {
      output = '';
      const active = pty.spawn(process.execPath, [cli, 'console', '--machine', beta.id, ...args], {
        env,
        cwd: alpha.project,
        cols: 130,
        rows: 42,
      });
      terminal = active;
      active.onData((chunk) => (output += stripVTControlCharacters(chunk)));
      return new Promise<number>((resolve) => active.onExit(({ exitCode }) => resolve(exitCode)));
    };
    const see = async (label: string, keys?: string) => {
      if (keys) {
        output = '';
        terminal?.write(keys);
      }
      await until(async () => output.includes(label), label, 12000);
    };
    const cancel = start();
    await see('Select project');
    terminal?.write('\x1b');
    assert.equal(await cancel, 0);
    const fromPicker = start();
    await see('Select project');
    await see('Select thread', '\r');
    await see('Beta [remote', '\x1b[B\r');
    await see('ready');
    assert.ok(output.includes(threadId));
    terminal?.write('/quit\r');
    assert.equal(await fromPicker, 0);
    const quit = start('--resume', threadId);
    await see('ready');
    assert.ok(output.includes('Beta [remote'));
    output = '';
    await alpha.restart();
    await see('reconnecting');
    await see('ready');
    await see('ready', '!pwd > console-proof.txt\r');
    assert.equal((await readFile(join(beta.project, 'console-proof.txt'), 'utf8')).trim(), beta.project);
    await assert.rejects(access(join(alpha.project, 'console-proof.txt')));
    await see('Unknown thread on this machine', '/resume ' + localId + '\r');
    await see('Resume thread', '/switch\r');
    await see('Already on this thread', '\r');
    stall = true;
    await see('Loading…', '/machine\r');
    await until(async () => !!stalledPeer, 'picker host lookup');
    output = '';
    terminal?.write('\x1b');
    await until(async () => !!stalledPeer?.isClosed, 'cancelled lookup');
    await see('Unknown machine', '/machine Gamma\r');
    await see('Select machine', '/machine\r');
    await see('Select project', '\r');
    await see('Select thread', '\r');
    await see('Alpha [local]', '\x1b[B\r');
    await see('ready');
    assert.ok(output.includes(localId));
    await see('ready', '!pwd > console-proof.txt\r');
    assert.equal((await readFile(join(alpha.project, 'console-proof.txt'), 'utf8')).trim(), alpha.project);
    await see('Select project', '/machine Beta\r');
    await see('Select thread', '\r');
    await see('Beta [remote', '\x1b[B\r');
    await see('ready');
    assert.ok(output.includes(threadId));
    terminal?.write('/quit\r');
    assert.equal(await quit, 0);
    terminal = undefined;
    step('console lists, resumes and switches between paired and local owners');
  } catch (error) {
    throw new Error(String(error) + '\n' + output.slice(-1600), { cause: error });
  } finally {
    terminal?.kill();
    server.close();
  }
}

async function main() {
  await app.whenReady();
  let phone: BrowserWindow | undefined,
    targetId = '';
  try {
    const alpha = await instance('Alpha'),
      beta = await instance('Beta'),
      gamma = await instance('Gamma');
    targetId = beta.id;
    console.log('STEP three isolated instances, no Tailscale or OS keychain mutation');
    async function pair(a: typeof alpha, b: typeof beta) {
      const invitation = await a.owner('/api/instances/invitations', 'POST');
      await b.owner('/api/instances/connect', 'POST', { invitation: invitation.invitation, allowRelay: true });
      const manager = await a.owner('/api/instances'),
        request = manager.requests[0];
      assert.ok(request);
      const joiner = await b.owner('/api/instances');
      assert.equal(joiner.peers.find((peer: any) => peer.peerId === a.id).confirmationCode, request.confirmationCode);
      await a.owner(`/api/instances/requests/${request.pairId}/approve`, 'POST', { allowRelay: true });
      await until(
        async () =>
          (await b.owner('/api/instances')).peers.some((peer: any) => peer.peerId === a.id && peer.state === 'active'),
        'reciprocal confirmation',
      );
    }
    await pair(alpha, beta);
    await pair(beta, gamma);
    assert.equal((await alpha.owner(`/api/instances/${beta.id}/proxy/api/instance`)).instanceId, beta.id);
    assert.equal((await beta.owner(`/api/instances/${alpha.id}/proxy/api/instance`)).instanceId, alpha.id);
    const blocked = await fetch(
      alpha.url + `/api/instances/${beta.id}/proxy/api/instances/${gamma.id}/proxy/api/instance`,
      { headers: { authorization: `Bearer ${alpha.token}` } },
    );
    assert.equal(blocked.status, 403);
    const projects = await alpha.owner(`/api/instances/${beta.id}/projects`);
    assert.ok(projects.every((project: any) => project.instanceId === beta.id));
    const thread = await alpha.owner(`/api/instances/${beta.id}/proxy/api/threads`, 'POST', { cwd: beta.project });
    assert.equal(thread.instanceId, beta.id);
    await alpha.owner(`/api/instances/${beta.id}/proxy/api/threads/${thread.id}`, 'PATCH', { title: 'Only Beta' });
    const bash = await fetch(alpha.url + `/api/instances/${beta.id}/proxy/api/threads/${thread.id}/bash`, {
      method: 'POST',
      headers: { authorization: `Bearer ${alpha.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ command: 'pwd > owner-proof.txt' }),
      signal: AbortSignal.timeout(20000),
    });
    assert.equal(bash.status, 200, await bash.text());
    assert.equal((await readFile(join(beta.project, 'owner-proof.txt'), 'utf8')).trim(), beta.project);
    await assert.rejects(access(join(alpha.project, 'owner-proof.txt')));
    console.log('STEP reciprocal control, target-local execution and one-hop rejection');
    const local = await alpha.owner('/api/threads', 'POST', { cwd: alpha.project, title: 'Only Alpha' });
    await checkConsole(alpha, beta, thread.id, local.id);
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
        partition: 'instances-' + randomBytes(8).toString('hex'),
      },
    });
    phone.webContents.on('render-process-gone', (_event, details) =>
      console.log('EVENT render-process-gone ' + JSON.stringify(details)),
    );
    phone.webContents.on('did-fail-load', (_event, code, description, url) =>
      console.log(`EVENT did-fail-load ${code} ${description} ${url}`),
    );
    phone.webContents.session.setCertificateVerifyProc((request, callback) =>
      callback(/^(alpha|beta|gamma)\.fixture\.ts\.net$/.test(request.hostname) ? 0 : -3),
    );
    let leaked = false,
      crossOrigin = false;
    phone.webContents.session.webRequest.onBeforeSendHeaders((details, callback) => {
      if (
        Object.values(details.requestHeaders).some((value) =>
          [alpha.token, beta.token, gamma.token].some((token) => String(value).includes(token)),
        )
      )
        leaked = true;
      if (new URL(details.url).hostname.endsWith('.fixture.ts.net') && new URL(details.url).origin !== alpha.origin)
        crossOrigin = true;
      callback({ requestHeaders: details.requestHeaders });
    });
    const invitation = alpha.gateway.beginPairing();
    await phone.loadURL(invitation.url);
    step('pairing page loaded');
    await phone.webContents.executeJavaScript(`document.querySelector('form').requestSubmit()`);
    await until(async () => alpha.gateway.status().requests.length === 1, 'phone request');
    step('phone requested');
    const deviceId = alpha.gateway.status().requests[0].id;
    alpha.gateway.approve(deviceId);
    await until(
      async () =>
        new URL(phone!.webContents.getURL()).pathname === '/' &&
        (await phone!.webContents.executeJavaScript(`!!document.querySelector('pk-thread-sidebar')`)),
      'approved PWA',
    );
    step('approved PWA');
    const inboxPage = phone.webContents;
    await gamma.owner('/api/threads', 'POST', { cwd: gamma.project, title: 'Only Gamma' });
    // Switching just the conversation must keep the original document and sidebar.
    const run = (source: string) => inboxPage.executeJavaScript(source);
    const peerRow = `document.querySelector('.machine-thread[data-thread="${thread.id}"]')`;
    await until(() => run("!!document.querySelector('[data-testid=unified-view]')"), 'Unified view available');
    await run(
      `document.querySelector('#t-threads').checked=true;document.querySelector('[data-testid=unified-view]').click()`,
    );
    await until(() => run(`!!${peerRow}`), 'Beta in the unified sidebar');
    const before = await run(`(() => {
      const field = document.querySelector('#thread-search');
      field.value='Only Beta';
      field.dispatchEvent(new Event('input',{bubbles:true}));
      return performance.timeOrigin;
    })()`);
    await run(`${peerRow}.click()`);
    await until(
      () =>
        run(`(() => {
      const pane = document.querySelector('[data-testid=cloud-thread-pane]')?.contentDocument;
      return pane?.querySelector('[data-testid=chat-header] h1')?.textContent.trim()==='Only Beta' &&
        !pane.querySelector('pk-thread-sidebar') && ${peerRow}?.getAttribute('aria-current')==='true';
    })()`),
      'paired thread in its own conversation pane',
    );
    assert.equal(await run('performance.timeOrigin'), before);
    assert.equal(await run("document.querySelector('#thread-search').value"), 'Only Beta');
    await run(`document.querySelector('[data-testid=cloud-return]').click();
      document.querySelector('[data-testid=unified-view]').click();
      const field = document.querySelector('#thread-search');
      field.value='';field.dispatchEvent(new Event('input',{bubbles:true}));`);
    step('Unified paired thread preserved the sidebar and filter');
    // The test adapter is a Unix executable inside Beta's isolated home. Never use an installed agent.
    let approvalId: string | undefined;
    if (process.platform !== 'win32') {
      const bin = join(scratch, beta.label, 'home', '.local', 'bin');
      await mkdir(bin, { recursive: true });
      const fixture = pathToFileURL(join(root, 'apps/backend/src/agui/testing/fixtures/agent.mjs')).href;
      await writeFile(join(bin, 'codex-acp'), `#!/usr/bin/env node\nimport(${JSON.stringify(fixture)});\n`, {
        mode: 0o700,
      });
      const external = await beta.owner('/api/threads', 'POST', {
        cwd: beta.project,
        title: 'Beta permission',
        harness: { kind: 'acp', agentId: 'codex' },
      });
      approvalId = external.id;
      const response = await beta.call('/api/copilotkit/agent/pi/run', 'POST', {
        threadId: approvalId,
        runId: randomUUID(),
        messages: [{ id: randomUUID(), role: 'user', content: 'ask' }],
        context: [],
        state: {},
        tools: [],
        forwardedProps: {},
      });
      assert.equal(response.status, 200);
      assert.match(String(response.value), /Allow once/);
    }
    await inboxPage.executeJavaScript(`
      document.querySelector('#t-threads').checked=true;
      document.querySelector('[data-testid="open-inbox"]').click();
    `);
    await until(
      async () => await inboxPage.executeJavaScript(`!!document.querySelector('[data-testid="inbox-all"]')`),
      'inbox opens',
    );
    if (approvalId) {
      const selector = `[data-testid="thread-inbox"] [data-owner="${beta.id}"][data-thread="${approvalId}"] .choices button`;
      await until(
        async () =>
          inboxPage.executeJavaScript(`document.querySelector('${selector}')?.textContent.includes('Allow once')`),
        'phone sees Beta ACP approval',
      );
      await inboxPage.executeJavaScript(`document.querySelector('${selector}').click()`);
      await until(async () => {
        const wire = await readFile(join(beta.project, 'wire.log'), 'utf8');
        return wire.includes('"optionId":"ok:17"') && !(await beta.owner('/api/threads/' + approvalId)).waiting;
      }, 'phone answers the native Beta approval');
      assert.equal(
        (await readFile(join(beta.project, 'wire.log'), 'utf8')).split('"method":"session/prompt"').length - 1,
        1,
      );
      assert.ok(await inboxPage.executeJavaScript(`!!document.querySelector('[data-testid="thread-inbox"]')`));
      step('answered an ACP approval through the paired entry without switching hosts');
    }
    await inboxPage.executeJavaScript(`document.querySelector('[data-testid="inbox-all"]').click()`);
    await until(
      async () =>
        await inboxPage.executeJavaScript(`(() => {
      const inbox = document.querySelector('[data-testid="thread-inbox"]');
      return inbox?.querySelector('[data-owner="${alpha.id}"][data-thread="${local.id}"]')?.textContent.includes('Only Alpha') &&
        inbox?.querySelector('[data-owner="${beta.id}"][data-thread="${thread.id}"]')?.textContent.includes('Only Beta') &&
        !inbox.querySelector('[data-owner="${gamma.id}"]') && inbox.scrollWidth <= inbox.clientWidth + 1;
    })()`),
      'one inbox with both authorized hosts',
    );
    step('combined inbox before switching hosts');
    await inboxPage.executeJavaScript(
      `document.querySelector('[data-owner="${beta.id}"][data-thread="${thread.id}"] > button').click()`,
    );
    await until(
      async () =>
        await phone!.webContents.executeJavaScript(
          `document.querySelector('[data-testid="active-environment"]')?.textContent.includes('Beta') && document.body.textContent.includes('Only Beta')`,
        ),
      'PWA remote owner',
    );
    step('PWA remote owner');
    assert.equal(
      await phone.webContents.executeJavaScript(
        `(async()=>{const {token}=await fetch('/phone/session').then(r=>r.json());return (await fetch('/api/instances/${gamma.id}/proxy/api/instance',{headers:{authorization:'Bearer '+token}})).status})()`,
      ),
      403,
    );
    await phone.webContents.executeJavaScript(
      `document.querySelector('#t-threads').checked=true; document.querySelector('[data-testid="add-project"]').click()`,
    );
    await until(
      async () =>
        await phone!.webContents.executeJavaScript(`!!document.querySelector('[data-testid="project-environment"]')`),
      'project chooser',
    );
    step('project chooser');
    assert.equal(
      await phone.webContents.executeJavaScript(`document.querySelector('[data-testid="project-environment"]').value`),
      alpha.id,
      'fresh Add/Open remains entry-local even while viewing Beta',
    );
    assert.equal(
      await phone.webContents.executeJavaScript(`document.documentElement.scrollWidth <= innerWidth + 1`),
      true,
    );
    await phone.webContents.executeJavaScript(`document.querySelector('[data-testid="project-cancel"]').click()`);
    await beta.restart();
    step('beta restarted');
    await until(
      async () => (await alpha.owner(`/api/instances/${beta.id}/proxy/api/instance`)).instanceId === beta.id,
      'target restart',
    );
    await alpha.restart();
    await phone.reload();
    step('alpha restarted');
    await until(
      async () =>
        await phone!.webContents.executeJavaScript(
          `document.body.textContent.includes('Only Beta') && !!document.querySelector('[data-testid="active-environment"]')`,
        ),
      'entry restart without pairing',
    );
    assert.equal(alpha.gateway.status().devices[0].id, deviceId);
    await beta.owner(`/api/instances/${alpha.id}`, 'DELETE');
    await until(
      async () =>
        (await alpha.owner('/api/instances')).peers.find((peer: any) => peer.peerId === beta.id)?.state === 'revoked',
      'bilateral unpair',
    );
    assert.equal(leaked, false, 'backend master tokens never enter PWA requests');
    assert.equal(crossOrigin, false, 'PWA credentials stay at its entry origin');
    console.log(
      'PASS reciprocal instances: TLS/JWS/IPC, target execution, project-first PWA, one hop, restart, revocation and token isolation',
    );
  } catch (error) {
    console.error(error);
    if (phone && !phone.isDestroyed()) {
      console.log('PAGE URL ' + phone.webContents.getURL());
      console.log(
        'PAGE TEXT ' +
          JSON.stringify(
            await phone.webContents.executeJavaScript('document.body.innerText.slice(0, 600)').catch(String),
          ),
      );
      console.log(
        'PAGE PROXY ' +
          JSON.stringify(
            await phone.webContents
              .executeJavaScript(
                `(async()=>{const s=await fetch('/phone/session');if(!s.ok)return 'session '+s.status;const {token}=await s.json();const r=await fetch(location.pathname.replace(/[/]$/,'')+'/api/instances/${targetId}/proxy/api/threads',{headers:{authorization:'Bearer '+token}});return r.status+' '+(await r.text()).slice(0,300)})()`,
              )
              .catch(String),
          ),
      );
    }
    throw error;
  } finally {
    phone?.destroy();
    for (const item of owned.reverse()) await item.stop();
  }
}
main().then(
  () => app.exit(0),
  (error) => {
    process.stderr.write(String(error instanceof Error ? error.stack : error) + '\n', () => app.exit(1));
  },
);
