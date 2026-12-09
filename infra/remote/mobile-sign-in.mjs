import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

export class MobileSignIn {
  static async verify({ browser, relay, password, teamId, otherTeamId, host, workbenchThread }) {
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const login = new URL('/api/remote/auth/mobile/login', relay);
    login.search = new URLSearchParams({ state, challenge }).toString();
    const context = await browser.newContext({ locale: 'en-US', ignoreHTTPSErrors: true });
    try {
      const start = await context.request.get(login.href + '&switch=1', { maxRedirects: 0 });
      assert.equal(start.status(), 303);
      const provider = new URL(start.headers()['location']);
      assert.equal(provider.searchParams.get('prompt'), 'login');
      await context.clearCookies();
      const expired = await context.request.get(
        relay + '/api/remote/auth/callback?' + new URLSearchParams({ state: provider.searchParams.get('state') }),
        { maxRedirects: 0 },
      );
      assert.equal(expired.status(), 303);
      const recovery = new URL(expired.headers()['location']);
      assert.equal(recovery.protocol + recovery.pathname, 'ai.soverius.pikit.remote:/auth');
      assert.equal(recovery.searchParams.get('state'), state);
      assert.equal(recovery.searchParams.get('error'), 'expired');
      assert.equal(recovery.searchParams.get('code'), null);

      const page = await context.newPage();
      await page.goto(login.href);
      await page.locator('input[name="username"]').fill('unassigned');
      await page.locator('input[name="password"]').fill(password);
      const redirect = page.waitForResponse((response) =>
        response.headers()['location']?.startsWith('ai.soverius.pikit.remote:/auth?'),
      );
      await page.locator('input[name="password"]').press('Enter');
      const callback = new URL((await redirect).headers()['location']);
      assert.equal(callback.searchParams.get('state'), state);
      const code = callback.searchParams.get('code');
      assert.match(code, /^[A-Za-z0-9_-]{43}$/);
      assert(!(await context.cookies(relay)).some(({ name }) => name === '__Host-pi-kit-remote'));

      const exchange = (data) => context.request.post(relay + '/api/remote/auth/mobile/exchange', { data });
      assert.equal((await exchange({ code, state, verifier: state })).status(), 401);
      assert.equal((await exchange({ code, state: verifier, verifier })).status(), 401);
      const attempts = await Promise.all([exchange({ code, state, verifier }), exchange({ code, state, verifier })]);
      assert.deepEqual(attempts.map((response) => response.status()).sort(), [200, 401]);
      const { token, expiresAt, renewUntil } = await attempts.find((response) => response.ok()).json();
      assert(renewUntil > expiresAt);
      const headers = { Authorization: 'Bearer ' + token, Origin: 'capacitor://localhost' };
      const call = (path, method = 'GET', data) =>
        context.request.fetch(relay + '/api/remote' + path, { method, headers, data });
      const account = await call('/cloud');
      assert.equal(account.status(), 200);
      assert.deepEqual(
        (await account.json()).teams.map(({ id }) => id),
        [teamId],
      );
      assert.equal((await call('/cloud/teams/' + otherTeamId)).status(), 404);
      assert.equal((await call('/cloud/hosts/' + host + '/session-activity')).status(), 200);
      assert.equal((await call('/cloud/teams', 'POST', { name: 'Restricted fixture' })).status(), 403);
      const notificationPath = '/cloud/notifications';
      assert.equal((await context.request.get(relay + '/api/remote' + notificationPath)).status(), 401);
      const notifications = await call(notificationPath);
      assert.equal(notifications.status(), 200);
      assert.deepEqual(await notifications.json(), { ios: false, android: false });
      assert.equal(
        (await call(notificationPath, 'PUT', { platform: 'android', token: 'A'.repeat(160) })).status(),
        503,
      );
      const copiedCookie = await context.request.get(relay + '/api/remote/cloud', {
        headers: { Cookie: '__Host-pi-kit-remote=' + token },
      });
      assert.equal(copiedCookie.status(), 401);
      if (workbenchThread) {
        const ticket = await call('/cloud/hosts/' + host + '/workbench-ticket', 'POST');
        assert.equal(ticket.status(), 201);
        const credentials = { Authorization: 'Workbench ' + (await ticket.json()).token };
        const address = relay + '/workbench/' + host + '?thread=' + encodeURIComponent(workbenchThread);
        const opened = await context.request.get(address, { headers: credentials });
        assert.equal(opened.status(), 200);
        assert.match(await opened.text(), /name="pi-kit-cloud-host"/);
        assert.equal((await context.request.get(address, { headers: credentials })).status(), 403);
        await page.goto(address);
        await page.locator('pk-chat copilot-chat-view').waitFor();
      }
      const renewal = await call('/auth/mobile/renew', 'POST');
      assert.equal(renewal.status(), 200);
      assert.equal((await renewal.json()).expiresAt, expiresAt);
      assert.equal((await call('/auth/mobile/logout', 'POST')).status(), 204);
      assert.equal((await call('/auth/mobile/renew', 'POST')).status(), 401);
      assert.equal((await call('/cloud')).status(), 401);
      assert.equal((await call(notificationPath)).status(), 401);
      if (workbenchThread) {
        assert.equal(
          (await context.request.get(relay + '/api/remote/workbench/' + host + '/api/threads')).status(),
          401,
        );
        console.info('Verified the native workbench handoff is one-time and sign-out revokes its browser access.');
      }
      console.info(
        'Verified Keycloak mobile handoff, account switching, renewal, team isolation, session activity, sign-out, and notification API fallback without push credentials.',
      );
    } finally {
      await context.close();
    }
  }
}
