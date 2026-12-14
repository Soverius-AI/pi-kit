import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { _electron } from 'playwright';
import { createWorld, root } from '../../e2e/support/env.mjs';
import { Poll } from '../support/index.mjs';

/** A fresh desktop profile and the actual Cloud account partition, with trust limited to the fixture certificate. */
export async function verifyDesktopSignIn({ relay, managed, desktop, threadId, password, cert }) {
  const profile = createWorld({
    offline: true,
    setup: ({ base, data }) => {
      mkdirSync(join(base, 'home'));
      mkdirSync(join(data, 'cloud-host'), { recursive: true });
      writeFileSync(
        join(data, 'cloud-host', 'connection.json'),
        JSON.stringify({ id: desktop.id, origin: relay, key: desktop.connectorKey }),
      );
    },
  });
  let app;
  try {
    const env = {
      ...process.env,
      ...profile.env,
      HOME: join(profile.base, 'home'),
      NODE_EXTRA_CA_CERTS: cert,
      PI_KIT_SMOKE: '1',
      LANG: 'en_US.UTF-8',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({ args: [join(root, 'dist/apps/desktop/main.cjs'), '--lang=en-US'], env });
    const partition = 'persist:pi-kit-cloud-' + createHash('sha256').update(relay).digest('hex');
    const pem = readFileSync(cert, 'utf8').replace(/\s/g, '');
    await app.evaluate(
      ({ session }, { partition, pem }) => {
        const account = session.fromPartition(partition);
        account.setCertificateVerifyProc(({ hostname, certificate }, done) =>
          done(['127.0.0.1', 'localhost'].includes(hostname) && certificate.data.replace(/\s/g, '') === pem ? 0 : -3),
        );
        // Never send a fixture login to a third party.
        account.webRequest.onBeforeRequest(({ url }, done) =>
          done({ cancel: !['localhost', '127.0.0.1'].includes(new URL(url).hostname) }),
        );
      },
      { partition, pem },
    );
    const page = await Poll.until('desktop window', () =>
      app.windows().find((p) => p.url().startsWith('app://pi-kit/') && !p.url().includes('__ui-storage')),
    );
    await page.waitForSelector('pk-root .pk-shell');
    await page.getByRole('button', { name: 'Trust once', exact: true }).click();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    console.info('Desktop ready for Cloud login.');
    const picker = page.getByTestId('active-environment');
    const loginWindow = async () => {
      if (!(await page.getByTestId('environment-menu').isVisible())) await picker.click();
      await page.getByRole('button', { name: 'Sign in to pi-kit Cloud' }).waitFor();
      const popup = app.waitForEvent('window');
      await page.getByRole('button', { name: 'Sign in to pi-kit Cloud' }).click();
      const login = await popup;
      await login.locator('.pk-auth-card #social-google').waitFor();
      await login.getByRole('heading', { name: 'Sign in to your workspace' }).waitFor();
      return login;
    };
    const first = await loginWindow();
    if (process.env.PI_KIT_REMOTE_CAPTURE_DIR)
      await first.screenshot({ path: join(process.env.PI_KIT_REMOTE_CAPTURE_DIR, 'login.png') });
    const google = first.waitForRequest((url) => url.url().startsWith('https://accounts.google.com/'));
    await first.locator('#social-google').click({ noWaitAfter: true });
    assert.equal(new URL((await google).url()).searchParams.get('client_id'), 'desktop-fixture');
    await first.close();
    const login = await loginWindow();
    const destinations = [];
    login.on('framenavigated', (frame) => {
      if (frame === login.mainFrame()) destinations.push(new URL(frame.url()).pathname);
    });
    await login.locator('input[name="username"]').fill('viewer');
    const field = login.locator('input[name="password"]');
    await field.fill(password);
    await Promise.all([login.waitForEvent('close'), field.press('Enter')]);
    assert.ok(!destinations.includes('/'));
    assert.equal(app.windows().length, 1);
    console.info('Verified branded sign-in, Google broker redirect, cancellation and return to the desktop.');
    if (!(await page.getByTestId('environment-menu').isVisible())) await picker.click();
    await page.getByRole('button', { name: 'Unified view' }).click();
    if (await page.getByTestId('environment-menu').isVisible()) await picker.click();
    const group = page.getByTestId('machine-group').filter({ hasText: 'Team workstation' });
    const row = group.locator('[data-thread="' + threadId + '"]');
    // Pin state only comes from the authenticated thread summary, never the directory.
    await row.getByTestId('thread-pinned').waitFor();
    const pin = row.getByTestId('thread-pin');
    await row.hover();
    await pin.click();
    await row.locator('[data-testid=thread-pin][aria-pressed=false]').waitFor({ state: 'attached' });
    await row.locator('summary.more').click();
    await row.getByRole('button', { name: 'Rename', exact: true }).click();
    await row.locator('input').fill('Edited from Unified view');
    await row.locator('input').press('Enter');
    await row.getByText('Edited from Unified view', { exact: true }).waitFor();
    console.info('Verified unpin and rename on the team workstation.');
    const sidebar = await page.getByTestId('projects').elementHandle();
    await row.click();
    await page.getByTestId('cloud-active').waitFor();
    const pane = await Poll.until('the selected conversation', () =>
      app.evaluate(async ({ BrowserWindow }, host) => {
        const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('app://pi-kit'));
        const view = w.contentView.children.find((v) => v.webContents?.getURL().includes('/workbench/' + host));
        if (
          !view ||
          !(await view.webContents.executeJavaScript(
            '!!document.querySelector("pk-chat") && !document.querySelector("pk-thread-sidebar") && !window.piKit',
          ))
        )
          return;
        return { x: view.getBounds().x, thread: new URL(view.webContents.getURL()).searchParams.get('thread') };
      }, managed.id),
    );
    assert.equal(pane.thread, threadId);
    assert.ok(pane.x > 0);
    assert.ok(await sidebar.evaluate((el) => el.isConnected));
    await page.getByTestId('filter-menu').click();
    await page.getByTestId('unified-view').waitFor();
    assert.ok(
      await app.evaluate(
        ({ BrowserWindow }, host) =>
          BrowserWindow.getAllWindows()
            .find((w) => w.webContents.getURL().startsWith('app://pi-kit'))
            .contentView.children.find((v) => v.webContents?.getURL().includes('/workbench/' + host))
            ?.getVisible(),
        managed.id,
      ),
    );
    // The native details element becomes visible before its toggle event mounts the keyboard handler.
    await page.locator('.pk-viewport-menu [data-testid="unified-view"]').press('Escape');
    await page.getByTestId('unified-view').waitFor({ state: 'hidden' });
    console.info('Verified the team thread, preview and filter menu in the original desktop sidebar.');
    await row.hover();
    await row.getByTestId('thread-archive').click();
    await row.waitFor({ state: 'detached' });
    await page.getByTestId('cloud-active').waitFor({ state: 'hidden' });
    await page.getByTestId('filter-menu').click();
    await page.getByRole('menuitemcheckbox', { name: 'Show archived threads' }).click();
    await row.hover();
    await row.getByTestId('thread-archive').click();
    await row.locator('[data-testid=thread-archive][aria-label=Archive]').waitFor({ state: 'attached' });
    await row.locator('summary.more').click();
    await row.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByTestId('confirm-delete').click();
    await row.waitFor({ state: 'detached' });
    console.info('Verified archive, restore and confirmed deletion of the scratch thread.');
  } finally {
    await app?.close();
    profile.dispose();
  }
}
