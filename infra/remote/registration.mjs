import assert from 'node:assert/strict';
import { AccountSecurity } from './account-security.mjs';
import { Poll } from '../support/index.mjs';

export class CloudRegistration {
  static async mailFor(mailboxUrl, email, subject, since = 0) {
    const message = await Poll.until('mail for the new Cloud account', async () => {
      const { messages } = await (await fetch(mailboxUrl + '/api/v1/messages')).json();
      return messages.find(
        (message) =>
          message.Subject === subject &&
          Date.parse(message.Created) >= since &&
          message.To.some(({ Address }) => Address === email),
      );
    });
    return (await fetch(mailboxUrl + '/api/v1/message/' + message.ID)).json();
  }

  static async register(page, { email, password, mailboxUrl, request, since = 0 }) {
    const context = page.context();
    await page.getByRole('link', { name: 'Create an account', exact: true }).click();
    const identityOrigin = new URL(page.url()).origin;
    await page.locator('#firstName').fill('Cloud');
    await page.locator('#lastName').fill('Fixture');
    await page.locator('#email').fill(email);
    assert.equal(await page.locator('#username').count(), 0, 'Registration should use the email as username.');
    await page.locator('#password').fill(password);
    await page.locator('#password-confirm').fill(password);
    await page.getByRole('button', { name: 'Register', exact: true }).click();
    await page.getByRole('heading', { name: /email verification/i }).waitFor();
    assert.equal((await request(context, '/auth/session')).expiresAt, null);
    const verification = await CloudRegistration.mailFor(mailboxUrl, email, 'Verify email', since);
    const href = verification.HTML.match(/href="([^"]*\/login-actions\/action-token[^"]*)"/)?.[1];
    assert(href, 'Keycloak should email an address verification link.');
    const link = new URL(href.replaceAll('&amp;', '&'));
    assert.equal(link.origin, identityOrigin);
    await page.goto(link.href);
  }

  static inviteUrl(invitation) {
    const prefix = 'Review invitation: ';
    const url = invitation.Text.split(/\r?\n/)
      .find((line) => line.startsWith(prefix))
      ?.slice(prefix.length);
    assert(url);
    return url;
  }

  static async verify({ browser, relay, mailboxUrl, password, request, capture }) {
    const creator = await browser.newContext({ locale: 'en-US', ignoreHTTPSErrors: true });
    const invitee = await browser.newContext({
      locale: 'en-US',
      ignoreHTTPSErrors: true,
      viewport: { width: 390, height: 844 },
    });
    const teamName = 'First workspace';
    const ownerEmail = 'new-owner@example.invalid';
    const inviteeEmail = 'new-invitee@example.invalid';

    const messageFor = (email, subject) => CloudRegistration.mailFor(mailboxUrl, email, subject);
    const register = (page, email) => CloudRegistration.register(page, { email, password, mailboxUrl, request });

    try {
      const ownerPage = await creator.newPage();
      await ownerPage.goto(relay);
      await register(ownerPage, ownerEmail);
      await ownerPage.getByRole('heading', { name: 'Set up your workspace', exact: true }).waitFor();
      assert.equal((await request(creator, '/cloud')).canCreateTeam, true);
      await capture(ownerPage, 'registration-first-team');
      await ownerPage.getByRole('button', { name: 'Create team', exact: true }).click();
      const create = ownerPage.getByRole('dialog', { name: 'Create team', exact: true });
      await create.getByLabel('Team name').fill(teamName);
      await create.getByRole('button', { name: 'Create team', exact: true }).click();
      await ownerPage.getByRole('heading', { name: 'Connect your first computer', exact: true }).waitFor();
      const { teams } = await request(creator, '/cloud');
      assert.equal(teams[0].role, 'owner');
      const teamPath = '/cloud/teams/' + teams[0].id;
      await request(creator, teamPath + '/invitations', 'POST', { email: inviteeEmail, role: 'viewer' }, 204);
      const invitation = await messageFor(inviteeEmail, `Join ${teamName} on pi-kit Cloud`);
      const inviteUrl = CloudRegistration.inviteUrl(invitation);
      assert.equal(new URL(inviteUrl).origin, relay);

      const invitedPage = await invitee.newPage();
      await invitedPage.goto(inviteUrl);
      await invitedPage.getByRole('heading', { name: 'Join your team', exact: true }).waitFor();
      await register(invitedPage, inviteeEmail);
      await invitedPage.getByRole('heading', { name: 'Join ' + teamName, exact: true }).waitFor();
      await invitedPage.getByRole('button', { name: 'Go to workspace', exact: true }).click();
      await invitedPage.getByRole('button', { name: 'Use invitation link', exact: true }).click();
      const join = invitedPage.getByRole('dialog', { name: 'Join a team', exact: true });
      const input = join.getByLabel('Invitation link', { exact: true });
      await input.fill('https://other.example.invalid/' + new URL(inviteUrl).hash);
      await join.getByRole('button', { name: 'Review invitation', exact: true }).click();
      await join.getByText('Paste the invitation link for this pi-kit Cloud workspace.', { exact: true }).waitFor();
      await input.fill(inviteUrl);
      await join.getByRole('button', { name: 'Review invitation', exact: true }).click();
      await invitedPage.getByRole('button', { name: 'Join team', exact: true }).click();
      await invitedPage.getByRole('heading', { name: 'You’re in ' + teamName, exact: true }).waitFor();
      assert.equal((await request(invitee, teamPath)).role, 'viewer');
      console.info(
        'Verified Cloud registration, email verification, first-team creation and joining from an invitation.',
      );
      await AccountSecurity.verify({ page: ownerPage, relay, email: ownerEmail, password });
    } finally {
      await Promise.all([creator.close(), invitee.close()]);
    }
  }
}
