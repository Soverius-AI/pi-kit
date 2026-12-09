import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { toDataURL } from 'qrcode';

export class MobileInvitation {
  static async verify({ browser, relay, password, invitation, teamName, capture }) {
    const qr = await toDataURL(invitation.href, { width: 300, margin: 4 });
    const listingDirectory = process.env.PI_KIT_STORE_CAPTURE_DIR;
    for (const platform of ['ios', 'android']) {
      const listing =
        listingDirectory && join(listingDirectory, platform === 'ios' ? 'apple/iphone' : 'google-play/phone');
      const viewport = listing
        ? platform === 'ios'
          ? { width: 440, height: 956 }
          : { width: 360, height: 800 }
        : { width: 390, height: 844 };
      if (listing) await mkdir(listing, { recursive: true });
      const mobile = await browser.newContext({
        locale: 'en-US',
        ignoreHTTPSErrors: true,
        viewport,
        deviceScaleFactor: listing ? 3 : 1,
      });
      const system = await browser.newContext({ locale: 'en-US', ignoreHTTPSErrors: true });
      try {
        await mobile.exposeFunction('fixtureWorkSignIn', async (value) => {
          const url = new URL(value);
          if (url.origin === 'https://cloud.pi-kit.dev') {
            assert.equal(url.pathname, '/api/remote/auth/mobile/login');
            assert(url.searchParams.get('challenge'));
            return;
          }
          assert.equal(url.origin, relay);
          assert.equal(url.searchParams.get('switch'), '1');
          assert.equal(url.hash, '');
          assert.equal(url.searchParams.has('invite'), false);
          const page = await system.newPage();
          try {
            await page.goto(url.href);
            await page.locator('input[name="username"]').fill('unassigned');
            await page.locator('input[name="password"]').fill(password);
            const redirect = page.waitForResponse((response) =>
              response.headers()['location']?.startsWith('ai.soverius.pikit.remote:/auth?'),
            );
            await page.locator('input[name="password"]').press('Enter');
            return { callback: (await redirect).headers()['location'] };
          } finally {
            await page.close();
          }
        });
        await mobile.addInitScript(
          ({ platform, qr }) => {
            let stored = 'invalid persisted Cloud state';
            const fetchFromRelay = window.fetch.bind(window);
            window.fetch = (input, options) => {
              if (input === 'https://cloud.pi-kit.dev/api/remote/auth/session') {
                return Promise.resolve(
                  Response.json({ signInEnabled: true, signInOrigin: 'https://cloud.pi-kit.dev', expiresAt: null }),
                );
              }
              return fetchFromRelay(input, options);
            };
            window.CapacitorCustomPlatform = { name: platform };
            window.Capacitor = {
              PluginHeaders: [
                {
                  name: 'MobileCloud',
                  methods: ['load', 'save', 'clear', 'signIn'].map((name) => ({ name, rtype: 'promise' })),
                },
              ],
              nativePromise: (_plugin, method, options) => {
                if (method === 'signIn') {
                  return window.fixtureWorkSignIn(options.url).then((result) => {
                    if (new URL(options.url).origin === 'https://cloud.pi-kit.dev') window.fixtureHostedSignIn = true;
                    return result;
                  });
                }
                if (method === 'load') return Promise.resolve(stored ? { value: stored } : undefined);
                if (method === 'save') stored = options.value;
                if (method === 'clear') stored = '';
                return Promise.resolve();
              },
            };
            Object.defineProperty(AbortSignal, 'any', { value: undefined });
            Object.defineProperty(AbortSignal, 'timeout', { value: undefined });
            navigator.mediaDevices.getUserMedia = async () => {
              const image = new Image();
              image.src = qr;
              await image.decode();
              const canvas = document.createElement('canvas');
              canvas.width = canvas.height = 300;
              const context = canvas.getContext('2d');
              const stream = canvas.captureStream(12);
              const track = stream.getVideoTracks()[0];
              const timer = setInterval(() => context.drawImage(image, 0, 0), 80);
              const stop = track.stop.bind(track);
              track.stop = () => {
                clearInterval(timer);
                window.fixtureCameraStopped = true;
                stop();
              };
              return stream;
            };
          },
          { platform, qr },
        );

        const page = await mobile.newPage();
        await page.goto(relay);
        await page.getByRole('button', { name: 'Open a pi-kit computer', exact: true }).waitFor();
        const hosted = page.getByRole('button', { name: 'Sign in to pi-kit Cloud', exact: true });
        await hosted.click();
        await page.waitForFunction(() => window.fixtureHostedSignIn === true);
        const readSavedSession = () => page.evaluate(() => window.Capacitor.nativePromise('MobileCloud', 'load'));
        assert.equal(await readSavedSession(), undefined);
        const tour = page.getByRole('region', { name: 'Quick tour' });
        await tour.waitFor({ state: 'hidden' });
        await page.getByRole('button', { name: 'Show quick tour', exact: true }).click();
        await tour.getByRole('heading', { name: 'Your pi-kit, anywhere' }).waitFor();
        await capture?.(page, platform + '-quick-tour');
        await tour.getByRole('button', { name: 'Next', exact: true }).click();
        await tour.getByRole('heading', { name: 'Join your team' }).waitFor();
        await tour.getByRole('button', { name: 'Pick up a session', exact: true }).click();
        await tour.getByRole('heading', { name: 'Pick up a session' }).waitFor();
        await tour.getByRole('button', { name: 'Done', exact: true }).click();
        await tour.waitFor({ state: 'hidden' });
        await capture?.(page, platform + '-connection-choices');
        await page.getByRole('button', { name: 'Join with an invitation', exact: true }).click();
        await page.getByRole('button', { name: 'Scan invitation QR code', exact: true }).click();
        const input = page.getByLabel('Invitation link');
        await page.waitForFunction((link) => document.querySelector('#cloud-origin')?.value === link, invitation.href);
        assert.equal(await input.inputValue(), invitation.href);
        assert.equal(await page.evaluate(() => window.fixtureCameraStopped), true);
        await page.getByRole('button', { name: 'Use a different work account' }).click();
        await page.getByRole('heading', { name: 'Join ' + teamName }).waitFor();
        await page.getByRole('button', { name: 'Open team', exact: true }).click();
        await page.getByRole('heading', { name: 'Sessions', exact: true }).waitFor();
        const filters = page.getByRole('button', { name: 'Session filters', exact: true });
        assert.equal(await filters.getAttribute('aria-expanded'), 'false');
        const firstSession = page.locator('.activity-row').first();
        await firstSession.waitFor();
        assert(
          await firstSession.evaluate((row) => {
            const details = row.querySelector('.activity-details');
            const date = details?.querySelector('small');
            if (!details || !date) return false;
            const text = document.createRange();
            text.selectNodeContents(date);
            return (
              details.getBoundingClientRect().width > row.getBoundingClientRect().width / 2 &&
              text.getClientRects().length === 1
            );
          }),
          platform + ' session metadata should fit beneath the title.',
        );
        await capture?.(page, platform + '-team-sessions');
        if (listing) {
          await page.screenshot({ path: join(listing, '01-team-sessions.png'), animations: 'disabled' });
        }
        await filters.click();
        assert.equal(await page.getByLabel('Team', { exact: true }).locator('option:checked').innerText(), teamName);
        const tabs = page.getByRole('navigation', { name: 'Workspace sections' });
        const currentTab = tabs.locator('[aria-current="page"]');
        await currentTab.and(tabs.getByRole('button', { name: 'Sessions', exact: true })).waitFor();
        assert(
          await tabs.evaluate((bar) => {
            const reservedSpace = parseFloat(getComputedStyle(document.querySelector('main.page')).paddingBottom);
            return (
              reservedSpace > window.innerHeight - bar.getBoundingClientRect().top &&
              [...bar.querySelectorAll('button')].every((button) => {
                const { width, height } = button.getBoundingClientRect();
                return width >= 44 && height >= 44;
              })
            );
          }),
          platform + ' navigation should have large touch targets and leave room for the bottom of the page.',
        );
        await tabs.getByRole('button', { name: 'Computers', exact: true }).click();
        await page.getByRole('heading', { name: 'Computers', exact: true }).waitFor();
        await currentTab.and(tabs.getByRole('button', { name: 'Computers', exact: true })).waitFor();
        if (listing) {
          await page.getByRole('button', { name: /^Team workstation/ }).waitFor();
          await page.screenshot({ path: join(listing, '02-connected-computers.png'), animations: 'disabled' });
        }
        await tabs.getByRole('button', { name: 'Workspace', exact: true }).click();
        await currentTab.and(tabs.getByRole('button', { name: 'Workspace', exact: true })).waitFor();
        await tabs.getByRole('button', { name: 'Sessions', exact: true }).click();
        await page.getByRole('heading', { name: 'Sessions', exact: true }).waitFor();
        const accountMenu = page.getByRole('button', { name: 'Account and workspace', exact: true });
        await accountMenu.click();
        await capture?.(page, platform + '-account-sheet');
        await page.getByRole('button', { name: 'Notifications', exact: true }).click();
        const notifications = page.getByRole('dialog', { name: 'Notifications', exact: true });
        await notifications.waitFor();
        await notifications.getByRole('button', { name: 'Close', exact: true }).click();
        await accountMenu.click();
        await page.route('**/api/remote/auth/mobile/logout', (route) =>
          platform === 'ios' ? route.abort('failed') : route.fulfill({ status: 401 }),
        );
        await page.getByRole('button', { name: 'Sign out', exact: true }).click();
        await page.getByRole('button', { name: 'Show quick tour', exact: true }).waitFor();
        assert.equal(await readSavedSession(), undefined);
        if (platform === 'ios')
          await page.getByText('Signed out on this device. Cloud could not confirm sign-out.').waitFor();
        await page.getByRole('button', { name: 'Show quick tour', exact: true }).click();
        await tour.getByRole('heading', { name: 'Your pi-kit, anywhere' }).waitFor();
      } finally {
        await Promise.all([mobile.close(), system.close()]);
      }
    }
    console.info(
      'Verified the mobile quick tour, invitation QR scanning, compact Sessions, account actions, and sign-out on iOS and Android bridge fixtures.',
    );
  }
}
