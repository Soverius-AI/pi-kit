import assert from 'node:assert/strict';
import { CloudRegistration } from './registration.mjs';

export class AccountDeletion {
  static deleted = 'deleted-account';

  static async verify({ browser, relay, mailboxUrl, password, request, identity }) {
    const options = { locale: 'en-US', ignoreHTTPSErrors: true };
    const [leaving, staying, returning, operator] = await Promise.all([
      browser.newContext(options),
      browser.newContext(options),
      browser.newContext(options),
      browser.newContext(options),
    ]);
    const leaverEmail = 'leaving@example.invalid';
    const keeperEmail = 'staying@example.invalid';
    const deletion = '/cloud/account/deletion';

    async function signUp(context, email, since) {
      const page = await context.newPage();
      await page.goto(relay);
      await CloudRegistration.register(page, { email, password, mailboxUrl, request, since });
      await page.getByRole('heading', { name: 'Set up your workspace', exact: true }).waitFor();
      return page;
    }

    async function join(inviter, invited, team, email, role) {
      await request(inviter, `/cloud/teams/${team.id}/invitations`, 'POST', { email, role }, 204);
      const invitation = await CloudRegistration.mailFor(mailboxUrl, email, `Join ${team.name} on pi-kit Cloud`);
      const token = new URLSearchParams(new URL(CloudRegistration.inviteUrl(invitation)).hash.slice(1)).get('invite');
      assert.equal((await request(invited, '/cloud/invitations/accept', 'POST', { token })).state, 'accepted');
    }

    async function signInAccounts(email) {
      const granted = await operator.request.post(`${identity.issuer}/protocol/openid-connect/token`, {
        form: { grant_type: 'client_credentials', client_id: identity.clientId, client_secret: identity.secret },
      });
      assert.equal(granted.status(), 200, await granted.text());
      const found = await operator.request.get(
        `${identity.adminUrl}/users?exact=true&email=${encodeURIComponent(email)}`,
        { headers: { Authorization: `Bearer ${(await granted.json()).access_token}` } },
      );
      assert.equal(found.status(), 200, await found.text());
      return (await found.json()).map(({ id }) => id);
    }

    try {
      await signUp(staying, keeperEmail);
      const leaverPage = await signUp(leaving, leaverEmail);
      const kept = await request(staying, '/cloud/teams', 'POST', { name: 'Staying team' }, 201);
      const own = await request(leaving, '/cloud/teams', 'POST', { name: 'Leaving team' }, 201);
      await join(staying, leaving, kept, leaverEmail, 'operator');
      await join(leaving, staying, own, keeperEmail, 'viewer');
      const { subject } = await request(leaving, '/cloud');
      assert.deepEqual(await signInAccounts(leaverEmail), [subject]);
      assert.deepEqual((await request(staying, '/cloud')).teams.map(({ name }) => name).sort(), [
        'Leaving team',
        'Staying team',
      ]);
      assert.equal((await request(leaving, '/auth/session')).privacyUrl, 'https://example.invalid/privacy');

      await leaverPage.goto(relay + '/api/remote/auth/login?switch=1');
      await leaverPage.locator('input[name="password"]').fill(password);
      await leaverPage.locator('input[name="password"]').press('Enter');
      await leaverPage.waitForURL(relay + '/**');
      assert.deepEqual(await request(leaving, deletion), {
        email: leaverEmail,
        teams: [{ id: own.id, name: 'Leaving team', otherMembers: 1, computers: 0 }],
        memberships: 1,
        identity: 'deleted',
        signIn: 'recent',
      });
      await request(leaving, deletion, 'POST', { email: keeperEmail, teams: [own.id] }, 400);
      await request(leaving, deletion, 'POST', { email: leaverEmail, teams: [] }, 409);
      assert.deepEqual(await request(leaving, deletion, 'POST', { email: leaverEmail, teams: [own.id] }), {
        identity: 'deleted',
      });

      await request(leaving, '/cloud', 'GET', undefined, 401);
      await request(leaving, deletion, 'GET', undefined, 401);
      assert.equal((await request(leaving, '/auth/session')).expiresAt, null);
      assert.deepEqual(await signInAccounts(leaverEmail), []);
      assert.deepEqual(
        (await request(staying, '/cloud')).teams.map(({ name }) => name),
        ['Staying team'],
      );
      await request(staying, `/cloud/teams/${own.id}`, 'GET', undefined, 404);
      const team = await request(staying, `/cloud/teams/${kept.id}`);
      assert.deepEqual(
        team.members.map(({ email }) => email),
        [keeperEmail],
      );
      const { entries } = await request(staying, `/cloud/teams/${kept.id}/audit`);
      assert(!JSON.stringify(entries).includes(subject), 'The audit must not name the deleted account.');
      const accepted = entries.find(({ action }) => action === 'invite.accepted');
      assert.equal(accepted?.actor, AccountDeletion.deleted);
      assert(
        entries.some(
          ({ action, actor, target }) =>
            action === 'member.account-deleted' &&
            actor === AccountDeletion.deleted &&
            target === AccountDeletion.deleted,
        ),
      );

      const since = Date.now() - 1000;
      await signUp(returning, leaverEmail, since);
      const fresh = await request(returning, '/cloud');
      assert.notEqual(fresh.subject, subject);
      assert.deepEqual(fresh.teams, []);
      assert.deepEqual(await signInAccounts(leaverEmail), [fresh.subject]);
      console.info(
        'Verified account deletion: the sign-in account and the owned team are gone, other teams keep an anonymised audit, every session is refused, and the same email signs up to an empty account.',
      );
    } finally {
      await Promise.all([leaving.close(), staying.close(), returning.close(), operator.close()]);
    }
  }
}
