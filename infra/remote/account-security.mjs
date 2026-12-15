import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

export class AccountSecurity {
  static codePeriod = 30_000;

  static oneTimeCode(secret, time = Date.now()) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const bytes = [];
    let buffer = 0;
    let bits = 0;
    for (const character of secret.replaceAll(/\s|=/g, '').toUpperCase()) {
      const digit = alphabet.indexOf(character);
      assert(digit >= 0);
      buffer = (buffer << 5) | digit;
      bits += 5;
      if (bits >= 8) {
        bits -= 8;
        bytes.push((buffer >>> bits) & 255);
      }
    }
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(time / AccountSecurity.codePeriod)));
    const digest = createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
    const offset = digest[digest.length - 1] & 15;
    return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
  }

  static async verify({ page, relay, email, password }) {
    const context = page.context();
    await page.getByTestId('cloud-profile').click();
    const securityUrl = await page.getByRole('link', { name: 'Account security', exact: true }).getAttribute('href');
    await page.keyboard.press('Escape');
    assert(new URL(securityUrl).pathname.endsWith('/account/account-security/signing-in'));
    const security = await context.newPage();
    await security.setViewportSize({ width: 1440, height: 900 });
    const authenticator = await context.newCDPSession(security);
    await authenticator.send('WebAuthn.enable');
    const { authenticatorId } = await authenticator.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    try {
      await security.goto(securityUrl);
      await security.getByTestId('webauthn-passwordless/create').click();
      security.once('dialog', (dialog) => dialog.accept('Cloud test passkey'));
      await security.locator('#registerWebAuthn').click();
      await security.getByText('Cloud test passkey', { exact: true }).waitFor();
      assert.equal((await authenticator.send('WebAuthn.getCredentials', { authenticatorId })).credentials.length, 1);

      await page.getByTestId('cloud-profile').click();
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      await page.getByRole('link', { name: 'Sign in with your work account' }).waitFor();
      const login = await context.request.get(new URL('/api/remote/auth/login', relay).href, { maxRedirects: 0 });
      const authorization = new URL(login.headers().location);
      assert.equal(authorization.searchParams.get('prompt'), 'login');
      authorization.searchParams.set('prompt', 'none');
      const silent = await context.request.get(authorization.href, { maxRedirects: 0 });
      assert.equal(new URL(silent.headers().location).searchParams.get('error'), 'login_required');
      console.info('Verified Cloud sign-out revokes the Keycloak session and blocks silent sign-in.');
      await security.goto(relay);
      const loginUrl = await security
        .getByRole('link', { name: 'Sign in with your work account' })
        .getAttribute('href');
      await security.goto(loginUrl);
      const signedInWithPasskey = security.getByTestId('cloud-profile');
      const passkey = security.getByRole('link', { name: 'Sign in with Passkey', exact: true });
      await passkey.or(signedInWithPasskey).waitFor();
      if (await passkey.isVisible()) {
        try {
          await passkey.press('Enter', { timeout: 5000 });
        } catch (error) {
          if (!(await signedInWithPasskey.isVisible())) throw error;
        }
      }
      await signedInWithPasskey.waitFor();

      await security.goto(securityUrl);
      await security.getByTestId('otp/create').click();
      await security.locator('#mode-manual').click();
      const secret = await security.locator('#kc-totp-secret-key').innerText();
      await security.locator('#userLabel').fill('Cloud test authenticator');
      const enrolledAt = Date.now();
      await security.locator('#totp').fill(AccountSecurity.oneTimeCode(secret, enrolledAt));
      await security.locator('#saveTOTPBtn').click();
      await security.getByText('Cloud test authenticator', { exact: true }).waitFor();

      const passwordContext = await context.browser().newContext({ locale: 'en-US', ignoreHTTPSErrors: true });
      try {
        const passwordLogin = await passwordContext.newPage();
        await passwordLogin.goto(relay);
        await passwordLogin.getByRole('link', { name: 'Sign in with your work account' }).click();
        await passwordLogin.locator('#username').fill(email);
        await passwordLogin.locator('#password').fill(password);
        await passwordLogin.locator('#kc-login').click();
        await passwordLogin.locator('#otp').waitFor();
        const session = await passwordContext.request.get(new URL('/api/remote/auth/session', relay).href);
        assert.equal((await session.json()).expiresAt, null);
        const nextCodeTime =
          (Math.floor(enrolledAt / AccountSecurity.codePeriod) + 1) * AccountSecurity.codePeriod + 500;
        if (nextCodeTime > Date.now()) await delay(nextCodeTime - Date.now());
        await passwordLogin.locator('#otp').fill(AccountSecurity.oneTimeCode(secret));
        await passwordLogin.locator('#kc-login').click();
        const signedIn = await Promise.race([
          passwordLogin
            .getByTestId('cloud-profile')
            .waitFor()
            .then(() => true),
          passwordLogin
            .locator('#input-error-otp-code')
            .waitFor()
            .then(() => false),
        ]);
        assert(signedIn, 'Keycloak should accept the rotated authenticator code.');
      } finally {
        await passwordContext.close();
      }
      console.info(
        'Verified Account security enrollment, passwordless passkey sign-in and authenticator app verification.',
      );
    } finally {
      await security.close();
    }
  }
}
