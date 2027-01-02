// End to end: the first-run onboarding on a machine that never ran pi. The backend this file starts is its own (an empty agent folder, an empty data
// folder, `PI_OFFLINE`, no real keychain); the page is the shared renderer pointed at it. The model is the local llama-swap every e2e test uses; nothing else is reached.
//
// "Connect a model" is its own screen: the local server this machine runs leads, the other ways are a quiet list, no provider is singled out. Once a model
// answers, the screen names it; "Choose a folder" opens the real chat and the flow is over. Verify the detected local model, the API-key workflow, the default
// model, the first answer in the ordinary chat, repeat setup on a working machine, and skip with an isolated profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { env, openApp } from './support/app.mjs';
import { createWorld, isUp, root } from './support/env.mjs';

const PORT = Number(new URL(env.api).port) + 17;
const API = `http://127.0.0.1:${PORT}`;
// The local server the app finds by scanning: the real one, not the proxy scripts/e2e.mjs puts in front of it.
const MODEL_URL = process.env.E2E_UPSTREAM_MODEL_URL ?? process.env.E2E_MODEL_URL ?? 'http://127.0.0.1:8080/v1';

let world;
let backend;
let app;
let logFd;

/** A request against this file's own backend, with its dev token. */
async function call(path, init = {}) {
  const { token } = await (await fetch(`${API}/api/dev/token`, { headers: { Origin: env.base } })).json();
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      ...init.headers,
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  return res.json();
}

const readJson = (name) => JSON.parse(readFileSync(join(world.agent, name), 'utf8'));
/** pi's settings.json, or nothing before pi-kit wrote one. */
const settingsJson = () => (existsSync(join(world.agent, 'settings.json')) ? readJson('settings.json') : {});
const flow = () => app.page.getByTestId('onboarding');

before(async () => {
  world = createWorld({ fresh: true, onboarding: true, offline: true });
  logFd = openSync(join(world.base, 'onboarding-backend.log'), 'w');
  backend = spawn('node', ['dist/apps/backend/main.js'], {
    cwd: root,
    env: {
      ...process.env,
      ...world.env,
      NODE_ENV: 'development',
      PI_KIT_PORT: String(PORT),
      PI_KIT_ORIGIN: env.base,
      PI_KIT_VERSION: '0.0.0-e2e',
    },
    stdio: ['ignore', logFd, logFd],
    detached: true,
  });
  const deadline = Date.now() + 60_000;
  while (!(await isUp(`${API}/api/dev/token`, { Origin: env.base }))) {
    if (Date.now() > deadline) throw new Error('The onboarding test backend did not start.');
    await new Promise((r) => setTimeout(r, 300));
  }
  app = await openApp({ backend: API });
});

after(async () => {
  await app?.close();
  try {
    process.kill(-backend.pid, 'SIGKILL');
  } catch {
    // gone already
  }
  if (logFd !== undefined) closeSync(logFd);
  world?.dispose();
});

