import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import jsQR from 'jsqr';
import { chromium, devices, webkit } from 'playwright';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AccountDeletion } from './account-deletion.mjs';
import { MobileInvitation } from './mobile-invitation.mjs';
import { MobileSignIn } from './mobile-sign-in.mjs';
import { CloudRegistration } from './registration.mjs';
import { RunnerCapture } from '../runner/capture.mjs';
import { Poll } from '../support/index.mjs';

const COOKIE = '__Host-pi-kit-remote';

export class BrowserSignIn {
  static async readQr(qr) {
    await qr.waitFor();
    const code = await qr.evaluate(async (image) => {
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
      return { data: Array.from(data), width, height };
    });
    return jsQR(new Uint8ClampedArray(code.data), code.width, code.height)?.data;
  }

  static async verifyRooms(child, request, member, prefix, hostSettings) {
    const rooms = prefix + '/api/rooms';
    const owner = child.context();
    await request(owner, rooms + '/directory', 'GET', undefined, 404);
    assert.equal(
      (
        await hostSettings('/settings/collaboration.rooms', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ value: true }),
        })
      ).status,
      204,
    );
    await request(member, rooms + '/directory', 'GET', undefined, 403);
    await request(owner, rooms, 'POST', { title: 'Denied', summary: '', projectFolder: '/tmp' }, 404);
    await child.reload();
    await child.getByTestId('mode-rooms').click();
    await child.getByTestId('rooms-welcome-start').click();
    await child.getByTestId('new-room-name').fill('Cloud check');
    await child.getByTestId('new-room-create').click();
    await child.getByTestId('room-draft').waitFor();
    const [entry] = await request(owner, rooms + '/directory');
    assert.equal(entry.room.title, 'Cloud check');
    assert.equal(entry.local, true);
    const room = rooms + '/' + entry.room.id;
    await request(member, room, 'GET', undefined, 403);
    await request(owner, room + '/phone', 'GET', undefined, 404);
    const permissions = room + '/permissions';
    await request(member, permissions, 'GET', undefined, 403);
    const read = { server: null, tool: 'list_documents' };
    await request(member, permissions, 'PUT', { action: 'allow', read }, 403);
    assert.deepEqual((await request(owner, permissions)).reads, []);
    await child.getByTestId('room-permissions').click();
    await child.getByTestId('room-read-name').fill(read.tool);
    await child.getByTestId('room-read-approve').click();
    await child.getByTestId('room-approved-read').filter({ hasText: read.tool }).waitFor();
    assert.deepEqual((await request(owner, permissions)).reads, [read]);
    const blocked = { server: null, tool: 'another_operation' };
    await request(member, permissions, 'PUT', { action: 'block', read: blocked }, 403);
    await child.getByTestId('room-read-name').fill(blocked.tool);
    await child.getByTestId('room-block').click();
    await child.getByTestId('room-blocked').filter({ hasText: blocked.tool }).waitFor();
    assert.deepEqual((await request(owner, permissions)).blocked, [blocked]);
    await child.getByTestId('room-dialog-close').click();

    const settings = child.getByTestId('room-proactive-settings');
    const runLimit = child.getByTestId('room-policy-run-limit');
    const savePolicy = child.getByTestId('room-policy-save');
    const policy = async () => (await request(owner, room + '/assistant')).policy;
    const initial = await policy();
    await request(member, room + '/assistant/policy', 'PUT', { ...initial, enabled: true }, 403);
    await settings.click();
    await child.getByTestId('room-policy-enabled').check();
    await child.getByTestId('room-policy-limit-runs').check();
    await runLimit.fill('288');
    await savePolicy.click();
    await savePolicy.waitFor({ state: 'detached' });
    assert.deepEqual(await policy(), { ...initial, enabled: true, dailyRunLimit: 288 });

    await child.getByTestId('room-draft').fill('Check the Cloud room.');
    await child.getByTestId('room-send').click();
    const answer = child
      .locator('[data-testid="room-message"][data-actor="lead"]')
      .filter({ hasText: 'Cloud model answered.' });
    const failure = child.getByTestId('room-note').filter({ hasText: 'The lead could not answer:' });
    await answer.or(failure).first().waitFor();
    if (await failure.isVisible()) assert.fail(await failure.innerText());
    assert.equal((await request(owner, room + '/protection')).mode, 'sandboxed');
    await child.reload();
    await child.getByTestId('mode-rooms').click();
    await child.getByTestId('room-row').filter({ hasText: 'Cloud check' }).click();
    await answer.waitFor();
    await child.getByTestId('room-memory-overview').waitFor();
    assert.equal((await request(owner, room + '/runs'))[0].state, 'done');
    await settings.click();
    assert.equal(await runLimit.inputValue(), '288');
    await child.getByTestId('room-policy-limit-runs').uncheck();
    await savePolicy.click();
    await savePolicy.waitFor({ state: 'detached' });
    const unlimited = await policy();
    assert.equal(unlimited.enabled, true);
    assert.equal(unlimited.dailyRunLimit, undefined);
    assert.equal(unlimited.dailyLimit, initial.dailyLimit);
    console.info('Verified owner-only room run limits above 100, persistence after reload and switching to unlimited.');

    const { leadThreadId } = await request(owner, room);
    assert.ok(leadThreadId);
    await request(member, prefix + '/api/threads/' + leadThreadId, 'GET', undefined, 404);
    await request(member, prefix + '/api/copilotkit/agent/pi/connect', 'POST', { threadId: leadThreadId }, 404);
    await child.getByTestId('room-permissions').click();
    await child.getByTestId('room-blocked').filter({ hasText: blocked.tool }).getByRole('button').click();
    await child.getByTestId('room-blocked').waitFor({ state: 'detached' });
    assert.deepEqual((await request(owner, permissions)).blocked, []);
    await child.getByTestId('room-approved-read').filter({ hasText: read.tool }).getByRole('button').click();
    await child.getByTestId('room-approved-read').waitFor({ state: 'detached' });
    assert.deepEqual((await request(owner, permissions)).reads, []);
    await child.getByTestId('room-dialog-close').click();
    console.info(
      'Verified Cloud room creation, live replies, owner-only preapproval and blocking, persistence after reload and revocation.',
    );
  }

  static async verifyUnifiedView(page, request, managed, builder, threadId, other) {
    await page.setViewportSize({ width: 2526, height: 964 });
    await page.reload();
    await page.getByRole('button', { name: 'Fleet', exact: true }).click();
    await page.getByRole('button', { name: /^Team workstation/ }).click();
    const workbench = page.frameLocator('iframe[title="pi-kit workbench"]');
    const localRow = workbench.locator('.machine-thread[data-thread="' + threadId + '"]');
    const remoteRow = workbench.locator('.machine-thread[data-thread="' + other + '"]');
    await localRow.waitFor();
    const workbenchBounds = await page.locator('iframe[title="pi-kit workbench"]').boundingBox();
    assert(
      workbenchBounds && workbenchBounds.width > 2200,
      'The workbench should fill the space beside the Cloud sidebar',
    );
    await page.getByTestId('cloud-profile').click();
    const language = page.getByRole('combobox', { name: 'Language' });
    await language.waitFor();
    await page.keyboard.press('Escape');
    await language.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await remoteRow.getByTestId('thread-pin').waitFor({ state: 'attached' });
    // Browser actions for the entry machine must also go through Cloud policy.
    await localRow.hover();
    await localRow.getByTestId('thread-pin').click();
    await localRow.locator('[data-testid=thread-pin][aria-pressed=false]').waitFor({ state: 'attached' });
    await localRow.hover();
    await localRow.getByTestId('thread-pin').click();
    await localRow.locator('[data-testid=thread-pin][aria-pressed=true]').waitFor({ state: 'attached' });
    const sidebar = await workbench.getByTestId('projects').elementHandle();
    const search = workbench.locator('#thread-search');
    await search.fill('Platform fixture');
    await remoteRow.hover();
    await remoteRow.getByTestId('thread-pin').click();
    await remoteRow.locator('[data-testid=thread-pin][aria-pressed=true]').waitFor({ state: 'attached' });
    await remoteRow.click();
    const pane = workbench.getByTestId('cloud-thread-pane').contentFrame();
    await pane.locator('pk-chat copilot-chat-view').waitFor();
    assert.equal(await pane.locator('pk-thread-sidebar').count(), 0);
    assert.equal(await pane.locator('meta[name="pi-kit-cloud-host"]').getAttribute('content'), builder.id);
    assert.equal(await search.inputValue(), 'Platform fixture');
    assert.equal(await sidebar.evaluate((el) => el.isConnected), true);
    await search.fill('');
    await pane.getByRole('heading', { name: 'Platform fixture thread', exact: true }).waitFor();
    const conversation = await pane.locator('pk-root').elementHandle();
    await workbench.getByText('Review Linux build', { exact: true }).first().click();
    await pane.getByRole('heading', { name: 'Review Linux build', exact: true }).waitFor();
    assert.equal(await conversation.evaluate((el) => el.isConnected), true);
    await remoteRow.click();
    await pane.getByRole('heading', { name: 'Platform fixture thread', exact: true }).waitFor();
    await BrowserSignIn.capture(page, 'unified-cloud-browser');
    const sidePanel = pane.getByRole('group', { name: 'Side panel' });
    const agents = sidePanel.getByRole('button', { name: 'Agents', exact: true });
    const panel = pane.locator('pk-agents-panel');
    await agents.click();
    await panel.getByText(/No background agents yet/).waitFor();
    assert.equal(await panel.getByRole('alert').count(), 0);
    const input = pane.locator('pk-chat textarea');
    await input.fill('Delegate the offline policy check.');
    await input.press('Enter');
    await panel.getByTestId('agents-history').getByText('policy-check', { exact: true }).waitFor();
    await panel.getByRole('button', { name: 'Close agents' }).click();
    // A freshly opened panel needs the list even when the last live update has already arrived.
    const [list] = await Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/api/threads/' + other + '/agents')),
      agents.click(),
    ]);
    assert.equal(list.status(), 200, await list.text());
    assert.equal((await list.json())[0].name, 'policy-check');
    await panel.getByTestId('agent-open').waitFor();
    assert.equal(await panel.getByTestId('agent-delete').count(), 0);
    assert.equal(await panel.getByText(/No background agents yet/).count(), 0);
    await BrowserSignIn.capture(page, 'unified-cloud-agent-history');
    await panel.getByTestId('agent-open').click();
    await panel.getByTestId('agent-transcript').getByText('Cloud model answered.', { exact: true }).first().waitFor();
    assert.equal(await panel.locator('[role="alert"], textarea').count(), 0);
    await BrowserSignIn.capture(page, 'unified-cloud-agents');
    await panel.getByRole('button', { name: 'Close agents' }).click();
    const files = sidePanel.getByRole('button', { name: 'Files', exact: true });
    await files.click();
    const file = (path) => pane.locator('pk-files-panel .pk-node[data-path="' + path + '"]');
    await file('src').click();
    await file('src/greet.ts').click();
    const preview = pane.getByTestId('file-preview');
    assert.match(await preview.innerText(), /function greet/);
    await BrowserSignIn.capture(page, 'unified-cloud-files');
    await preview.press('Escape');
    await file('src/greet.ts').waitFor();
    await pane.getByRole('button', { name: 'Close the files panel' }).click();
    const createInProject = async (name, host) => {
      const group = workbench.getByTestId('machine-group').filter({ hasText: name });
      const [response] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().endsWith('/cloud/hosts/' + host + '/workspace/sessions') && res.request().method() === 'POST',
        ),
        group.getByTestId('new-cloud-thread').click(),
      ]);
      assert.equal(response.status(), 200, await response.text());
      const { thread } = await response.json();
      await group.locator('.machine-thread[data-thread="' + thread + '"]').waitFor();
      assert.equal(await sidebar.evaluate((el) => el.isConnected), true);
    };
    await createInProject('Build server', builder.id);
    await pane.getByRole('heading', { name: 'New thread', exact: true }).waitFor();
    await BrowserSignIn.capture(page, 'unified-cloud-new-thread');
    await createInProject('Team workstation', managed.id);
    await workbench.getByTestId('cloud-active').waitFor({ state: 'hidden' });
    await workbench.getByRole('heading', { name: 'New thread', exact: true }).waitFor();
    await localRow.click();
    assert.equal(await sidebar.evaluate((el) => el.isConnected), true);
    await workbench.getByTestId('filter-menu').click();
    await workbench.getByTestId('unified-view').click();
    await workbench.locator('pk-unified-threads').waitFor({ state: 'detached' });
    await page.reload();
    await workbench.locator('pk-thread-sidebar').waitFor();
    await workbench.getByTestId('filter-menu').click();
    await workbench.getByTestId('unified-view').waitFor();
    assert.equal(await workbench.getByTestId('unified-view').getAttribute('aria-checked'), 'false');
    await workbench.getByTestId('unified-view').click();
    await remoteRow.waitFor();
    await page.locator('summary[aria-label="Computer actions"]').click();
    await page.getByRole('button', { name: 'Add skills', exact: true }).click();
    const skills = page.getByRole('dialog', { name: 'Add skills' });
    await skills.waitFor();
    await skills.getByText('Reading computer settings…').waitFor({ state: 'hidden' });
    const bounds = await skills.boundingBox();
    const viewport = page.viewportSize();
    assert.ok(bounds && bounds.width < viewport.width && bounds.height < viewport.height * 0.85);
    assert.ok(Math.abs(2 * bounds.y + bounds.height - viewport.height) < 2);
    await BrowserSignIn.capture(page, 'cloud-add-skills-dialog');
    await skills.getByRole('button', { name: 'Close', exact: true }).click();
    await skills.waitFor({ state: 'hidden' });
    assert.ok(
      (await request(page.context(), '/workbench/' + builder.id + '/api/threads')).some(
        (t) => t.id === other && t.pinned,
      ),
    );
    console.info(
      'Verified Cloud Unified view on two live hosts, creation and pins on both, in-place switching, search, return and saved preference.',
    );
  }

  static async capture(page, name, focus) {
    const directory = process.env.PI_KIT_REMOTE_CAPTURE_DIR;
    if (!directory) return;
    await mkdir(directory, { recursive: true });
    await focus?.scrollIntoViewIfNeeded();
    await focus?.evaluate((element) => element.setAttribute('data-tour-focus', ''));
    try {
      await page.screenshot({
        path: join(directory, name + '.png'),
        animations: 'disabled',
        caret: 'hide',
        fullPage: (page.viewportSize()?.width ?? 0) < 680,
        style:
          '[data-tour-focus] { outline: 3px solid var(--color-primary) !important; outline-offset: 4px !important; }',
        mask: [
          page.locator(
            '.enrollment details[open] code, .pairing[open] input[type="password"]:valid, #provider-key:valid',
          ),
        ],
        maskColor: '#e1e3e8',
      });
    } finally {
      await focus?.evaluate((element) => element.removeAttribute('data-tour-focus'));
    }
  }

  static async verify({
    acpInbox,
    desktopCert,
    verifyRunners,
    verifyWorkspaces,
    verifyWorkbench,
    verifyPhoneWeb,
    verifyPolicyOutage,
    mailboxUrl,
    relay,
    identity,
    password,
    memberSubject,
    teamKey,
    modelCalls,
    threadId,
    startManaged,
    startTransferTarget,
    setSourceDirty,
    hostSettings,
    otherHostSettings,
    readEnrollmentPolicy,
    sendPolicyReceipt,
    approvalLog,
    encryptedKey,
  }) {
    const browser = await chromium.launch({ headless: !acpInbox?.manual });
    try {
      async function signIn(username, recording) {
        const context =
          recording?.context ??
          (await browser.newContext({
            locale: 'en-US',
            ignoreHTTPSErrors: true,
            viewport: { width: 1440, height: 810 },
            hasTouch: !!acpInbox && !acpInbox.manual,
          }));
        await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: relay });
        const page = recording?.page ?? (await context.newPage());
        await page.goto(relay);
        if (recording) {
          await recording.mark('01-cloud-sign-in', page.getByRole('link', { name: 'Sign in with your work account' }));
        } else if (username === 'viewer') {
          const favicon = await page.locator('link[rel="icon"]').getAttribute('href');
          const icon = await context.request.get(new URL(favicon, relay).href);
          assert(icon.ok());
          assert.deepEqual(
            await icon.body(),
            await readFile(new URL('../../apps/renderer/public/favicon.ico', import.meta.url)),
          );
          const logo = page.locator('.pk-auth-brand img[src="brand/mark-gold.svg"]');
          await logo.waitFor();
          await logo.evaluate((image) => image.decode());
          await BrowserSignIn.capture(page, 'cloud-sign-in');
          await BrowserSignIn.capture(
            page,
            '01-sign-in',
            page.getByRole('link', { name: 'Sign in with your work account' }),
          );
        }
        await page.getByRole('link', { name: 'Sign in with your work account' }).click();
        await recording?.mark('02-keycloak', page.locator('input[name="username"]'));
        await page.locator('input[name="username"]').fill(username);
        await page.locator('input[name="password"]').fill(password);
        await page.locator('input[name="password"]').press('Enter');
        await page.getByTestId('cloud-profile').waitFor();
        await page.locator('.rail .brand-mark').waitFor();
        return { context, page };
      }

      async function request(context, path, method = 'GET', body, status = 200) {
        const response = await context.request.fetch(new URL('/api/remote' + path, relay).href, {
          method,
          headers: { Origin: relay },
          data: body,
        });
        const text = await response.text();
        assert.equal(response.status(), status, `${method} ${path}: ${text}`);
        return text && JSON.parse(text);
      }
      if (desktopCert) {
        const { verifyDesktopSignIn } = await import('./desktop-sign-in.mjs');
        const owner = await signIn('viewer');
        const team = await request(owner.context, '/cloud/teams', 'POST', { name: 'Build team' }, 201);
        const remote = (name) => request(owner.context, '/cloud/teams/' + team.id + '/remotes', 'POST', { name }, 201);
        const managed = await remote('Team workstation');
        const desktop = await remote('Local desktop');
        await startManaged(managed);
        await Poll.until('team connector', async () =>
          (await request(owner.context, '/cloud/directory')).some(
            (m) => m.host === managed.id && m.threads.some((t) => t.id === threadId),
          ),
        );
        const builder = await remote('Build server');
        const other = await startManaged(builder, true);
        await Poll.until('second browser workstation', async () =>
          (await request(owner.context, '/cloud/directory')).some(
            (m) => m.host === builder.id && m.threads.some((t) => t.id === other),
          ),
        );
        await BrowserSignIn.verifyUnifiedView(owner.page, request, managed, builder, threadId, other);
        return await verifyDesktopSignIn({ relay, managed, desktop, threadId, password, cert: desktopCert });
      }
      if (acpInbox) {
        const owner = await signIn('viewer');
        return await acpInbox.verify({ owner, relay, request, startManaged, threadId, capture: BrowserSignIn.capture });
      }
      await CloudRegistration.verify({ browser, relay, mailboxUrl, password, request, capture: BrowserSignIn.capture });
      await AccountDeletion.verify({ browser, relay, mailboxUrl, password, request, identity });
      const outsider = await browser.newContext({ locale: 'en-US', ignoreHTTPSErrors: true });
      const outsidePage = await outsider.newPage();
      await outsidePage.goto(relay);
      const pairing = outsidePage.getByRole('button', { name: 'Pair with a computer', exact: true });
      await pairing.click();
      const pairingDialog = outsidePage.getByRole('dialog', { name: 'Pair with a computer', exact: true });
      await pairingDialog.getByLabel('Pairing code', { exact: true }).waitFor();
      await pairingDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await outsidePage.getByRole('link', { name: 'Sign in with your work account' }).click();
      await outsidePage.locator('input[name="username"]').fill('outside');
      await outsidePage.locator('input[name="password"]').fill(password);
      await outsidePage.locator('input[name="password"]').press('Enter');
      await outsidePage
        .getByText('Sign-in failed or your account does not have access to this Cloud.', { exact: true })
        .waitFor();
      await outsider.close();
      const owner = await signIn('viewer');
      await owner.page.getByText('Renamed from direct client', { exact: true }).waitFor();
      const cookie = (await owner.context.cookies(relay)).find(({ name }) => name === COOKIE);
      assert.equal((await request(owner.context, '/cloud')).canCreateTeam, true);
      assert(cookie?.httpOnly && cookie.secure && cookie.sameSite === 'Lax');

      const member = await signIn('unassigned');
      const before = await request(member.context, '/cloud');
      assert.deepEqual(before.teams, []);
      assert.equal(before.personal, false);
      assert.equal(before.canCreateTeam, false);
      await request(member.context, '/cloud/teams', 'POST', { name: 'Restricted fixture' }, 403);

      const joinHelp = member.page.getByText('Ask a team owner to email you an invitation.', { exact: false });
      await joinHelp.waitFor();
      await BrowserSignIn.capture(member.page, '03-join', joinHelp);

      for (const username of ['unverified', 'duplicate']) {
        const identity = await browser.newContext({ locale: 'en-US', ignoreHTTPSErrors: true });
        try {
          const page = await identity.newPage();
          await page.goto(relay);
          await page.getByRole('link', { name: 'Sign in with your work account' }).click();
          await page.locator('input[name="username"]').fill(username);
          await page.locator('input[name="password"]').fill(password);
          await page.locator('input[name="password"]').press('Enter');
          if (username === 'unverified') {
            await page.getByRole('heading', { name: /email verification/i }).waitFor();
          } else {
            await page
              .getByText('This email is already linked to a different Cloud account.', { exact: false })
              .waitFor();
          }
          assert.equal(
            (await identity.cookies(relay)).some(({ name }) => name === COOKIE),
            false,
          );
        } finally {
          await identity.close();
        }
      }

      const createTeam = owner.page.getByRole('button', { name: 'Create team', exact: true });
      assert.equal(await owner.page.getByLabel('Team name', { exact: true }).count(), 0);
      await createTeam.click();
      const teamDialog = owner.page.getByRole('dialog', { name: 'Create team', exact: true });
      await teamDialog.waitFor();
      assert(await teamDialog.evaluate((dialog) => dialog.matches(':modal')));
      await teamDialog.getByLabel('Team name').fill('Discarded draft');
      await owner.page.keyboard.press('Escape');
      await teamDialog.waitFor({ state: 'hidden' });
      assert(await createTeam.evaluate((launcher) => launcher === document.activeElement));
      await createTeam.click();
      const teamName = teamDialog.getByLabel('Team name', { exact: true });
      assert.equal(await teamName.inputValue(), '');
      await teamName.fill('Engineering');
      await BrowserSignIn.capture(owner.page, '02-create', teamDialog);
      await teamDialog.getByRole('button', { name: 'Create team', exact: true }).click();
      await owner.page.getByRole('heading', { name: 'Connect your first computer', exact: true }).waitFor();
      const teamA = await Poll.until('the new team in the owner inventory', async () =>
        (await request(owner.context, '/cloud')).teams.find(({ name }) => name === 'Engineering'),
      );
      await owner.page.getByRole('button', { name: 'Set up a computer', exact: true }).click();
      const teamB = await request(owner.context, '/cloud/teams', 'POST', { name: 'Platform' }, 201);
      const a = '/cloud/teams/' + teamA.id;
      const b = '/cloud/teams/' + teamB.id;
      await request(member.context, a, 'GET', undefined, 404);

      const enrollDialog = owner.page.getByRole('dialog', { name: 'Add a computer', exact: true });
      await enrollDialog.getByRole('heading', { name: 'How will you connect?', exact: true }).waitFor();
      assert(await enrollDialog.evaluate((dialog) => dialog.matches(':modal')));
      assert.equal(await enrollDialog.getByLabel('Computer name').inputValue(), 'Desktop computer');
      await enrollDialog.getByText('Advanced: manual connector setup', { exact: true }).click();
      await enrollDialog.getByRole('button', { name: /^Existing pi-kit computer/ }).click();
      await Poll.until(
        'the suggested name to follow the chosen setup',
        async () => (await enrollDialog.getByLabel('Computer name').inputValue()) === 'pi-kit computer',
      );
      await enrollDialog.getByLabel('Computer name').fill('Team workstation');
      await BrowserSignIn.capture(owner.page, '04-enroll', enrollDialog);
      await enrollDialog.getByRole('button', { name: 'Continue', exact: true }).click();
      await enrollDialog.getByRole('heading', { name: 'Connect Team workstation', exact: true }).waitFor();
      const copy = enrollDialog.getByRole('button', { name: 'Copy connector setup' });
      await BrowserSignIn.capture(owner.page, '05-connector', copy);
      await copy.click();
      await enrollDialog.getByText('Connector settings copied.', { exact: true }).waitFor();
      const environment = Object.fromEntries(
        (await owner.page.evaluate(() => navigator.clipboard.readText())).split('\n').map((line) => line.split('=')),
      );
      assert.equal(environment.PI_KIT_REMOTE_URL, relay);
      const managed = { id: environment.PI_KIT_REMOTE_HOST_ID, connectorKey: environment.PI_KIT_REMOTE_CONNECTOR_KEY };
      assert.match(managed.connectorKey, /^[A-Za-z0-9_-]{43}$/);
      await enrollDialog.locator('[data-testid="connect-state"][data-connected="false"]').waitFor();
      await enrollDialog.getByRole('button', { name: 'Close and finish later', exact: true }).click();
      await enrollDialog.waitFor({ state: 'hidden' });
      // The team page selects its first computer after refreshing the inventory. Let that navigation finish first.
      await owner.page.waitForURL((url) => url.pathname === `/teams/${teamA.id}/computers/${managed.id}`);
      await owner.page.getByRole('button', { name: 'Team settings', exact: true }).click();
      await owner.page.getByRole('tab', { name: 'Computers', exact: true }).press('ArrowRight');
      await owner.page.getByRole('tab', { name: 'Members', exact: true, selected: true }).waitFor();
      await owner.page.waitForURL(/\/settings\/members$/);
      await owner.page.reload();
      await owner.page.getByRole('tab', { name: 'Members', exact: true, selected: true }).waitFor();
      assert.match(new URL(owner.page.url()).pathname, /\/settings\/members$/);
      const email = 'unassigned@example.invalid';
      await request(owner.context, a + '/members', 'PUT', { subject: memberSubject, role: 'viewer' }, 409);
      await request(member.context, a + '/invitations', 'POST', { email, role: 'viewer' }, 404);
      const received = new Set();
      const findInvite = async (count) => {
        const latest = await Poll.until('the invitation email in Mailpit', async () => {
          const inbox = await (await fetch(mailboxUrl + '/api/v1/messages')).json();
          const invitations = inbox.messages.filter(({ Subject }) => Subject === 'Join Engineering on pi-kit Cloud');
          return invitations.length === count ? invitations.find(({ ID }) => !received.has(ID)) : undefined;
        });
        received.add(latest.ID);
        assert.deepEqual(
          latest.To.map(({ Address }) => Address),
          [email],
        );
        const message = await (await fetch(mailboxUrl + '/api/v1/message/' + latest.ID)).json();
        const line = message.Text.split(/\r?\n/).find((text) => text.startsWith('Review invitation: '));
        const link = new URL(line.slice('Review invitation: '.length));
        assert.equal(link.origin, relay);
        const token = new URLSearchParams(link.hash.slice(1)).get('invite');
        assert.match(token, /^[A-Za-z0-9_-]{43}$/);
        return { link, token };
      };

      await owner.page.getByRole('button', { name: 'Invite by email', exact: true }).click();
      const invitation = owner.page.getByRole('dialog', { name: 'Invite by email', exact: true });
      await invitation.getByLabel('Email address', { exact: true }).fill('UNASSIGNED@example.invalid');
      await invitation.getByLabel('Role', { exact: true }).selectOption('viewer');
      await BrowserSignIn.capture(owner.page, '06-members', invitation);
      await invitation.getByRole('button', { name: 'Send invitation' }).click();
      await invitation.waitFor({ state: 'hidden' });
      const first = await findInvite(1);
      await request(member.context, a, 'GET', undefined, 404);
      await request(owner.context, '/cloud/invitations/preview', 'POST', { token: first.token }, 403);
      await owner.page.getByRole('button', { name: 'Resend email', exact: true }).click();
      const resent = await findInvite(2);
      assert.notEqual(resent.token, first.token);
      await request(member.context, '/cloud/invitations/accept', 'POST', { token: first.token }, 404);
      await owner.page.getByRole('button', { name: /^Revoke the invitation for / }).click();
      await owner.page
        .getByRole('dialog', { name: 'Revoke invitation', exact: true })
        .getByRole('button', { name: 'Revoke invitation', exact: true })
        .click();
      await owner.page.getByRole('status').filter({ hasText: 'Invitation revoked.' }).waitFor();
      await request(member.context, '/cloud/invitations/accept', 'POST', { token: resent.token }, 404);

      await owner.page.getByRole('button', { name: 'Invite by email', exact: true }).click();
      await invitation.getByLabel('Email address', { exact: true }).fill(email);
      await invitation.getByRole('button', { name: 'Send invitation' }).click();
      const invited = await findInvite(3);
      const personalOnly = await signIn('personal-only');
      try {
        await personalOnly.page.goto(invited.link.href);
        await personalOnly.page
          .getByText('Sign in with the organization account that received this invitation.', { exact: true })
          .waitFor();
        await personalOnly.page.getByRole('button', { name: 'Switch account', exact: true }).click();
        const organizationSignIn = personalOnly.page.getByRole('link', { name: 'Sign in with your work account' });
        await organizationSignIn.waitFor();
        assert.equal(new URL(await organizationSignIn.getAttribute('href'), relay).searchParams.get('switch'), '1');
        await organizationSignIn.click();
        await personalOnly.page.locator('input[name="password"]').waitFor();
        const restartLogin = personalOnly.page.locator('#reset-login');
        if (await restartLogin.count()) await restartLogin.click();
        await personalOnly.page.locator('input[name="username"]').fill('unassigned');
        await personalOnly.page.locator('input[name="password"]').fill(password);
        await personalOnly.page.locator('input[name="password"]').press('Enter');
        await personalOnly.page.getByRole('heading', { name: 'Join Engineering', exact: true }).waitFor();
      } finally {
        await personalOnly.context.close();
      }
      await member.page.getByTestId('cloud-profile').click();
      await member.page.getByRole('button', { name: 'Sign out', exact: true }).click();
      await member.page.getByRole('link', { name: 'Sign in with your work account' }).waitFor();
      await member.page.goto(invited.link.href);
      await member.page.getByRole('heading', { name: 'Join your team' }).waitFor();
      await member.page.getByRole('button', { name: 'Show invitation QR code' }).click();
      const qrDialog = member.page.getByRole('dialog', { name: 'Team invitation QR code' });
      const qr = qrDialog.getByRole('img', { name: 'Team invitation QR code' });
      assert.equal(await BrowserSignIn.readQr(qr), invited.link.href);
      await qrDialog.getByRole('button', { name: 'Close', exact: true }).click();
      await member.page.getByRole('link', { name: 'Sign in with your work account' }).click();
      await member.page.locator('input[name="username"]').fill('unassigned');
      await member.page.locator('input[name="password"]').fill(password);
      await member.page.locator('input[name="password"]').press('Enter');
      const join = member.page.getByRole('heading', { name: 'Join Engineering', exact: true });
      await join.waitFor();
      await BrowserSignIn.capture(member.page, '06-email-accepted', join);
      await member.page.getByRole('button', { name: 'Join team', exact: true }).click();
      await Poll.until('the new member has access', async () => (await request(member.context, a)).role === 'viewer');
      await member.page
        .getByRole('button', { name: 'Workspace', exact: true })
        .and(member.page.locator('[aria-current="page"]'))
        .waitFor();
      await member.page.getByRole('heading', { name: 'Team workstation', exact: true }).waitFor();
      assert.equal(
        (await request(member.context, '/cloud/invitations/accept', 'POST', { token: invited.token })).state,
        'accepted',
      );
      await owner.page.getByRole('button', { name: 'Refresh', exact: true }).click();
      await owner.page.getByText(email, { exact: true }).waitFor();
      console.info('Verified unique verified email, invitation delivery, resend, revocation, sign-in, and acceptance.');
      await request(member.context, b, 'GET', undefined, 404);
      const memberFleet = await request(member.context, '/cloud');
      assert.deepEqual(
        memberFleet.remotes.map(({ teamId }) => teamId),
        [teamA.id],
      );
      await request(member.context, a + '/skills', 'PATCH', { skills: [] }, 403);
      const other = await request(owner.context, b + '/remotes', 'POST', { name: 'Other workstation' }, 201);
      const reportPath = (id, days = 7) => `/cloud/hosts/${id}/session-activity?days=${days}`;
      assert.equal((await request(owner.context, reportPath(other.id))).status, 'offline');
      await request(member.context, reportPath(other.id), 'GET', undefined, 404);
      await request(owner.context, reportPath('personal'), 'GET', undefined, 404);
      await request(owner.context, reportPath(managed.id, 365), 'GET', undefined, 400);
      const readPolicyState = async () => (await request(owner.context, a)).remotes[0].policyState;
      assert.equal((await readPolicyState()).state, 'unconfirmed');
      await startManaged(managed);
      const destinationThread = await startManaged(other, true);
      await Poll.until('the destination connector', async () => (await request(owner.context, b)).remotes[0].connected);
      await Poll.until(
        'the enrolled managed connector',
        async () => (await request(owner.context, a)).remotes[0].connected,
      );
      if (verifyPhoneWeb) {
        const safari = await webkit.launch();
        try {
          const phone = await safari.newContext({
            ...devices['iPhone 13'],
            locale: 'en-US',
            ignoreHTTPSErrors: true,
            storageState: await owner.context.storageState(),
          });
          const page = await phone.newPage();
          await page.goto(relay);
          const tabs = page.getByRole('navigation', { name: 'Workspace sections', exact: true });
          const fleet = tabs.getByRole('button', { name: 'Fleet', exact: true });
          await fleet.waitFor();
          assert.equal(await fleet.getAttribute('aria-current'), 'page');
          assert.equal(await page.locator('.rail').count(), 0);
          const workstation = page.getByRole('button', { name: /^Team workstation/ });
          await workstation.waitFor();
          await BrowserSignIn.capture(page, 'mobile-webkit-fleet');
          const filters = page.getByRole('button', { name: 'Filters', exact: true });
          assert.equal(await filters.getAttribute('aria-expanded'), 'false');
          await filters.click();
          await page.getByLabel('Filter by team', { exact: true }).waitFor();
          await filters.click();
          await page.getByRole('button', { name: 'Actions for Team workstation', exact: true }).click();
          const fleetActions = page.getByRole('dialog', { name: 'Team workstation', exact: true });
          await fleetActions.getByRole('button', { name: 'Remove computer', exact: true }).waitFor();
          await fleetActions.getByRole('button', { name: 'Close', exact: true }).click();
          for (const width of [320, 390]) {
            await page.setViewportSize({ width, height: 844 });
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
            assert((await tabs.boundingBox()).y + (await tabs.boundingBox()).height <= 845);
          }
          await page.getByRole('button', { name: 'Account and workspace', exact: true }).click();
          const accountSheet = page.getByRole('dialog', { name: 'Account and workspace', exact: true });
          await accountSheet.getByRole('link', { name: 'Account security', exact: true }).waitFor();
          await BrowserSignIn.capture(page, 'mobile-webkit-account');
          await accountSheet.getByRole('button', { name: 'Close', exact: true }).click();
          await workstation.click();
          const row = page.locator(`[data-thread="${threadId}"]`);
          const workbench = page.locator('iframe[title="pi-kit workbench"]');
          await row.waitFor();
          assert.equal(await workbench.count(), 0);
          assert.equal(await page.locator('.transcript-pane').count(), 0);
          assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
          assert((await row.boundingBox()).y < (await tabs.boundingBox()).y);
          await BrowserSignIn.capture(page, 'mobile-webkit-workspace');
          await row.click();
          await workbench.contentFrame().locator('pk-root').waitFor();
          assert.equal(new URL(await workbench.getAttribute('src'), relay).searchParams.get('thread'), threadId);
          await page.getByRole('button', { name: 'All sessions', exact: true }).click();
          await row.waitFor();
          await page.getByRole('button', { name: 'Computer actions', exact: true }).click();
          await page
            .getByRole('dialog', { name: 'Computer actions', exact: true })
            .getByRole('button', { name: 'Remove computer', exact: true })
            .waitFor();
          await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
          await page.setViewportSize({ width: 1024, height: 844 });
          await workbench.contentFrame().locator('pk-root').waitFor();
          assert.equal(new URL(await workbench.getAttribute('src'), relay).searchParams.has('thread'), false);
          assert.equal(await row.count(), 0);
          console.info(
            'Verified the mobile session list, opening a thread, returning and resizing to the desktop workbench.',
          );
        } finally {
          await safari.close();
        }
      }
      if (verifyWorkbench) {
        const prefix = '/workbench/' + managed.id;
        const archive = a + '/session-archive';
        assert.equal((await request(owner.context, archive)).enabled, false);
        await request(member.context, archive, 'PUT', { enabled: true }, 403);
        await request(owner.context, archive, 'PUT', { enabled: true }, 204);
        const child = await owner.context.newPage();
        await child.goto(relay + prefix + '?thread=' + encodeURIComponent(threadId));
        await child.locator('pk-chat copilot-chat-view').waitFor();
        assert.equal(await child.locator('pk-onboarding').count(), 0);
        assert.equal(await child.locator('[data-testid="new-thread-page"], [data-testid="where-error"]').count(), 0);
        assert(await request(owner.context, prefix + '/api/copilotkit/info'));
        const challenge = 'Generate an interactive Cloud preview.';
        const input = child.locator('pk-chat textarea');
        await input.fill(challenge);
        await input.press('Enter');
        await Poll.until('the genuine workbench prompt to reach the remote model', () =>
          modelCalls.find((entry) => entry.prompt.includes(challenge)),
        );
        await child.getByText('Cloud model answered.', { exact: true }).first().waitFor();
        const sandbox = child.getByTestId('open-generative-ui-final-sandbox');
        const preview = sandbox.contentFrame();
        await preview.getByRole('button', { name: 'Show result' }).click();
        await preview.getByText('Preview works').waitFor();
        assert.equal(await sandbox.getAttribute('sandbox'), 'allow-scripts');
        assert.equal(await sandbox.getAttribute('src'), relay + '/api/genui-sandbox/frame.html');
        await request(owner.context, prefix + '/api/genui-sandbox/frame.html', 'GET', undefined, 404);
        await child.reload();
        await preview.getByRole('button', { name: 'Show result' }).waitFor();
        console.info('Verified a generated preview, its interaction and its restoration through the Cloud workbench.');
        const model = child.locator('pk-model-picker button[aria-haspopup="dialog"]').first();
        await model.click();
        await child.locator('pk-model-panel').getByText('llama3.2', { exact: true }).first().click();
        const image = await readFile(new URL('../../apps/renderer/public/icons/icon-512.png', import.meta.url));
        assert(image.length > 64 * 1024, 'The fixture must exercise the workbench request limit.');
        await child.locator('pk-chat input[type="file"]').first().setInputFiles({
          name: 'workbench-attachment.png',
          mimeType: 'image/png',
          buffer: image,
        });
        await child.locator('copilot-chat-attachment-queue img').first().waitFor();
        const imagePrompt = 'Reply to the attached Cloud workbench image.';
        await input.fill(imagePrompt);
        await child.getByTestId('send').click();
        const imageCall = await Poll.until('the workbench image to reach the remote model', () =>
          modelCalls.find((entry) => entry.prompt.includes(imagePrompt)),
        );
        assert.match(imageCall.context, /data:image\/png;base64,/);
        await Poll.until('the workbench session to be archived', async () => {
          const { sessions } = await request(owner.context, archive);
          return sessions.some((session) => session.thread === threadId && session.host === managed.id);
        });
        const snapshot = await Poll.until('the current exchange in the saved pi-kit session', async () => {
          const archived = await request(owner.context, archive + '/' + managed.id + '/' + threadId);
          return JSON.stringify(archived.messages).includes(challenge) && archived;
        });
        assert.equal(snapshot.thread, threadId);
        const threadPath = prefix + '/api/threads/' + threadId;
        await request(member.context, threadPath, 'PATCH', { archived: true }, 403);
        await request(owner.context, threadPath, 'PATCH', { archived: true, worktree: 'remove' }, 404);
        assert.equal((await request(owner.context, threadPath, 'PATCH', { archived: true })).archived, true);
        assert.equal((await request(owner.context, threadPath, 'PATCH', { archived: false })).archived, false);
        await request(owner.context, threadPath + '/fork', 'POST', { cwd: '/tmp' }, 404);
        const fork = await request(owner.context, threadPath + '/fork', 'POST', {}, 201);
        assert.notEqual(fork.id, threadId);
        await request(member.context, '/workbench/' + other.id + '/api/threads', 'GET', undefined, 404);
        await request(member.context, prefix + '/api/copilotkit/agent/pi/run', 'POST', { threadId }, 403);
        await request(owner.context, prefix + '/api/pi-settings/providers', 'GET', undefined, 404);
        await request(owner.context, archive, 'PUT', { enabled: false }, 204);
        assert.deepEqual(await request(owner.context, a + '/keys/rewrap', 'POST'), { rewrapped: 0 });
        const saved = archive + '/' + managed.id + '/' + threadId;
        assert.equal((await request(owner.context, saved)).thread, threadId);
        await request(member.context, archive, 'DELETE', undefined, 403);
        await request(owner.context, saved, 'DELETE', undefined, 204);
        await request(owner.context, saved, 'GET', undefined, 404);
        await request(owner.context, archive, 'DELETE', undefined, 204);
        assert.deepEqual((await request(owner.context, archive)).sessions, []);
        assert.equal((await request(owner.context, threadPath)).id, threadId);
        await BrowserSignIn.verifyRooms(child, request, member.context, prefix, hostSettings);
        await child.close();
        await MobileSignIn.verify({
          browser,
          relay,
          password,
          teamId: teamA.id,
          otherTeamId: teamB.id,
          host: managed.id,
          workbenchThread: threadId,
        });
        console.info(
          'Verified the desktop CopilotKit workbench through Cloud, workspace-scoped access, and opt-in session recording.',
        );
        await MobileInvitation.verify({
          browser,
          relay,
          password,
          invitation: invited.link,
          teamName: teamA.name,
          capture: BrowserSignIn.capture,
        });
        return;
      }
      await member.page.getByRole('heading', { name: 'Renamed from direct client', exact: true }).waitFor();
      await member.page.getByText('Your viewer role has read-only access.', { exact: true }).waitFor();
      console.info('Verified the team-scoped invitation opens the only session when its computer connects.');
      await MobileSignIn.verify({
        browser,
        relay,
        password,
        teamId: teamA.id,
        otherTeamId: teamB.id,
        host: managed.id,
      });
      await MobileInvitation.verify({
        browser,
        relay,
        password,
        invitation: invited.link,
        teamName: teamA.name,
        capture: BrowserSignIn.capture,
      });
      const host = '/hosts/' + managed.id + '/command';
      const command = (context, body, status = 200) => request(context, host, 'POST', { threadId, ...body }, status);
      assert.equal((await command(member.context, { type: 'transcript' })).status, 'transcript');
      await command(member.context, { type: 'stop' }, 403);
      await request(member.context, '/hosts/' + other.id + '/command', 'POST', { type: 'transcript', threadId }, 404);

      await owner.page.getByRole('tab', { name: 'Policy', exact: true }).click();
      await request(member.context, a + '/host-policy', 'PUT', { roomsDisabled: true, attendantDisabled: true }, 403);
      await request(owner.context, '/cloud/hosts/' + managed.id + '/policy', 'GET', undefined, 401);
      assert.equal((await readEnrollmentPolicy(managed.id, other.connectorKey)).status, 401);
      const legacy = await readEnrollmentPolicy(managed.id, managed.connectorKey);
      assert.equal(legacy.status, 200);
      assert.deepEqual(JSON.parse(legacy.body), { roomsDisabled: false, attendantDisabled: false });
      const firstPolicy = await Poll.until('the initial host policy receipt', async () => {
        const state = await readPolicyState();
        return state?.state === 'applied' && state;
      });
      const versioned = await readEnrollmentPolicy(managed.id, managed.connectorKey, true);
      assert.equal(versioned.status, 200);
      assert.deepEqual(JSON.parse(versioned.body), { policy: JSON.parse(legacy.body), revision: firstPolicy.revision });
      assert.equal((await sendPolicyReceipt(managed.id, other.connectorKey, firstPolicy.revision)).status, 401);
      const settingsKey = 'pi-kit.cloudHostPolicy';
      await Poll.until('both backends have their default host settings', async () => {
        const first = await (await hostSettings('/settings')).json();
        const second = await otherHostSettings();
        return first[settingsKey]?.sync === 'current' && second[settingsKey]?.sync === 'current';
      });
      const write = (route, body, method = 'PUT') =>
        hostSettings(route, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal((await write('/settings/collaboration.rooms', { value: true })).status, 204);
      assert.equal(
        (await write('/settings/attendant', { value: { enabled: true, when: { onEnd: false, onInterrupt: false } } }))
          .status,
        204,
      );
      await owner.page.getByRole('button', { name: 'Edit computer settings', exact: true }).click();
      await owner.page.getByLabel('Disable Rooms', { exact: true }).check();
      await owner.page.getByLabel('Disable Attendant', { exact: true }).check();
      await owner.page.getByRole('button', { name: 'Save computer settings' }).click();
      const blocked = await Poll.until('the host enforces both Cloud locks', async () => {
        const settings = await (await hostSettings('/settings')).json();
        return (
          settings[settingsKey]?.policy.attendantDisabled && settings[settingsKey]?.policy.roomsDisabled && settings
        );
      });
      const appliedPolicy = await Poll.until('the updated host policy receipt', async () => {
        const state = await readPolicyState();
        return state?.state === 'applied' && state.revision > firstPolicy.revision && state;
      });
      assert.equal(appliedPolicy.revision, firstPolicy.revision + 1);
      assert.equal(appliedPolicy.appliedRevision, blocked[settingsKey].revision);
      assert(appliedPolicy.confirmedAt);
      assert.equal((await sendPolicyReceipt(managed.id, managed.connectorKey, firstPolicy.revision)).status, 409);
      await request(owner.context, a + '/host-policy', 'PUT', { roomsDisabled: true, attendantDisabled: true }, 204);
      assert.equal((await readPolicyState()).revision, appliedPolicy.revision);
      const policyFleet = await request(owner.context, '/cloud');
      assert.equal(policyFleet.remotes.find(({ id }) => id === managed.id).policyState.state, 'applied');
      assert.equal(blocked['collaboration.rooms'], false);
      assert.equal(blocked.attendant.enabled, false);
      assert.equal((await hostSettings('/rooms')).status, 404);
      assert.equal((await write('/settings/collaboration.rooms', { value: true })).status, 403);
      assert.equal((await write('/attendant/settings', { enabled: true }, 'PATCH')).status, 403);
      assert.equal((await write('/settings/' + settingsKey, { value: null })).status, 403);
      assert.deepEqual((await otherHostSettings())[settingsKey].policy, {
        roomsDisabled: false,
        attendantDisabled: false,
      });

      await request(owner.context, a + '/host-policy', 'PUT', { roomsDisabled: false, attendantDisabled: false }, 204);
      await Poll.until('removing the locks restores the saved local settings', async () => {
        const settings = await (await hostSettings('/settings')).json();
        return settings['collaboration.rooms'] && settings.attendant?.enabled;
      });
      await request(
        owner.context,
        a + '/host-policy',
        'PUT',
        { roomsDisabled: false, attendantDisabled: false, directAccessLocked: true },
        204,
      );
      await Poll.until('the host learns that the team requires Cloud sign-in for remote access', async () => {
        const settings = await (await hostSettings('/settings')).json();
        return settings[settingsKey]?.policy.directAccessLocked === true;
      });
      const withoutLockSupport = await readEnrollmentPolicy(managed.id, managed.connectorKey, true);
      assert.deepEqual(JSON.parse(withoutLockSupport.body).policy, { roomsDisabled: false, attendantDisabled: false });
      assert.equal((await otherHostSettings())[settingsKey].policy.directAccessLocked, undefined);
      await request(owner.context, a + '/host-policy', 'PUT', { roomsDisabled: false, attendantDisabled: false }, 204);
      await Poll.until('lifting the requirement reaches the host', async () => {
        const settings = await (await hostSettings('/settings')).json();
        return settings[settingsKey]?.policy && settings[settingsKey].policy.directAccessLocked === undefined;
      });
      await request(owner.context, a + '/host-policy', 'PUT', { roomsDisabled: true, attendantDisabled: true }, 204);
      await Poll.until('the restored locks are cached for the offline test', async () => {
        const settings = await (await hostSettings('/settings')).json();
        return settings[settingsKey]?.policy.roomsDisabled && settings[settingsKey]?.policy.attendantDisabled;
      });
      await BrowserSignIn.capture(owner.page, 'cloud-managed-host-policy');
      await owner.page.getByRole('button', { name: 'Add key', exact: true }).click();
      const keyDialog = owner.page.getByRole('dialog', { name: 'Add provider key' });
      await keyDialog.getByLabel('Provider ID').fill('llama-swap');
      await owner.page.getByLabel('API key').fill(teamKey);
      await owner.page.getByRole('button', { name: 'Save key', exact: true }).click();
      const saved = await Poll.until('provider key saved through the browser', async () => {
        const current = await request(owner.context, a);
        return current.providers.includes('llama-swap') && current;
      });
      await keyDialog.waitFor({ state: 'hidden' });
      await owner.page.getByRole('button', { name: 'Replace key', exact: true }).click();
      const replaceKey = owner.page.getByRole('dialog', { name: 'Replace provider key' });
      assert.equal(await replaceKey.getByLabel('API key').inputValue(), '');
      await replaceKey.getByRole('button', { name: 'Cancel', exact: true }).click();
      assert.deepEqual(saved.providers, ['llama-swap']);
      assert(!JSON.stringify(saved).includes(teamKey));
      const sealed = encryptedKey();
      assert(sealed.length && !sealed.includes(teamKey));
      assert.match(sealed, /^v1\.fixture-current\./);
      await request(member.context, a + '/keys/rewrap', 'POST', undefined, 403);
      assert.deepEqual(await request(owner.context, a + '/keys/rewrap', 'POST'), { rewrapped: 0 });
      await owner.page.getByRole('button', { name: 'Edit local requirements', exact: true }).click();
      await owner.page.getByLabel('Skill names, one per line').fill('cloud-policy');
      await BrowserSignIn.capture(
        owner.page,
        '07-policy',
        owner.page.getByRole('dialog', { name: 'Edit local skill requirements' }),
      );
      await owner.page.getByRole('button', { name: 'Save required skills' }).click();
      await Poll.until('skill policy saved in team settings', async () =>
        (await request(owner.context, a)).requiredSkills.includes('cloud-policy'),
      );
      await Poll.until('the current required skills cached on the host', async () => {
        const settings = await (await hostSettings('/settings')).json();
        const policy = settings[settingsKey];
        return policy?.sync === 'current' && policy.requiredSkills?.includes('cloud-policy');
      });
      await BrowserSignIn.capture(owner.page, 'cloud-policy');
      await owner.page.getByRole('button', { name: 'Workspace', exact: true }).click();
      const sessionPane = owner.page.getByRole('region', { name: 'Sessions', exact: true });
      const searchSessions = sessionPane.getByRole('searchbox', { name: 'Find a session' });
      await searchSessions.fill('does not exist');
      await sessionPane.getByText('No sessions match your search.').waitFor();
      await searchSessions.fill('renamed');
      const sessionRow = sessionPane.getByRole('button', { name: 'Renamed from direct client', exact: true });
      await sessionRow.press('Enter');
      await Poll.until(
        'the shared session row to be selected',
        async () => (await sessionRow.getAttribute('aria-current')) === 'true',
      );
      console.info('Verified session filtering and keyboard selection in the shared pane.');
      const operationId = randomUUID();
      const prompt = { type: 'prompt', operationId, text: 'Use the team policy.' };
      const conversation = owner.page.getByRole('log', { name: 'Conversation' });
      await conversation.waitFor();
      const streamed = conversation.locator('pk-prose .pk-caret').getByText(/^Cloud(?! model answered\.$)/);
      assert.equal((await command(owner.context, prompt)).status, 'accepted');
      await streamed.waitFor();
      await conversation.getByText('Cloud model answered.', { exact: true }).waitFor();
      await Poll.until('the managed model request', () =>
        modelCalls.find((call) => call.prompt.includes('Use the team policy.')),
      );
      const call = modelCalls.find((call) => call.prompt.includes('Use the team policy.'));
      assert.equal(call.authorization, `Bearer ${teamKey}`);
      assert.match(call.context, /CLOUD_POLICY_FIXTURE/);
      assert.doesNotMatch(call.prompt, /CLOUD_POLICY_FIXTURE/);
      if (verifyPolicyOutage) return;
      await Poll.until('a replayed reply from the host', async () =>
        (await command(owner.context, { type: 'transcript' })).transcript?.messages.some(
          ({ text }) => text === 'Cloud model answered.',
        ),
      );
      assert.equal((await command(owner.context, prompt)).status, 'accepted');
      const conflictingRetry = await command(owner.context, { ...prompt, text: 'Different command with the same ID.' });
      assert.equal(conflictingRetry.status, 'rejected');
      assert.match(conflictingRetry.message, /operation ID/);
      assert.equal(modelCalls.filter((entry) => entry.prompt.includes('Use the team policy.')).length, 1);

      const today = new Date().toISOString().slice(0, 10);
      const range = `from=${today}&to=${today}`;
      const usageReport = (context, team, parameters, status = 200) =>
        request(context, `${team}/usage?${range}&${parameters}`, 'GET', undefined, status);
      const shared = await Poll.until('one measured Cloud prompt', async () => {
        const usage = await usageReport(owner.context, a, 'scope=team&source=interactive');
        return usage.coverage.measured === 1 && usage;
      });
      assert.equal(shared.totals.requests, 1);
      assert.equal(shared.daily.length, 1);
      assert.equal(shared.daily[0].day, today);
      assert.equal(shared.daily[0].requests, shared.totals.requests);
      assert.equal(shared.previous.coverage.operations, 0);
      assert.equal(shared.totals.input, 120);
      assert.equal(shared.totals.cost.unknownLines, 1);
      assert.notEqual(shared.byProject[0].project, 'Unknown project');
      assert.doesNotMatch(JSON.stringify(shared), /Use the team policy|Cloud model answered|CLOUD_POLICY_FIXTURE/);
      const personalUsage = await usageReport(member.context, a, 'scope=mine');
      assert.equal(personalUsage.totals.requests, 0);
      assert.deepEqual(personalUsage.byActor, []);
      await usageReport(member.context, a, 'scope=team', 403);
      await usageReport(member.context, b, 'scope=mine', 403);
      const usageExport = new URL(`/api/remote${a}/usage/export.csv?${range}`, relay).href;
      assert.equal((await member.context.request.get(usageExport)).status(), 403);
      const csv = await owner.context.request.get(usageExport);
      assert.equal(csv.status(), 200);
      assert.match(csv.headers()['content-type'], /^text\/csv/);
      const exportedUsage = await csv.text();
      assert.match(exportedUsage, /input_tokens/);
      assert.doesNotMatch(exportedUsage, /Use the team policy|Cloud model answered|CLOUD_POLICY_FIXTURE/);

      await owner.page.getByText('Cloud model answered.', { exact: true }).waitFor();
      await BrowserSignIn.capture(owner.page, 'cloud-workspace');
      await BrowserSignIn.capture(
        owner.page,
        '08-threads',
        owner.page.getByRole('heading', { name: 'Renamed from direct client' }),
      );

      const report = await request(member.context, reportPath(managed.id));
      assert.equal(report.status, 'ready');
      const completed = report.sessions.find(({ id }) => id === threadId);
      assert(completed, 'The activity report includes the real host thread.');
      assert.equal(completed.lastRun, 'finished');
      assert.equal(completed.title, 'Renamed from direct client');
      assert.equal(typeof completed.project, 'string');
      assert(!Object.hasOwn(completed, 'messages') && !Object.hasOwn(completed, 'cwd'));
      await request(member.context, reportPath(other.id), 'GET', undefined, 404);
      const ownerNav = owner.page.getByRole('navigation', { name: 'Workspace sections' });
      await ownerNav.getByRole('button', { name: 'Sessions', exact: true }).click();
      const activity = owner.page.getByRole('region', { name: 'Session activity report' });
      await activity.getByRole('status').filter({ hasText: '2 of 2 computers reported.' }).waitFor();
      await activity.getByRole('button', { name: /^Archived project session/ }).click();
      await owner.page.getByRole('heading', { name: 'Archived project session' }).waitFor();
      await ownerNav.getByRole('button', { name: 'Sessions', exact: true }).click();
      await activity.getByRole('status').filter({ hasText: '2 of 2 computers reported.' }).waitFor();
      await activity.getByLabel('Activity window').selectOption('30');
      await activity.getByLabel('Team', { exact: true }).selectOption(teamA.id);
      await activity.getByRole('status').filter({ hasText: '1 of 1 computers reported.' }).waitFor();
      await activity.getByRole('searchbox', { name: 'Find work' }).fill('Renamed');
      await activity.getByRole('button', { name: /^Renamed from direct client/ }).click();
      await owner.page.getByRole('heading', { name: 'Renamed from direct client' }).waitFor();

      const draft = owner.page.getByLabel('Message', { exact: true });
      await draft.fill('Draft stays on Engineering.');
      const fleet = owner.page.getByRole('region', { name: 'Team computers' });
      await owner.page.getByRole('button', { name: 'Fleet', exact: true }).click();
      const platform = fleet.getByRole('button', { name: /^Other workstation/ });
      try {
        await platform.getByText('Online', { exact: true }).waitFor({ timeout: 15_000 });
        await platform.getByText('Policy applied', { exact: true }).waitFor({ timeout: 15_000 });
        await fleet
          .getByRole('button', { name: /^Team workstation/ })
          .getByText('Online', { exact: true })
          .waitFor();
      } catch (error) {
        console.error('Fleet browser state', await owner.page.getByRole('main').ariaSnapshot({ timeout: 5000 }));
        throw error;
      }
      const connectionFilter = fleet.getByRole('radiogroup', { name: 'Filter by connection' });
      await connectionFilter.getByRole('radio', { name: 'Offline', exact: true }).click();
      await fleet.getByText('No computers match these filters.').waitFor();
      await connectionFilter.getByRole('radio', { name: 'All', exact: true }).click();
      await platform.waitFor();
      await BrowserSignIn.capture(owner.page, 'cloud-fleet');
      await owner.page.setViewportSize({ width: 390, height: 844 });
      assert(await owner.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await BrowserSignIn.capture(owner.page, 'cloud-fleet-mobile');
      await owner.page.setViewportSize({ width: 1440, height: 810 });
      await fleet.getByRole('combobox', { name: 'Filter by team' }).selectOption(teamB.id);
      await fleet.getByRole('button', { name: /^Team workstation/ }).waitFor({ state: 'hidden' });
      await fleet.getByRole('searchbox', { name: 'Find a computer' }).fill('workstation');
      await platform.click();
      await owner.page.getByRole('button', { name: 'Platform fixture thread' }).click();
      assert.equal(await draft.inputValue(), '');
      await owner.page.getByRole('button', { name: 'Fleet', exact: true }).click();
      assert.equal(await fleet.getByRole('searchbox', { name: 'Find a computer' }).inputValue(), 'workstation');
      await fleet.getByRole('button', { name: 'Clear filters' }).click();
      await fleet.getByRole('button', { name: /^Team workstation/ }).click();
      await owner.page.getByRole('button', { name: 'Renamed from direct client' }).click();
      assert.equal(await draft.inputValue(), 'Draft stays on Engineering.');
      await draft.clear();

      assert.equal(
        (await command(owner.context, { type: 'prompt', operationId: randomUUID(), text: '/hitl-confirm' })).status,
        'accepted',
      );
      await owner.page.getByRole('button', { name: 'Fleet', exact: true }).click();
      const pending = owner.page.getByRole('region', { name: 'Needs review' }).getByRole('button', {
        name: /Renamed from direct client Engineering · Team workstation/,
      });
      await pending.waitFor();
      const waitingReport = await request(owner.context, reportPath(managed.id));
      assert.equal(waitingReport.sessions.find(({ id }) => id === threadId).activity, 'waiting');
      await BrowserSignIn.capture(owner.page, 'cloud-review');
      await BrowserSignIn.capture(owner.page, 'fleet-review', pending);
      await pending.click();
      const approve = owner.page.getByRole('button', { name: 'Approve', exact: true });
      await BrowserSignIn.capture(owner.page, '09-approval', approve);
      await approve.click();
      await Poll.until('the approval reaching the real extension', () => approvalLog().includes('"answer":true'));

      assert.equal(
        (await command(owner.context, { type: 'prompt', operationId: randomUUID(), text: 'Hold a cloud run' })).status,
        'accepted',
      );
      await Poll.until('a running host turn', () =>
        modelCalls.some(({ prompt }) => prompt.includes('Hold a cloud run')),
      );
      await sessionRow.locator('[data-testid="thread-state"][data-kind="running"]').waitFor();
      await owner.page.getByText('Publish the release?', { exact: true }).waitFor({ state: 'hidden' });
      const stop = owner.page.getByRole('button', { name: 'Stop run', exact: true });
      await BrowserSignIn.capture(owner.page, '10-stop', stop);
      await stop.click();
      await Poll.until(
        'the host stopping its run',
        async () => (await command(owner.context, { type: 'transcript' })).transcript?.running === false,
      );

      await request(owner.context, a + '/members', 'PUT', { subject: memberSubject, role: 'operator' }, 204);
      assert.equal(
        (
          await command(member.context, {
            type: 'prompt',
            operationId: randomUUID(),
            text: 'Work before the team move.',
          })
        ).status,
        'accepted',
      );
      await Poll.until('the member usage in the source team', async () => {
        const report = await usageReport(member.context, a, 'scope=mine');
        return report.totals.requests === 1;
      });

      const destinationKey = randomBytes(32).toString('base64url');
      await request(owner.context, b + '/keys/llama-swap', 'PUT', { value: destinationKey }, 204);
      await request(owner.context, b + '/skills', 'PATCH', { skills: ['platform-policy'] }, 204);
      await owner.page.getByRole('button', { name: 'Team settings', exact: true }).click();
      await owner.page.getByRole('tab', { name: 'Members', exact: true }).click();
      await owner.page.getByRole('button', { name: 'Move member', exact: true }).click();
      await owner.page.getByLabel('Destination team').selectOption(teamB.id);
      await owner.page.getByLabel('Role in destination').selectOption('operator');
      const move = owner.page
        .getByRole('dialog', { name: 'Move member to another team' })
        .getByRole('button', { name: 'Move member', exact: true });
      await BrowserSignIn.capture(owner.page, '11-move', move);
      await move.click();
      await Poll.until(
        'the member moved to the destination team',
        async () => !(await request(owner.context, a)).members.some(({ subject }) => subject === memberSubject),
      );
      await request(member.context, a, 'GET', undefined, 404);
      await command(member.context, { type: 'transcript' }, 404);
      await request(member.context, reportPath(managed.id), 'GET', undefined, 404);
      assert.equal((await request(member.context, reportPath(other.id))).status, 'ready');
      assert.equal((await request(member.context, b)).role, 'operator');
      await usageReport(member.context, a, 'scope=mine', 403);
      const previousUsage = await usageReport(owner.context, a, 'scope=team');
      assert.equal(previousUsage.byActor.find(({ actor }) => actor === memberSubject)?.requests, 1);
      assert.equal((await usageReport(member.context, b, 'scope=mine')).totals.requests, 0);
      const newFleet = await request(member.context, '/cloud');
      assert.deepEqual(
        newFleet.remotes.map(({ teamId }) => teamId),
        [teamB.id],
      );
      await member.page.getByRole('button', { name: 'Fleet', exact: true }).click();
      const destination = member.page.getByRole('region', { name: 'Team computers' }).getByRole('button', {
        name: /^Other workstation/,
      });
      await BrowserSignIn.capture(member.page, '12-switch', destination);
      await destination.click();
      await member.page.getByRole('button', { name: 'Platform fixture thread' }).click();
      await member.page.getByLabel('Message', { exact: true }).fill('Use the destination team policy.');
      const send = member.page.getByRole('button', { name: 'Send message' });
      await BrowserSignIn.capture(member.page, '13-compose', send);
      await send.click();
      const reply = member.page.getByText('Cloud model answered.', { exact: true });
      await reply.waitFor();
      await BrowserSignIn.capture(member.page, '14-replay', reply);
      const destinationCall = modelCalls.find((entry) => entry.prompt.includes('Use the destination team policy.'));
      assert.equal(destinationCall?.authorization, `Bearer ${destinationKey}`);
      assert.match(destinationCall.context, /PLATFORM_POLICY_FIXTURE/);
      const operatorUsage = await Poll.until('usage attributed to the acting operator', async () => {
        const report = await usageReport(member.context, b, 'scope=mine');
        return report.coverage.measured === 1 && report;
      });
      assert.equal(operatorUsage.byActor[0].actor, memberSubject);
      assert.equal(operatorUsage.totals.requests, 1);
      await usageReport(member.context, b, 'scope=team', 403);

      const transcript = await request(member.context, '/hosts/' + other.id + '/command', 'POST', {
        type: 'transcript',
        threadId: destinationThread,
      });
      assert(transcript.transcript.messages.some(({ text }) => text === 'Cloud model answered.'));

      await member.page.setViewportSize({ width: 390, height: 844 });
      assert(await member.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await reply.waitFor();
      await BrowserSignIn.capture(member.page, 'cloud-mobile');
      await member.page.getByRole('button', { name: 'All sessions', exact: true }).click();
      await member.page.getByRole('searchbox', { name: 'Find a session' }).waitFor();
      await member.page.getByRole('button', { name: 'Platform fixture thread' }).click();
      await reply.waitFor();

      await owner.page.reload();
      await owner.page.getByLabel('Workspace team', { exact: true }).selectOption(teamB.id);
      await owner.page.getByRole('heading', { name: 'Other workstation', exact: true, level: 1 }).waitFor();
      await owner.page.getByLabel('Workspace team', { exact: true }).selectOption(teamA.id);
      await owner.page.getByRole('button', { name: 'Renamed from direct client' }).click();
      await owner.page.getByText('Cloud model answered.', { exact: true }).waitFor();
      await owner.page.waitForURL(/\/sessions\/[^/]+$/);
      const openSession = owner.page.url();
      await owner.page.reload();
      await owner.page.getByText('Cloud model answered.', { exact: true }).waitFor();
      assert.equal(owner.page.url(), openSession);

      const transferTarget = await request(owner.context, a + '/remotes', 'POST', { name: 'Engineering laptop' }, 201);
      const commit = await startTransferTarget(transferTarget);
      await Poll.until('the copy destination in Fleet', async () =>
        (await request(owner.context, a)).remotes.some((remote) => remote.id === transferTarget.id && remote.connected),
      );
      const copyPath = '/cloud/session-transfers';
      const address = { source: managed.id, thread: threadId, destination: transferTarget.id };
      await request(member.context, copyPath + '/preview', 'POST', address, 404);
      await request(owner.context, copyPath + '/preview', 'POST', { ...address, destination: other.id }, 404);

      setSourceDirty(true);
      try {
        const dirty = await request(owner.context, copyPath + '/preview', 'POST', address, 409);
        assert.match(dirty.message, /uncommitted changes/);
      } finally {
        setSourceDirty(false);
      }
      assert.equal(
        (await command(owner.context, { type: 'prompt', operationId: randomUUID(), text: '/hitl-confirm' })).status,
        'accepted',
      );
      await Poll.until(
        'a pending source approval',
        async () => !!(await command(owner.context, { type: 'transcript' })).transcript.interrupt,
      );
      const waiting = await request(owner.context, copyPath + '/preview', 'POST', address, 409);
      assert.match(waiting.message, /pending approvals/);
      await command(owner.context, { type: 'stop' });
      await Poll.until('the source is ready to copy', async () => {
        const transcript = (await command(owner.context, { type: 'transcript' })).transcript;
        return !transcript.running && !transcript.interrupt;
      });

      const preview = await request(owner.context, copyPath + '/preview', 'POST', address);
      assert.equal(preview.source.commit, commit);
      assert(preview.source.messages > 0);
      assert(!Object.hasOwn(preview.source, 'cwd'));
      await owner.page.getByRole('button', { name: 'Sessions', exact: true }).click();
      await owner.page
        .getByRole('button', { name: 'Continue Renamed from direct client on another computer', exact: true })
        .click();
      const transfer = owner.page.getByRole('dialog', { name: 'Continue on another computer' });
      await transfer.getByLabel('Destination computer').selectOption(transferTarget.id);
      await transfer.getByRole('button', { name: 'Check transfer', exact: true }).click();
      await transfer.getByText(commit.slice(0, 12), { exact: true }).waitFor();
      await transfer.getByRole('button', { name: 'Copy session', exact: true }).click();
      await transfer.getByRole('status').filter({ hasText: 'Session copied.' }).waitFor();
      const receipt = await request(owner.context, copyPath, 'POST', {
        ...address,
        checkpoint: preview.source.checkpoint,
        checkout: preview.checkout.key,
      });
      const copied = await request(owner.context, reportPath(transferTarget.id));
      assert.deepEqual(
        copied.sessions.filter(({ title }) => title === receipt.title).map(({ id }) => id),
        [receipt.thread],
      );
      assert.notEqual(receipt.thread, threadId);
      await transfer.getByRole('button', { name: 'Open destination', exact: true }).click();
      await owner.page.getByText('Cloud model answered.', { exact: true }).waitFor();
      await owner.page
        .getByText(new RegExp('Handoff from another pi-kit remote at commit ' + commit.slice(0, 12)))
        .waitFor();
      const continuation = await request(owner.context, '/hosts/' + transferTarget.id + '/command', 'POST', {
        type: 'prompt',
        operationId: randomUUID(),
        threadId: receipt.thread,
        text: 'Continue the copied work.',
      });
      assert.equal(continuation.status, 'accepted');
      const continued = await Poll.until('the destination handling a new run', () =>
        modelCalls.find((entry) => entry.prompt.includes('Continue the copied work.')),
      );
      assert.equal(continued.authorization, `Bearer ${teamKey}`);
      assert.match(continued.context, /Handoff from another pi-kit remote/);
      assert.match(continued.context, /CLOUD_POLICY_FIXTURE/);
      const originalLink = owner.page.getByRole('button', { name: 'Open original session', exact: true });
      await originalLink.waitFor();
      await originalLink.click();
      await owner.page.getByRole('heading', { name: 'Team workstation', exact: true, level: 1 }).waitFor();
      const original = await command(owner.context, { type: 'transcript' });
      assert(original.transcript.messages.some(({ text }) => text === 'Cloud model answered.'));
      assert(!original.transcript.messages.some(({ text }) => text.startsWith('Handoff from another pi-kit remote')));
      assert(!original.transcript.messages.some(({ text }) => text.includes('Continue the copied work.')));

      const commandUrl = new URL('/api/remote' + host, relay).href;
      const retryPrompt = 'Retry after unconfirmed delivery.';
      const deliveryWarning = 'The host did not confirm delivery.';
      let firstOperation;
      const missConfirmation = (route) => {
        const { type, text, operationId } = route.request().postDataJSON();
        if (firstOperation || type !== 'prompt' || text !== retryPrompt) return route.continue();
        firstOperation = operationId;
        return route.fulfill({ json: { status: 'rejected', delivery: 'unknown', message: deliveryWarning } });
      };
      const sendRetry = owner.page.getByRole('button', { name: 'Send message', exact: true });
      await owner.page.route(commandUrl, missConfirmation);
      try {
        await owner.page.getByLabel('Message', { exact: true }).fill(retryPrompt);
        await sendRetry.click();
        await owner.page.getByText(deliveryWarning, { exact: true }).waitFor();
        assert(firstOperation);
        const [retry] = await Promise.all([
          owner.page.waitForRequest(
            (request) => request.url() === commandUrl && request.postDataJSON()?.text === retryPrompt,
          ),
          sendRetry.click(),
        ]);
        assert.equal(retry.postDataJSON().operationId, firstOperation);
        await Poll.until('the unchanged retry reaching the host', () =>
          modelCalls.some(({ prompt }) => prompt === retryPrompt),
        );
      } finally {
        await owner.page.unroute(commandUrl, missConfirmation);
      }

      await request(member.context, a + '/audit', 'GET', undefined, 404);
      await request(owner.context, a + '/audit?before=invalid', 'GET', undefined, 400);
      const audit = await request(owner.context, a + '/audit');
      const requested = audit.entries.find(({ action }) => action === 'thread.prompt.requested');
      assert(requested);
      assert(
        audit.entries.some(({ action, target }) => action === 'thread.prompt.accepted' && target === requested.target),
      );

      const createTeamUrl = new URL('/api/remote/cloud/teams', relay).href;
      const finishCreation = Promise.withResolvers();
      await owner.page.route(
        createTeamUrl,
        async (route) => {
          await finishCreation.promise;
          await route.continue();
        },
        { times: 1 },
      );
      const activityIcon = owner.page.getByRole('button', { name: 'Sessions', exact: true }).locator('pk-icon');
      assert(await activityIcon.evaluate((icon) => getComputedStyle(icon).maskImage.startsWith('url(')));
      try {
        await owner.page.getByRole('button', { name: 'Create team', exact: true }).click();
        await owner.page.getByLabel('Team name', { exact: true }).fill('Background setup');
        await Promise.all([
          owner.page.waitForRequest((request) => request.url() === createTeamUrl && request.method() === 'POST'),
          teamDialog.getByRole('button', { name: 'Create team', exact: true }).click(),
        ]);
        await teamDialog.and(owner.page.locator('dialog[aria-busy="true"]')).waitFor();
        await owner.page.keyboard.press('Escape');
        assert(await teamDialog.isVisible());
        assert.equal(await teamDialog.getByRole('button', { name: 'Close', exact: true }).isEnabled(), false);
      } finally {
        finishCreation.resolve();
      }
      await owner.page
        .getByLabel('Workspace team', { exact: true })
        .getByRole('option', { name: 'Background setup', exact: true })
        .waitFor({ state: 'attached' });
      await teamDialog.waitFor({ state: 'hidden' });

      await owner.page.getByLabel('Workspace team', { exact: true }).selectOption(teamA.id);
      await owner.page.getByRole('button', { name: 'Team settings', exact: true }).click();
      await owner.page.getByRole('tab', { name: 'Usage', exact: true }).click();
      await owner.page.getByRole('region', { name: 'Usage totals', exact: true }).waitFor();
      await owner.page.getByRole('link', { name: 'Export team CSV' }).waitFor();
      await owner.page.getByRole('radio', { name: 'Last 7 days', exact: true }).click();
      const weekStart = new Date(Date.parse(today) - 6 * 86_400_000).toISOString().slice(0, 10);
      const usageDay = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
      await owner.page
        .getByRole('status')
        .filter({ hasText: `${usageDay.format(Date.parse(weekStart))} to ${usageDay.format(Date.parse(today))} (UTC)` })
        .waitFor();
      await owner.page.getByRole('heading', { name: 'Daily usage (UTC)', exact: true }).waitFor();
      await owner.page.getByText('Daily values', { exact: true }).click();
      const dailyTable = owner.page.getByRole('table').filter({ hasText: 'Daily usage, UTC days.' });
      assert.equal(await dailyTable.getByRole('row').count(), 8);
      await owner.page.getByRole('tab', { name: 'Overview', exact: true }).press('ArrowRight');
      await owner.page.getByRole('tab', { name: 'Breakdown', exact: true, selected: true }).waitFor();
      await owner.page.getByRole('tab', { name: 'Usage', exact: true, selected: true }).waitFor();
      await owner.page.getByLabel('Group by').selectOption('projects');
      const project = shared.byProject[0].project;
      await owner.page.getByRole('button', { name: `Filter to ${project}`, exact: true }).click();
      await owner.page.getByRole('tab', { name: 'Overview', exact: true, selected: true }).waitFor();
      await owner.page.getByRole('button', { name: 'Filters', exact: true }).click();
      await owner.page.getByLabel('From', { exact: true }).fill('2000-01-01');
      await owner.page.getByLabel('To', { exact: true }).fill('2000-01-01');
      await owner.page.getByRole('button', { name: 'Apply filters' }).click();
      await owner.page.getByRole('heading', { name: 'No usage in this range' }).waitFor();
      await owner.page.getByRole('button', { name: 'Filters', exact: true }).click();
      const filterDialog = owner.page.getByRole('dialog', { name: 'Usage filters' });
      assert.equal(await filterDialog.getByLabel('Project', { exact: true }).inputValue(), project);
      await filterDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await owner.page.getByRole('radio', { name: 'Last 7 days', exact: true }).click();
      await owner.page.getByRole('heading', { name: 'Daily usage (UTC)', exact: true }).waitFor();
      await BrowserSignIn.capture(owner.page, 'team-usage-overview');
      const chart = owner.page.getByRole('region', { name: 'Daily usage (UTC)', exact: true });
      assert(
        await chart.evaluate((card) => {
          const header = card.querySelector('.usage-card-head')?.getBoundingClientRect();
          const bars = card.querySelector('.usage-bars')?.getBoundingClientRect();
          return !!header && !!bars && bars.top > header.bottom && bars.width > header.width * 0.9;
        }),
      );
      await BrowserSignIn.capture(owner.page, 'team-usage-chart', chart);
      const legend = chart.getByRole('list', { name: 'Chart legend' });
      const lowerBound = legend.getByText('Lower bound (unmeasured work)', { exact: true });
      await lowerBound.waitFor();
      await chart.getByRole('radio', { name: 'Operations', exact: true }).click();
      await legend.getByText('Operations recorded', { exact: true }).waitFor();
      assert.doesNotMatch(await legend.innerText(), /Lower bound/);
      await chart.getByRole('radio', { name: 'Tokens', exact: true }).click();
      await lowerBound.waitFor();
      assert.doesNotMatch(await legend.innerText(), /Measured|Operations recorded/);

      if (mailboxUrl) {
        const endpoint = a + '/usage/email';
        const filters = { scope: 'team', from: today, to: today };
        assert.deepEqual(await request(owner.context, endpoint), { available: true });
        await request(member.context, endpoint, 'POST', filters, 403);
        await request(owner.context, endpoint, 'POST', { ...filters, toAddress: 'other@example.invalid' }, 400);
        const forged = await owner.context.request.post(new URL('/api/remote' + endpoint, relay).href, {
          headers: { Origin: 'https://other.invalid' },
          data: filters,
        });
        assert.equal(forged.status(), 403);
        const responsePromise = owner.page.waitForResponse(
          (response) => response.url().endsWith(endpoint) && response.request().method() === 'POST',
        );
        await owner.page.getByRole('button', { name: 'Email this report' }).click();
        const emailResponse = await responsePromise;
        if (emailResponse.status() !== 204) assert.fail(await emailResponse.text());
        await owner.page.getByText('Usage report sent to your verified email address.', { exact: true }).waitFor();
        const email = await Poll.until('the captured usage summary email', async () => {
          const response = await fetch(mailboxUrl + '/api/v1/messages');
          const inbox = await response.json();
          return inbox.messages.find((message) => message.Subject === 'Your pi-kit Cloud team usage summary');
        });
        assert.deepEqual(
          email.To.map(({ Address }) => Address),
          ['viewer@example.invalid'],
        );
        const detail = await (await fetch(mailboxUrl + '/api/v1/message/' + email.ID)).json();
        const sentFilters = emailResponse.request().postDataJSON();
        const emailReport = await request(
          owner.context,
          a + '/usage?' + new URLSearchParams(Object.entries(sentFilters).filter(([, value]) => value)),
        );
        const count = new Intl.NumberFormat('en-US');
        assert(detail.Text.split(/\r?\n/).includes(`Model requests: ${count.format(emailReport.totals.requests)}`));
        assert(
          detail.Text.includes(
            `Measured operations: ${count.format(emailReport.coverage.measured)} of ${count.format(emailReport.coverage.operations)}`,
          ),
        );
        assert.match(detail.HTML, /Engineering/);
        assert(detail.Text.includes(project));
        assert.doesNotMatch(detail.Text, /Use the team policy|Work before the team move|Cloud model answered/);
        await request(owner.context, endpoint, 'POST', filters, 429);
        console.info('Verified Keycloak identity, owner scope, cooldown and TLS email delivery to the local mailbox.');
      }

      const scope = owner.page.getByRole('radio', { name: 'My usage', exact: true });
      await scope.click();
      await owner.page.getByRole('status').filter({ hasText: 'Your usage ·' }).waitFor();
      await member.page.getByRole('button', { name: 'Account and workspace', exact: true }).click();
      await member.page.getByRole('button', { name: 'Team settings', exact: true }).click();
      await member.page.getByRole('tab', { name: 'Usage', exact: true }).click();
      await member.page.getByRole('region', { name: 'Usage totals', exact: true }).waitFor();
      assert.equal(await member.page.getByRole('link', { name: 'Export team CSV' }).count(), 0);
      assert(await member.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await member.page.getByRole('button', { name: 'Filters', exact: true }).click();
      const mobileFilter = member.page.getByRole('dialog', { name: 'Usage filters', exact: true });
      await mobileFilter.waitFor();
      assert(
        await mobileFilter.evaluate((dialog) => {
          const bounds = dialog.getBoundingClientRect();
          return bounds.left >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight;
        }),
      );
      await BrowserSignIn.capture(member.page, 'usage-filters-dialog-mobile', mobileFilter);
      await mobileFilter.getByRole('button', { name: 'Cancel', exact: true }).click();
      await BrowserSignIn.capture(member.page, 'team-usage-mobile');
      console.info(
        'Verified Cloud usage attribution, owner and personal access, tenant boundaries, CSV and browser views.',
      );

      const ownerSubject = (await request(owner.context, '/cloud')).subject;
      await request(owner.context, b + '/members', 'PUT', { subject: memberSubject, role: 'owner' }, 400);
      await request(owner.context, b + '/owner', 'POST', { subject: memberSubject, role: 'operator' }, 400);
      await request(owner.context, b + '/owner', 'POST', { subject: ownerSubject }, 400);
      await request(owner.context, b + '/owner', 'POST', { subject: randomUUID() }, 409);
      await request(member.context, b + '/owner', 'POST', { subject: ownerSubject }, 403);
      await request(member.context, a + '/owner', 'POST', { subject: ownerSubject }, 404);
      const forgedHandover = await owner.context.request.post(new URL('/api/remote' + b + '/owner', relay).href, {
        headers: { Origin: 'https://other.invalid' },
        data: { subject: memberSubject },
      });
      assert.equal(forgedHandover.status(), 403);
      await owner.page.getByLabel('Workspace team', { exact: true }).selectOption(teamB.id);
      await owner.page.getByRole('button', { name: 'Team settings', exact: true }).click();
      await owner.page.getByRole('tab', { name: 'Members', exact: true }).click();
      await owner.page.getByRole('button', { name: 'Transfer ownership', exact: true }).click();
      const ownerDialog = owner.page.getByRole('dialog', { name: 'Transfer team ownership', exact: true });
      await ownerDialog.getByLabel('New owner', { exact: true }).selectOption(memberSubject);
      const handover = ownerDialog.getByRole('button', { name: 'Transfer ownership', exact: true });
      await handover.click();
      assert(await ownerDialog.isVisible(), 'The handover requires an explicit confirmation.');
      assert.equal((await request(owner.context, b)).role, 'owner');
      await ownerDialog.getByLabel('I will no longer own Platform', { exact: true }).check();
      await handover.click();
      await ownerDialog.waitFor({ state: 'hidden' });
      await Poll.until(
        'the member owning the destination team',
        async () => (await request(member.context, b)).role === 'owner',
      );
      const formerOwner = await request(owner.context, b);
      assert.equal(formerOwner.role, 'operator');
      assert.deepEqual(formerOwner.members, []);
      await request(owner.context, b + '/owner', 'POST', { subject: memberSubject }, 204);
      await request(owner.context, b + '/members', 'PUT', { subject: memberSubject, role: 'viewer' }, 403);
      await request(owner.context, b + '/skills', 'PATCH', { skills: [] }, 403);
      const handovers = (await request(member.context, b + '/audit')).entries.filter(
        ({ action }) => action === 'owner.transferred',
      );
      assert.deepEqual(
        handovers.map(({ actor, target }) => [actor, target]),
        [[ownerSubject, memberSubject]],
      );
      await request(member.context, b + '/owner', 'POST', { subject: ownerSubject }, 204);
      assert.equal((await request(owner.context, b)).role, 'owner');
      assert.equal((await request(member.context, b)).role, 'operator');
      await owner.page.getByLabel('Workspace team', { exact: true }).selectOption({ label: 'Background setup' });
      await owner.page.getByRole('button', { name: 'Team settings', exact: true }).click();
      await owner.page.getByRole('tab', { name: 'Members', exact: true }).click();
      await owner.page.getByRole('button', { name: 'Transfer ownership', exact: true }).click();
      await ownerDialog.getByText('Add the person to this team first. You can then make them its owner.').waitFor();
      await ownerDialog.getByRole('button', { name: 'Close', exact: true }).last().click();
      await ownerDialog.waitFor({ state: 'hidden' });
      console.info('Verified owner succession, its confirmation, retry, audit and refusal of other routes.');

      const disposable = await request(owner.context, '/cloud/teams', 'POST', { name: 'Disposable team' }, 201);
      const disposablePath = '/cloud/teams/' + disposable.id;
      await request(member.context, disposablePath, 'DELETE', { name: disposable.name }, 404);
      await request(owner.context, disposablePath, 'DELETE', { name: 'Wrong name' }, 409);
      const disposableRemote = await request(
        owner.context,
        disposablePath + '/remotes',
        'POST',
        { name: 'Disposable remote' },
        201,
      );
      const removal = disposablePath + '/remotes/' + disposableRemote.id;
      await request(member.context, removal, 'DELETE', undefined, 404);
      await request(owner.context, b + '/remotes/' + disposableRemote.id, 'DELETE', undefined, 204);
      assert((await request(owner.context, disposablePath)).remotes.some(({ id }) => id === disposableRemote.id));
      await owner.page.getByRole('button', { name: 'Fleet', exact: true }).click();
      const removeRemote = owner.page.getByRole('button', { name: 'Remove Disposable remote from Cloud', exact: true });
      await removeRemote.click();
      const removeRemoteDialog = owner.page.getByRole('dialog', { name: 'Remove computer', exact: true });
      const heading = removeRemoteDialog.getByRole('heading', { name: 'Remove computer', exact: true });
      assert.equal(await heading.evaluate((element) => getComputedStyle(element).outlineStyle), 'none');
      assert.equal(
        await removeRemoteDialog
          .locator('.dialog-actions')
          .evaluate((element) => getComputedStyle(element).borderTopWidth),
        '0px',
      );
      await removeRemoteDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await removeRemote.waitFor();
      await removeRemote.click();
      await removeRemoteDialog.getByRole('button', { name: 'Remove computer', exact: true }).click();
      await removeRemote.waitFor({ state: 'hidden' });
      await request(owner.context, removal, 'DELETE', undefined, 204);
      assert(!(await request(owner.context, disposablePath)).remotes.some(({ id }) => id === disposableRemote.id));
      console.info('Verified remote removal from Fleet, cancellation, retry, and team boundaries.');
      await owner.page.getByLabel('Workspace team', { exact: true }).selectOption(disposable.id);
      await owner.page.getByRole('button', { name: 'Team settings', exact: true }).click();
      await owner.page.getByRole('tab', { name: 'Manage team', exact: true }).click();
      await owner.page.getByRole('button', { name: 'Delete team', exact: true }).click();
      const deleteDialog = owner.page.getByRole('dialog', { name: 'Delete team' });
      await deleteDialog.getByLabel('Type Disposable team to confirm').fill(disposable.name);
      await deleteDialog.getByRole('button', { name: 'Delete team', exact: true }).click();
      await deleteDialog.waitFor({ state: 'hidden' });
      await request(owner.context, disposablePath, 'GET', undefined, 404);
      assert(!(await request(owner.context, '/cloud')).remotes.some(({ teamId }) => teamId === disposable.id));
      console.info('Verified team deletion confirmation, tenant isolation, and remote removal.');

      await verifyWorkspaces?.({ owner, member, request, readQr: BrowserSignIn.readQr });

      if (verifyRunners) {
        const recording = await RunnerCapture.start(browser);
        try {
          await verifyRunners({
            owner: recording ? await signIn('viewer', recording) : owner,
            member,
            request,
            relay,
            recording,
          });
        } finally {
          await recording?.finish();
        }
      }
      if (verifyWorkspaces || verifyRunners) {
        await owner.page.setViewportSize({ width: 1440, height: 810 });
        await owner.page.reload();
      }

      await owner.page.getByLabel('Workspace team', { exact: true }).selectOption(teamA.id);
      await owner.page.getByRole('button', { name: 'Workspace', exact: true }).click();
      if (!(await owner.page.getByRole('heading', { name: 'Team workstation', exact: true }).isVisible())) {
        await owner.page.getByRole('button', { name: 'Fleet', exact: true }).click();
        await owner.page.getByRole('button', { name: /^Team workstation.*Engineering/ }).click();
      }
      await owner.page.getByRole('button', { name: 'Renamed from direct client' }).click();
      const modelButton = owner.page.getByRole('button', { name: 'Choose a model', exact: true });
      await modelButton.click();
      await owner.page.getByRole('option', { name: /llama3\.2/ }).click();
      await modelButton.getByText('llama3.2', { exact: true }).waitFor();
      const image = await readFile(new URL('../../apps/renderer/public/icons/icon-512.png', import.meta.url));
      assert(image.byteLength > 64 * 1024);
      await owner.page.locator('pk-workspace-composer input[type=file]').setInputFiles({
        name: 'cloud-chat.png',
        mimeType: 'image/png',
        buffer: image,
      });
      await owner.page.getByRole('img', { name: 'cloud-chat.png' }).waitFor();
      const editor = owner.page.getByLabel('Message', { exact: true });
      await editor.fill('Workspace branch original.');
      await owner.page.getByRole('button', { name: 'Send message', exact: true }).click();
      await conversation.getByText('Original branch answered.', { exact: true }).waitFor();
      const modelRequest = modelCalls.find((entry) => entry.prompt.includes('Workspace branch original.'));
      assert.equal(modelRequest?.model, 'llama3.2');
      assert.match(modelRequest.context, /data:image\/png;base64,/);
      assert.equal(modelRequest.authorization, `Bearer ${teamKey}`);
      const originalTurn = conversation.getByRole('article').filter({ hasText: 'Workspace branch original.' });
      await originalTurn.getByRole('img', { name: 'Attached image' }).waitFor();
      await originalTurn.getByRole('button', { name: 'Edit and branch' }).click();
      await owner.page.getByText('Branching from turn', { exact: false }).waitFor();
      assert.equal(await editor.inputValue(), 'Workspace branch original.');
      await editor.fill('Workspace branch alternative.');
      await owner.page.getByRole('button', { name: 'Send message', exact: true }).click();
      await conversation.getByText('Alternative branch answered.', { exact: true }).waitFor();
      const alternative = conversation.getByRole('article').filter({ hasText: 'Workspace branch alternative.' });
      await alternative.getByRole('button', { name: 'Previous branch' }).click();
      await originalTurn.getByText('Workspace branch original.', { exact: true }).waitFor();
      await conversation.getByText('Original branch answered.', { exact: true }).waitFor();
      assert.equal(await conversation.getByText('Alternative branch answered.', { exact: true }).count(), 0);
      console.info(
        'Verified the CopilotKit composer, image delivery and replay, team-scoped model selection, and switching between conversation branches.',
      );

      const survivor = await signIn('unassigned');
      const liveCookie = (await survivor.context.cookies(relay)).find(({ name }) => name === COOKIE)?.value;
      assert(liveCookie);

      const logoutUrl = new URL('/api/remote/auth/logout', relay).href;
      const forgedLogout = await owner.context.request.post(logoutUrl, {
        headers: { Origin: 'https://other.invalid' },
      });
      assert.equal(forgedLogout.status(), 403);
      await owner.page.getByTestId('cloud-profile').click();
      await owner.page.getByRole('button', { name: 'Sign out' }).click();
      await owner.page.getByRole('link', { name: 'Sign in with your work account' }).waitFor();
      const stale = await owner.context.request.get(new URL('/api/remote/auth/session', relay).href, {
        headers: { Cookie: `${COOKIE}=${cookie.value}` },
      });
      assert.equal((await stale.json()).expiresAt, null);
      console.info(
        'Verified the fleet, session activity, session transfer, cross-remote drafts, the review queue, isolated access, team policy, transcript, prompt, approval, stop and member move.',
      );
      return { liveCookie, signedOutCookie: cookie.value, recoveryTeam: teamB.id };
    } finally {
      await browser.close();
    }
  }
}