describe('first-run onboarding', () => {
  it('detects a machine that has no model: no provider, the local server, the pi that runs the sessions', async () => {
    const info = await call('/api/setup');
    assert.equal(info.needsSetup, true);
    assert.deepEqual(info.providers, []);
    assert.equal(info.existingSetupWorks, false);
    assert.equal(info.agentDir.path, world.agent);
    assert.deepEqual(info.agentDir.auth, []);
    assert.equal(info.agentDir.hasModelsJson, false);
    assert.ok(info.pi.version.match(/^\d+\.\d+\.\d+/), `pi version ${info.pi.version}`);
    assert.ok(
      info.localServers.some((s) => s.baseUrl === MODEL_URL.replace(/\/$/, '') && s.models.length > 0),
      `the local server is found: ${JSON.stringify(info.localServers)}`,
    );
    assert.equal(info.autoOpenOff, false);
  });

  it('opens by itself on "Connect a model": the local server leads, no provider is singled out, the escapes are quiet', async () => {
    await flow().waitFor();
    assert.equal((await flow().locator('h1').innerText()).trim(), 'Connect a model');
    const details = flow().getByText('Technical details', { exact: true });
    await details.waitFor();
    assert(!(await flow().getByTestId('found').isVisible()));
    await details.click();
    await flow().getByTestId('found').getByText('bundled').waitFor();
    assert.match(await flow().getByTestId('found').innerText(), /llama-swap|Ollama|local server/);
    await details.click();
    await flow().getByTestId('get-model').waitFor();
    // The detected server is the one highlighted way; the rest wait in a list. Nothing is recommended, no provider has a row of its own.
    assert.match(await flow().getByTestId('use-local').innerText(), /^Use (llama-swap|Ollama|a local server)/);
    assert.equal(await flow().locator('.ob-choice').count(), 1);
    assert.equal(
      await flow()
        .getByText(/recommended/i)
        .count(),
      0,
    );
    assert.equal(await flow().getByTestId('model-summary').count(), 0);
    assert.equal(await flow().getByTestId('continue').count(), 0);
    // One column that fits: no clipped content, no hidden escape, no horizontal scroll on narrow or short windows.
    const viewport = app.page.viewportSize();
    for (const [width, height] of [
      [375, 560],
      [900, 640],
    ]) {
      await app.page.setViewportSize({ width, height });
      assert.equal(await flow().getByTestId('skip-setup').isVisible(), true);
      assert.equal(await flow().evaluate((el) => el.scrollWidth <= el.clientWidth), true);
      assert.equal(
        await flow()
          .locator('.ob-card')
          .evaluate((card) => card.getBoundingClientRect().width <= 480),
        true,
        'the column stays narrow',
      );
    }
    await app.page.setViewportSize(viewport);
  });

  it('lists every sign-in provider once with space for the dropdown arrow on the trailing side', async () => {
    const accounts = (await call('/api/pi-settings/providers')).filter((p) => p.methods.includes('oauth'));
    const toggle = flow().getByTestId('choose-account');
    await toggle.click();
    try {
      const picker = flow().getByTestId('account-picker');
      assert.equal(await picker.inputValue(), '');
      const choices = await picker.evaluate((el) => [...el.options].map((o) => o.value).filter(Boolean));
      assert.deepEqual(
        choices,
        accounts.map((p) => p.id),
      );
      for (const dir of ['ltr', 'rtl']) {
        const spacing = await picker.evaluate((el, direction) => {
          el.dir = direction;
          const style = getComputedStyle(el);
          return {
            start: parseFloat(style.paddingInlineStart),
            end: parseFloat(style.paddingInlineEnd),
            fits: el.scrollWidth <= el.clientWidth,
            icon: style.backgroundImage,
            chevron: style.getPropertyValue('--pk-icon-chevron-down').trim(),
          };
        }, dir);
        assert.ok(spacing.fits && spacing.start >= 8 && spacing.end >= spacing.start + 20, dir);
        assert.ok(spacing.chevron, 'the design system provides a down arrow');
        assert.equal(spacing.icon, spacing.chevron, 'the dropdown uses the shared icon in both directions');
      }
    } finally {
      await toggle.click();
    }
  });

  it('adds the local server in one click: pi’s models.json gets the provider and its models, and the screen names the model', async () => {
    const models = (await (await fetch(`${MODEL_URL}/models`)).json()).data.map((m) => m.id);
    await flow().getByTestId('use-local').click();
    await flow().getByTestId('model-summary').waitFor();
    assert.ok((await flow().getByTestId('model-name').innerText()).trim().length > 0, 'the model is named');
    assert.equal(await flow().getByTestId('get-model').count(), 0, 'the ways to connect make room for the named model');
    assert.equal(await flow().getByTestId('continue').isEnabled(), true);
    // pi has no default yet: the screen suggests one and writes nothing until the person goes on.
    assert.equal(settingsJson().defaultModel, undefined);
    await flow().getByTestId('add-provider').click();
    await flow()
      .getByTestId('card-status')
      .filter({ hasText: /configured in models.json/ })
      .waitFor();
    const file = readJson('models.json');
    const provider = Object.values(file.providers)[0];
    assert.equal(provider.baseUrl.replace(/\/$/, ''), MODEL_URL.replace(/\/$/, ''));
    assert.equal(provider.api, 'openai-completions');
    assert.deepEqual(provider.models.map((m) => m.id).sort(), [...models].sort());
  });

  it('opens the shared model library and engine setup without running a benchmark or inference', async () => {
    await flow().getByTestId('local-more').click();
    const wizard = flow().getByTestId('local-runtime-wizard');
    await wizard.getByRole('tab', { name: 'Engines', exact: true }).click();
    await wizard.getByRole('region', { name: 'llama-swap setup', exact: true }).waitFor();
    const initial = await call('/api/setup/local-runtime');
    assert.equal(initial.job, undefined, 'opening setup is read-only');
    await wizard.getByTestId('model-directory').fill(world.base);
    await wizard.getByRole('button', { name: 'Check folder and engines' }).click();
    await pollUntil(
      async () => !(await wizard.getByRole('button', { name: 'Check folder and engines' }).isDisabled()),
      'folder discovery finished',
    );
    await wizard.getByRole('tab', { name: /^Your models/ }).click();
    assert.equal(await wizard.getByTestId('local-context').count(), 0);
    assert.equal(await wizard.getByRole('button', { name: /bench|Measure speed/ }).count(), 0);
    await flow().getByTestId('local-more').click();
    await wizard.waitFor({ state: 'detached' });
  });

  it('keeps focus in the API key dialog and returns it to setup on Escape', async () => {
    const trigger = flow().getByTestId('add-key-card');
    const dialog = app.page.getByTestId('key-workflow');
    await trigger.click();
    await dialog.waitFor();
    for (const key of ['Shift+Tab', 'Tab', 'Shift+Tab']) {
      await app.page.keyboard.press(key);
      assert.ok(await dialog.evaluate((node) => node.contains(document.activeElement)), key);
    }
    await app.page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.ok(await trigger.evaluate((node) => node === document.activeElement));
  });

  it('adds an API key through the workflow: auth.json (0600) holds it, the screen shows provider and store, never the key', async () => {
    const key = 'sk-or-v1-0123456789abcdef0123456789abcdef0123456789abcdef7e57';
    await flow().getByTestId('add-key-card').click();
    const wf = app.page.getByTestId('key-workflow');
    await wf.getByRole('button', { name: 'OpenRouter' }).click();
    await wf.getByRole('button', { name: 'Next' }).click();
    await wf.getByRole('button', { name: 'I have a key' }).click();
    const field = wf.getByLabel('Paste the key');
    await wf.getByText('Asking pi to sign in').waitFor({ state: 'detached' });
    assert.equal(await field.getAttribute('type'), 'password', 'the key field is a password field');
    assert.equal(await wf.getByRole('button', { name: /show|reveal/i }).count(), 0, 'there is no reveal toggle');
    await field.fill(key);
    await wf.getByTestId('validate-save').click();
    await wf.getByTestId('key-result').waitFor();
    // PI_OFFLINE: pi-kit makes no request; the card says "not checked", not "validated".
    assert.equal((await wf.getByTestId('key-status').innerText()).trim(), 'not checked');
    await wf.getByTestId('key-done').click();
    // The scratch world has a credential store, so the key is kept there and the line names the store, not the key's last four.
    await flow()
      .getByTestId('card-status')
      .filter({ hasText: /OpenRouter key/ })
      .waitFor();
    const auth = readJson('auth.json');
    assert.equal(auth.openrouter.type, 'api_key');
    assert.equal(statSync(join(world.agent, 'auth.json')).mode & 0o777, 0o600);
    // The key is nowhere in what the page shows or what the backend says about providers.
    const page = await app.page.content();
    assert.equal(page.includes(key), false, 'the page never holds the key');
    assert.equal(JSON.stringify(await call('/api/pi-settings')).includes(key), false, 'no endpoint returns the key');
    assert.equal(JSON.stringify(await call('/api/setup')).includes(key), false);
  });

  it('names the model and lets you change it: the choice lands in pi’s settings.json, nothing else does, and the panel keeps its insets', async () => {
    const summary = flow().getByTestId('model-summary');
    await flow().getByTestId('change-model').click();
    const select = flow().getByTestId('default-model');
    await select.waitFor();
    // No advanced settings here: effort, pins and compaction live in Settings.
    assert.equal(await flow().getByTestId('default-effort').count(), 0);
    assert.equal(await flow().getByTestId('pinned-models').count(), 0);
    assert.equal(await flow().getByTestId('auto-compaction').count(), 0);
    for (const width of [375, 900]) {
      await app.page.setViewportSize({ width, height: 720 });
      assert.equal(
        await summary.evaluate((panel) => {
          const card = panel.getBoundingClientRect();
          return (
            panel.scrollWidth <= panel.clientWidth &&
            [...panel.querySelectorAll('select')].every((el) => el.scrollWidth <= el.clientWidth) &&
            [...panel.querySelectorAll('select,button,.nm')].every((el) => {
              const rect = el.getBoundingClientRect();
              return rect.left >= card.left + 12 && rect.right <= card.right - 12;
            })
          );
        }),
        true,
        'the model panel keeps an inset on both sides',
      );
    }
    await app.page.setViewportSize({ width: 1280, height: 800 });
    await app.page.waitForFunction(() => document.querySelector('[data-testid="default-model"]')?.value);
    const local = await select.evaluate((el, preferred) => {
      const options = [...el.options]
        .map((o) => o.value)
        .filter((v) => !v.startsWith('openrouter/') && !v.startsWith('pi/'));
      return options.find((v) => preferred && v.endsWith('/' + preferred)) ?? options[0];
    }, process.env.E2E_MODEL_ID);
    await select.selectOption(local);
    const [provider, ...rest] = local.split('/');
    assert.ok(provider && rest.length);
    assert.equal(await select.inputValue(), local);
    await pollUntil(() => settingsJson().defaultModel === rest.join('/'), 'the chosen model is pi’s default');
    assert.equal(readJson('settings.json').defaultProvider, provider);
    assert.equal(readJson('settings.json').enabledModels, undefined, 'no pins were written');
    const selected = (await flow().getByTestId('model-name').innerText()).trim();
    assert.ok(selected, 'the chosen model is named');
    await flow().getByTestId('continue').click();
    await flow().getByTestId('trust-note').waitFor();
    assert.equal((await flow().getByTestId('folder-model').locator('strong').innerText()).trim(), selected);
  });

  it('opens a scratch folder: a new empty folder in pi-kit’s data folder becomes a project, and the flow is over', async () => {
    const checks = [];
    const record = (request) => {
      if (new URL(request.url()).pathname === '/api/setup/ready') checks.push(request.url());
    };
    app.page.on('request', record);
    await flow().getByTestId('scratch-folder').click();
    await flow().waitFor({ state: 'detached' });
    const workspaces = await call('/api/workspaces');
    const opened = workspaces.find((w) => w.cwd.startsWith(join(world.data, 'scratch')));
    assert.ok(opened && existsSync(opened.cwd), 'the new folder is a known project');
    await pollUntil(async () => (await call('/api/setup')).onboarding?.state === 'completed', 'setup completed');
    app.page.off('request', record);
    assert.deepEqual(checks, [], 'opening chat sends no readiness request');
  });

  it('ends in the ordinary chat: nothing of the setup above it, no probe, and a real prompt gets a real answer', async () => {
    assert.equal(await app.page.getByTestId('onboarding-strip').count(), 0, 'nothing of the setup sits above the chat');
    assert.equal(await app.page.getByTestId('ready-chip').count(), 0, 'no readiness check is claimed');
    assert.equal(await app.page.getByTestId('suggested-prompt').count(), 0, 'no scripted first prompts');
    const box = app.page.getByLabel('Message to pi');
    await box.waitFor();
    await box.fill('Reply with the single word pong.');
    await box.press('Enter');
    await app.page.locator('pk-transcript pk-prose').first().waitFor();
    await app.page.getByTestId('stop').waitFor({ state: 'detached' });
    assert.ok(
      (await app.page.locator('pk-transcript pk-prose').allInnerTexts()).join('').trim().length > 0,
      'pi answered',
    );
  });

  it('stays closed after a reload', async () => {
    await app.page.reload();
    await app.page.waitForSelector('pk-root .pk-shell');
    await app.page.waitForTimeout(1500);
    assert.equal(await flow().count(), 0);
  });

  it('/setup on a machine that works lands on the folder with its model named; Change leads back; nothing in pi’s folder changes', async () => {
    const before = readFileSync(join(world.agent, 'settings.json'), 'utf8');
    await app.page.getByLabel('Message to pi').fill('/setup');
    await app.page.getByRole('option', { name: /^\/setup/ }).click();
    await flow().waitFor();
    await flow().getByTestId('folder-model').waitFor();
    const selected = (await flow().getByTestId('folder-model').locator('strong').innerText()).trim();
    assert.ok(selected);
    assert.equal(await flow().getByTestId('get-model').count(), 0);
    await flow().getByTestId('change-model').click();
    await flow().getByTestId('model-summary').waitFor();
    assert.equal((await flow().getByTestId('model-name').innerText()).trim(), selected);
    assert.equal(
      await flow().getByTestId('get-model').count(),
      0,
      'the ways to connect wait behind "Connect another provider"',
    );
    await flow().getByTestId('add-provider').click();
    await flow().getByTestId('get-model').waitFor();
    assert.equal(await flow().getByTestId('radius-sign-in').count(), 0, 'no provider has a row of its own');
    await flow().getByTestId('continue').click();
    await flow().getByTestId('trust-note').waitFor();
    await flow().getByTestId('skip-folder').click();
    await flow().waitFor({ state: 'detached' });
    assert.equal(readFileSync(join(world.agent, 'settings.json'), 'utf8'), before, 'nothing in pi’s folder changed');
  });

  it('gives the project trust prompt focus only after setup has finished saving', async () => {
    const project = join(world.base, 'untrusted');
    const skill = join(project, '.pi', 'skills', 'example');
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, 'SKILL.md'), '---\nname: example\ndescription: An example skill\n---\nExample\n');
    const { page } = app;
    await page.getByLabel('Message to pi').fill('/setup');
    await page.getByRole('option', { name: /^\/setup/ }).click();
    await flow().getByTestId('folder-path').fill(project);
    const trust = page.getByRole('dialog', { name: 'Trust this folder?' });
    const save = Promise.withResolvers();
    await page.route(
      '**/api/setup/state',
      async (route) => {
        await save.promise;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      const saving = page.waitForRequest('**/api/setup/state');
      await flow().getByTestId('open-folder').click();
      await saving;
      assert.equal(await flow().getAttribute('aria-busy'), 'true');
      assert.equal(await page.locator('pk-trust-dialog dialog').count(), 0);
    } finally {
      save.resolve();
    }
    await trust.waitFor();
    assert.equal(await flow().count(), 0);
    await page.waitForFunction(() => document.activeElement?.closest('pk-trust-dialog'));
    await page.keyboard.press('Tab');
    assert.ok(await trust.evaluate((dialog) => dialog.contains(document.activeElement)));
    await trust.getByRole('button', { name: 'Skip this time' }).click();
    await trust.waitFor({ state: 'detached' });
  });

  it('skipping leaves a skipped record: with no model it does not open by itself again', async () => {
    // A second, empty machine: the same backend code, nothing configured.
    const second = createWorld({ fresh: true, onboarding: true, offline: true });
    const port = PORT + 1;
    const fd = openSync(join(second.base, 'backend.log'), 'w');
    const child = spawn('node', ['dist/apps/backend/main.js'], {
      cwd: root,
      env: {
        ...process.env,
        ...second.env,
        NODE_ENV: 'development',
        PI_KIT_PORT: String(port),
        PI_KIT_ORIGIN: env.base,
        PI_KIT_VERSION: '0.0.0-e2e',
      },
      stdio: ['ignore', fd, fd],
      detached: true,
    });
    const deadline = Date.now() + 60_000;
    while (!(await isUp(`http://127.0.0.1:${port}/api/dev/token`, { Origin: env.base }))) {
      if (Date.now() > deadline) throw new Error('The second backend did not start.');
      await new Promise((r) => setTimeout(r, 300));
    }
    const other = await openApp({ backend: `http://127.0.0.1:${port}` });
    try {
      await other.page.getByTestId('onboarding').waitFor();
      await other.page.getByTestId('skip-setup').click();
      await other.page.getByTestId('onboarding').waitFor({ state: 'detached' });
      await other.page.reload();
      await other.page.waitForSelector('pk-root .pk-shell');
      await other.page.waitForTimeout(1500);
      assert.equal(
        await other.page.getByTestId('onboarding').count(),
        0,
        'skipped: it stays closed although there is still no model',
      );
    } finally {
      await other?.close();
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // gone
      }
      closeSync(fd);
      second.dispose();
    }
  });
});

async function pollUntil(check, what, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (await check()) return;
    } catch {
      // not yet
    }
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}
