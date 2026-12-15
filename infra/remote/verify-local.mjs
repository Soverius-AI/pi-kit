import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createWorld, root } from '../../e2e/support/env.mjs';
import { startFakeModel, userTextOf } from '../../e2e/support/fake-model.mjs';
import { BrowserSignIn } from './browser-sign-in.mjs';
import { AcpInbox } from './acp-inbox.mjs';
import { RunnerFixture } from '../runner/verify-runners.mjs';
import { Workspaces } from '../workspace/verify-local.mjs';
import { workspaceGitOrigin } from '../workspace/git-fixture.mjs';
import {
  BackendFixture,
  Certificates,
  CloudImage,
  ComposeStack,
  Git,
  PinnedImages,
  Poll,
  Ports,
  Processes,
  SecureRequest,
  TeamDatabase,
} from '../support/index.mjs';

const tls = mkdtempSync(join(tmpdir(), 'pi-kit-relay-tls-'));
const project = `pi-kit-relay-${process.pid}`;
const connectorKey = randomBytes(32).toString('base64url');
const world = createWorld({ offline: true });
const verifyCheckout = process.argv.includes('--workspaces');
const verifyPolicyOutage = process.argv.includes('--policy-outage');
const verifyPhoneWeb = process.argv.includes('--phone-web');
const verifyAcpInbox = process.argv.includes('--acp-inbox');
const verifyDesktop = process.argv.includes('--desktop');
const verifyWorkbench = verifyDesktop || verifyPhoneWeb || verifyAcpInbox || process.argv.includes('--workbench');
const verifyRunners = process.argv.includes('--runners');
const backendToken = randomBytes(32).toString('base64url');
const image = new CloudImage(root, project);
const env = {
  ...process.env,
  ...PinnedImages.environment(),
  PI_KIT_CLOUD_IMAGE: image.tag,
  PI_KIT_REMOTE_CONNECTOR_KEY: connectorKey,
  PI_KIT_REMOTE_TLS_DIR: tls,
  PI_KIT_REMOTE_TEST_WORKBENCH_DIR: verifyWorkbench ? '/app/workbench' : '/app/workbench-disabled',
  PI_KIT_REMOTE_TEST_IDENTITY_DB_PASSWORD: randomBytes(32).toString('hex'),
  ...(verifyCheckout ? { PI_KIT_REMOTE_WORKSPACE_GITHUB_ORIGIN: workspaceGitOrigin } : {}),
};
const stack = new ComposeStack({
  root,
  project,
  env,
  files: [
    'infra/remote/compose.yaml',
    'infra/remote/compose.sso.yaml',
    ...(verifyRunners ? ['infra/runner/compose.test.yaml'] : []),
    'infra/remote/compose.mail-test.yaml',
  ],
});
const database = new TeamDatabase(stack);
const cert = join(tls, 'cert.pem');
let backend;
const managedConnectors = [];
let destinationBackend;
let destinationWorld;
let transferWorld;
let transferBackend;
let model;
let connector;
let composeStarted = false;
let runnerFixture;

try {
  Certificates.selfSigned({
    key: join(tls, 'key.pem'),
    cert,
    commonName: '127.0.0.1',
    altNames: [
      'IP:127.0.0.1',
      'DNS:localhost',
      'DNS:host.docker.internal',
      'DNS:remote-api',
      'DNS:workspace-git',
      'DNS:github.com',
      `DNS:runner-cloud.${project}.svc.cluster.local`,
    ],
  });
  Certificates.selfSigned({
    key: join(tls, 'team-db.key'),
    cert: join(tls, 'team-db.pem'),
    commonName: 'team-postgres',
    altNames: ['DNS:team-postgres'],
  });
  Certificates.selfSigned({
    key: join(tls, 'mailpit-key.pem'),
    cert: join(tls, 'mailpit.pem'),
    commonName: 'mailpit',
    altNames: ['DNS:mailpit'],
  });
  chmodSync(join(tls, 'mailpit-key.pem'), 0o644);
  const ca = readFileSync(cert);
  chmodSync(join(tls, 'key.pem'), 0o644);
  chmodSync(tls, 0o711);
  const backendPort = await Ports.free();
  const relayPort = await Ports.free();
  const idpPort = await Ports.free();
  if (verifyRunners) Object.assign(env, RunnerFixture.settings(await Ports.free()));
  const relay = `https://127.0.0.1:${relayPort}`;
  const identity = `https://localhost:${idpPort}`;
  const issuer = `${identity}/realms/pi-kit-remote`;
  const password = randomBytes(24).toString('base64url');
  const secret = randomBytes(32).toString('base64url');
  const subject = randomUUID();
  const memberSubject = randomUUID();
  const personalSubject = randomUUID();
  const teamKey = randomBytes(32).toString('base64url');
  Object.assign(env, {
    PI_KIT_REMOTE_TEST_RELAY_PORT: String(relayPort),
    PI_KIT_REMOTE_TEST_IDP_PORT: String(idpPort),
    PI_KIT_REMOTE_TEST_PUBLIC_URL: relay,
    PI_KIT_REMOTE_TEST_IDP_ORIGIN: identity,
    PI_KIT_REMOTE_TEST_ISSUER: issuer,
    PI_KIT_REMOTE_TEST_ADMIN_URL: `${identity}/admin/realms/pi-kit-remote`,
    PI_KIT_REMOTE_TEST_CLIENT_SECRET: secret,
    PI_KIT_REMOTE_TEST_VIEWER_SUBJECT: `${subject},${personalSubject}`,
    PI_KIT_REMOTE_TEST_TEAM_DB_PASSWORD: randomBytes(32).toString('hex'),
    PI_KIT_REMOTE_TEST_TEAM_ADMIN_PASSWORD: randomBytes(32).toString('hex'),
    PI_KIT_REMOTE_TEST_TEAM_MIGRATOR_PASSWORD: randomBytes(32).toString('hex'),
    PI_KIT_REMOTE_TEST_KEYRING: JSON.stringify({
      active: 'fixture-current',
      keys: { 'fixture-current': randomBytes(32).toString('base64url') },
    }),
    PI_KIT_REMOTE_TEST_VAULT_KEY: randomBytes(32).toString('base64url'),
  });
  const themes = join(tls, 'themes');
  mkdirSync(themes);
  if (verifyDesktop) {
    await import('./build-keycloak-theme.mjs');
    cpSync(join(root, 'dist/apps/remote-identity/themes/pi-kit-cloud'), join(themes, 'pi-kit-cloud'), {
      recursive: true,
    });
  }
  const user = (username, id, groups) => ({
    id,
    username,
    enabled: true,
    emailVerified: true,
    groups,
    firstName: 'Remote',
    lastName: username,
    email: `${username}@example.invalid`,
    credentials: [{ type: 'password', value: password, temporary: false }],
  });
  writeFileSync(
    join(tls, 'realm.json'),
    JSON.stringify({
      realm: 'pi-kit-remote',
      ...(verifyDesktop
        ? {
            displayName: 'pi-kit Cloud',
            loginTheme: 'pi-kit-cloud',
            accountTheme: 'pi-kit-cloud',
            // Exercise Keycloak's real broker UI. The test stops at the outgoing redirect.
            identityProviders: [
              {
                alias: 'google',
                providerId: 'google',
                enabled: true,
                trustEmail: false,
                config: { clientId: 'desktop-fixture', clientSecret: randomBytes(32).toString('hex') },
              },
            ],
          }
        : {}),
      duplicateEmailsAllowed: false,
      enabled: true,
      registrationAllowed: true,
      registrationEmailAsUsername: true,
      verifyEmail: true,
      webAuthnPolicyPasswordlessRpEntityName: 'pi-kit Cloud',
      webAuthnPolicyPasswordlessRpId: 'localhost',
      webAuthnPolicyPasswordlessPasskeysEnabled: true,
      defaultGroups: ['/Cloud members', '/Cloud team creators'],
      smtpServer: { host: 'mailpit', port: '1025', from: 'identity@example.invalid', starttls: 'true', auth: 'false' },
      clients: [
        {
          clientId: 'pi-kit-remote-browser',
          enabled: true,
          publicClient: false,
          secret,
          standardFlowEnabled: true,
          directAccessGrantsEnabled: false,
          serviceAccountsEnabled: true,
          redirectUris: [`${relay}/api/remote/auth/callback`],
          attributes: { 'pkce.code.challenge.method': 'S256' },
          protocolMappers: [
            {
              name: 'Cloud groups',
              protocol: 'openid-connect',
              protocolMapper: 'oidc-group-membership-mapper',
              config: { 'full.path': 'true', 'id.token.claim': 'true', 'claim.name': 'groups' },
            },
          ],
        },
      ],
      groups: [{ name: 'Cloud members' }, { name: 'Cloud team creators' }],
      users: [
        user('viewer', subject, ['/Cloud members', '/Cloud team creators']),
        user('unassigned', memberSubject, ['/Cloud members']),
        user('outside', randomUUID(), []),
        user('personal-only', personalSubject, []),
        { ...user('unverified', randomUUID(), ['/Cloud members']), emailVerified: false },
        user('duplicate', randomUUID(), ['/Cloud members']),
        {
          username: 'service-account-pi-kit-remote-browser',
          enabled: true,
          serviceAccountClientId: 'pi-kit-remote-browser',
          clientRoles: { 'realm-management': ['manage-users'] },
        },
      ],
    }),
    { mode: 0o644 },
  );
  const modelCalls = [];
  model = await startFakeModel({
    answer: (body, headers) => {
      const prompt = userTextOf(body);
      modelCalls.push({
        prompt,
        model: body.model,
        context: JSON.stringify(body),
        authorization: headers.authorization,
      });
      if (prompt.includes('Hold a cloud run'))
        return { text: 'Stopping fixture', reasoning: 'waiting', reasoningMs: 8000 };
      if (prompt.includes('Workspace branch original.')) return 'Original branch answered.';
      if (prompt.includes('Workspace branch alternative.')) return 'Alternative branch answered.';
      if (prompt.includes('Work before the team move.')) return 'Source team work recorded.';
      if (prompt.includes('Generate an interactive Cloud preview.') && body.messages?.at(-1)?.role === 'user') {
        return {
          toolCalls: [
            {
              name: 'generateSandboxedUi',
              arguments: {
                html: '<html><head></head><body><button>Show result</button><p hidden>Preview works</p></body></html>',
                jsExpressions: [
                  'document.querySelector("button").onclick = () => { document.querySelector("p").hidden = false; }',
                ],
              },
            },
          ],
        };
      }
      if (prompt.includes('Use the team policy.')) return { text: 'Cloud model answered.', chunkSize: 5, chunkMs: 650 };
      if (prompt === 'Delegate the offline policy check.' && body.messages?.at(-1)?.role === 'user') {
        return {
          toolCalls: [
            {
              name: 'agent_spawn',
              arguments: {
                name: 'policy-check',
                role: 'reviewer',
                brief: 'Confirm the cached policy in a background agent.',
                permission: 'read-only',
              },
            },
          ],
        };
      }
      return 'Cloud model answered.';
    },
  });
  const modelsPath = join(world.agent, 'models.json');
  const models = JSON.parse(readFileSync(modelsPath, 'utf8'));
  models.providers['llama-swap'].baseUrl = model.url;
  models.providers['llama-swap'].models.find(({ id }) => id === 'llama3.2').input = ['text', 'image'];
  writeFileSync(modelsPath, JSON.stringify(models));
  const skill = join(world.agent, 'skills', 'cloud-policy');
  mkdirSync(skill, { recursive: true });
  writeFileSync(
    join(skill, 'SKILL.md'),
    '---\nname: cloud-policy\ndescription: Check the project policy.\n---\nApply CLOUD_POLICY_FIXTURE to this turn.\n',
  );
  const backendEnv = {
    ...world.env,
    PI_KIT_PORT: String(backendPort),
    PI_KIT_TOKEN: backendToken,
  };
  backend = new BackendFixture(root, backendEnv);
  const host = backend.api;
  const direct = backend.request;
  let enrolledBackendEnv;
  let otherHostSettings;

  image.build();
  composeStarted = true;
  stack.pull('keycloak', 'identity-postgres', 'team-postgres', 'mailpit');
  try {
    stack.run('up', '-d', '--wait', '--wait-timeout', '90');
  } catch (error) {
    console.error(stack.run('logs', '--tail', '30', 'team-migrate', 'remote-api'));
    throw error;
  }
  const dbFact = (sql) => database.fact(sql);
  assert.equal(
    dbFact(
      "select rolsuper or rolbypassrls or has_schema_privilege('public','CREATE') from pg_roles where rolname=current_user",
    ),
    'f',
  );
  assert.equal(
    dbFact(
      "select has_table_privilege('drizzle.__drizzle_migrations','INSERT,UPDATE,DELETE') or has_table_privilege('remote_team_audit','UPDATE,DELETE') or has_table_privilege('remote_team','DELETE') or has_table_privilege('remote_team_deletion','INSERT,UPDATE,DELETE')",
    ),
    'f',
  );
  assert.equal(
    dbFact('select count(*) from drizzle.__drizzle_migrations'),
    String(JSON.parse(readFileSync(join(root, 'apps/remote-api/drizzle/meta/_journal.json'), 'utf8')).entries.length),
  );
  assert.equal(
    dbFact(
      "select has_table_privilege('remote_browser_session','SELECT') and has_table_privilege('remote_browser_session','INSERT') and has_table_privilege('remote_browser_session','DELETE') and not has_table_privilege('remote_browser_session','UPDATE')",
    ),
    't',
  );
  assert.equal(
    dbFact(
      "select bool_or(has_table_privilege(t, 'UPDATE,DELETE,TRUNCATE')) or not bool_and(has_table_privilege(t, 'SELECT') and has_table_privilege(t, 'INSERT')) from unnest(array['remote_usage_operation','remote_usage_report','remote_usage_line']) t",
    ),
    'f',
  );
  assert.equal(
    dbFact(
      'select count(*) > 0 and bool_and(s.ssl) from pg_stat_activity a join pg_stat_ssl s using (pid) where a.usename=current_user and a.client_addr is not null',
    ),
    't',
  );
  assert.throws(() => stack.run('run', '--rm', '--no-deps', 'remote-api'), /another active Cloud relay/i);
  assert.throws(
    () => stack.run('run', '--rm', '--no-deps', '-e', 'PI_KIT_REMOTE_DB_CA_FILE=/tls/cert.pem', 'remote-api'),
    /self.signed certificate|unable to verify/i,
  );
  assert.throws(() => database.fact('select 1', { plainTcp: true }), /pg_hba.conf rejects connection/i);
  assert.throws(() => stack.run('run', '--rm', '--no-deps', 'team-migrate'), /stop the active Cloud relay/i);
  console.info('Verified a TLS database connection, a restricted runtime role, and the applied Drizzle migrations.');
  await Poll.until(
    'Keycloak discovery over its local fixture endpoint',
    async () => {
      const response = await SecureRequest.send(`${issuer}/.well-known/openid-configuration`, { ca });
      if (response.status !== 200) throw new Error(`Keycloak discovery returned HTTP ${response.status}.`);
      assert.equal(JSON.parse(response.body).issuer, issuer);
      return true;
    },
    180_000,
  );
  console.info('Keycloak discovery is live with PostgreSQL.');
  await backend.ready('the real pi-kit backend');
  assert.equal((await fetch(host + '/threads')).status, 401);
  assert.equal((await direct('/threads')).status, 200);
  assert.equal((await SecureRequest.send(relay, { ca })).status, 200);
  assert.match((await SecureRequest.send(relay, { ca })).body, /pi-kit Cloud/);
  await assert.rejects(SecureRequest.send(relay), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
  assert.equal((await SecureRequest.send(relay + '/api/remote/overview', { ca })).status, 401);

  const thread = await backend.createThread(world.project, 'Remote fixture thread');
  const projectWorkspace = (await (await direct('/workspaces')).json()).find(({ cwd }) => cwd === world.project);
  assert(projectWorkspace, 'Creating a thread should register its project.');
  await backend.trustOnce(projectWorkspace.cwd);
  const startConnector = (...args) =>
    spawn(process.execPath, ['dist/apps/remote-connector/main.cjs', ...args], {
      cwd: root,
      env: { ...env, ...backendEnv, PI_KIT_REMOTE_URL: relay, NODE_EXTRA_CA_CERTS: cert },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
  connector = startConnector('--pair');
  const lines = createInterface({ input: connector.stdout });
  let code;
  lines.on('line', (line) => {
    code = line.match(/: ([\w-]{43})$/)?.[1] ?? code;
  });
  await Poll.until('a connector pairing code', () => code);
  const endpoint = relay + '/api/remote/pair';
  const redeem = (code) => SecureRequest.send(endpoint, { ca, method: 'POST', body: { code } });
  assert.equal((await redeem(randomBytes(32).toString('base64url'))).status, 401);
  const attempts = await Promise.all([redeem(code), redeem(code)]);
  const paired = attempts.find((response) => response.status === 200);
  assert(paired, 'Exactly one valid pairing attempt should succeed.');
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 401]);
  const { token } = JSON.parse(paired.body);

  const response = await SecureRequest.send(relay + '/api/remote/overview', { ca, token, stream: true });
  assert.equal(response.statusCode, 200);
  const overviews = createInterface({ input: response });
  const frames = overviews[Symbol.asyncIterator]();
  async function expectFrame(predicate) {
    for (;;) {
      const { value, done } = await frames.next();
      assert(!done, 'Relay stream closed early.');
      if (value && predicate(JSON.parse(value))) return;
    }
  }

  await expectFrame((frame) =>
    frame.threads?.some(
      (candidate) => candidate.id === thread.id && candidate.title === 'Remote fixture thread' && !('cwd' in candidate),
    ),
  );
  const rename = await direct('/threads/' + thread.id, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Renamed from direct client', pinned: verifyDesktop || undefined }),
  });
  assert.equal(rename.status, 200);
  await expectFrame((frame) => frame.threads?.some((candidate) => candidate.title === 'Renamed from direct client'));
  await Processes.stop(connector);
  await expectFrame((frame) => frame.state === 'offline');
  connector = startConnector();
  await expectFrame((frame) => frame.threads?.some((candidate) => candidate.title === 'Renamed from direct client'));
  overviews.close();
  response.destroy();
  assert.equal(
    (await SecureRequest.send(relay + '/api/remote/pair/disconnect', { ca, token, method: 'POST' })).status,
    204,
  );
  assert.equal((await SecureRequest.send(relay + '/api/remote/overview', { ca, token })).status, 401);
  console.info('Verified unpairing revokes the paired device’s existing access.');

  if (verifyRunners) runnerFixture = await RunnerFixture.start({ root, tls, env, stack, database, project });
  const mailboxUrl = 'http://' + stack.run('port', 'mailpit', '8025');
  dbFact("insert into remote_cloud_account (subject,email) values ('old-account','duplicate@example.invalid')");
  const signedIn = await BrowserSignIn.verify({
    acpInbox: verifyAcpInbox ? new AcpInbox(backend, world.base, process.argv.includes('--manual')) : undefined,
    mailboxUrl,
    desktopCert: verifyDesktop ? cert : undefined,
    verifyRunners: runnerFixture?.verify,
    verifyWorkbench,
    verifyPhoneWeb,
    verifyPolicyOutage,
    verifyWorkspaces: verifyCheckout
      ? (browser) => Workspaces.verify({ ...browser, root, tls, project, dbFact })
      : undefined,
    relay,
    identity: {
      issuer,
      adminUrl: `${identity}/admin/realms/pi-kit-remote`,
      clientId: 'pi-kit-remote-browser',
      secret,
    },
    password,
    memberSubject,
    teamKey,
    modelCalls,
    threadId: thread.id,
    hostSettings: direct,
    otherHostSettings: () => otherHostSettings(),
    readEnrollmentPolicy: (id, connectorKey, versioned = false) =>
      SecureRequest.send(`${relay}/api/remote/cloud/hosts/${id}/policy${versioned ? '?version=2' : ''}`, {
        ca,
        token: connectorKey,
      }),
    sendPolicyReceipt: (id, connectorKey, revision) =>
      SecureRequest.send(`${relay}/api/remote/cloud/hosts/${id}/policy-receipt`, {
        ca,
        token: connectorKey,
        method: 'PUT',
        body: { revision },
      }),
    startManaged: async ({ id, connectorKey }, destination = false) => {
      if (destination) destinationWorld = createWorld({ offline: true });
      const enrollment = {
        ...(verifyDesktop && {
          PI_KIT_WORKSPACE: '1',
          PI_KIT_WORKSPACE_ROOT: destination ? destinationWorld.base : world.base,
          PI_KIT_WORKSPACE_PROJECTS: 'project',
        }),
        PI_KIT_REMOTE_URL: relay,
        NODE_EXTRA_CA_CERTS: cert,
        PI_KIT_REMOTE_HOST_ID: id,
        PI_KIT_REMOTE_CONNECTOR_KEY: connectorKey,
      };
      let profile = backendEnv;
      let selectedThread = thread.id;
      if (destination) {
        writeFileSync(join(destinationWorld.agent, 'models.json'), JSON.stringify(models));
        const required = join(destinationWorld.agent, 'skills', 'platform-policy');
        mkdirSync(required, { recursive: true });
        writeFileSync(
          join(required, 'SKILL.md'),
          '---\nname: platform-policy\ndescription: Check the platform policy.\n---\nApply PLATFORM_POLICY_FIXTURE to this turn.\n',
        );
        const port = await Ports.free();
        const token = randomBytes(32).toString('base64url');
        profile = {
          ...destinationWorld.env,
          PI_KIT_PORT: String(port),
          PI_KIT_TOKEN: token,
          PI_KIT_MANAGED_REMOTE: '1',
          ...enrollment,
        };
        destinationBackend = new BackendFixture(root, profile);
        otherHostSettings = () => destinationBackend.request('/settings').then((response) => response.json());
        await destinationBackend.ready('the destination team backend');
        selectedThread = (await destinationBackend.createThread(destinationWorld.project, 'Platform fixture thread'))
          .id;
        if (verifyDesktop) {
          await destinationBackend.trustOnce(destinationWorld.project);
          await destinationBackend.createThread(destinationWorld.project, 'Review Linux build');
        }
        const archived = await destinationBackend.createThread(destinationWorld.project, 'Archived project session');
        assert.equal(
          (await destinationBackend.send('/threads/' + archived.id, 'PATCH', { archived: true })).status,
          200,
        );
      } else {
        if (verifyAcpInbox) {
          await backend.restart(
            { ...backendEnv, ...AcpInbox.executables(world.base), NODE_EXTRA_CA_CERTS: cert },
            { id, key: connectorKey, origin: relay, workspaceRoot: join(world.base, 'cloud-workspaces') },
          );
        } else {
          enrolledBackendEnv = { ...backendEnv, ...enrollment, PI_KIT_MANAGED_REMOTE: '1' };
          await backend.restart(enrolledBackendEnv);
        }
        await backend.ready('the enrolled backend');
        await backend.trustOnce(projectWorkspace.cwd);
      }
      managedConnectors.push(
        spawn(process.execPath, ['dist/apps/remote-connector/main.cjs', '--control'], {
          cwd: root,
          env: {
            ...env,
            ...profile,
            ...enrollment,
          },
          stdio: ['ignore', 'ignore', 'inherit'],
        }),
      );
      return selectedThread;
    },
    startTransferTarget: async ({ id, connectorKey }) => {
      transferWorld = createWorld({ offline: true });
      const fixtureOrigin = 'https://example.invalid/team/project.git';
      const sourceCommit = Git.run(world.project, 'rev-parse', 'HEAD');
      Git.run(world.project, 'config', 'remote.origin.url', fixtureOrigin);
      Git.run(transferWorld.project, 'fetch', '--quiet', world.project, sourceCommit);
      Git.run(transferWorld.project, 'checkout', '--quiet', '--detach', 'FETCH_HEAD');
      Git.run(transferWorld.project, 'config', 'remote.origin.url', 'git@example.invalid:team/project.git');
      writeFileSync(join(transferWorld.agent, 'models.json'), JSON.stringify(models));
      cpSync(join(world.agent, 'skills', 'cloud-policy'), join(transferWorld.agent, 'skills', 'cloud-policy'), {
        recursive: true,
      });
      const port = await Ports.free();
      const token = randomBytes(32).toString('base64url');
      const profile = {
        ...transferWorld.env,
        PI_KIT_PORT: String(port),
        PI_KIT_TOKEN: token,
        PI_KIT_MANAGED_REMOTE: '1',
        PI_KIT_REMOTE_URL: relay,
        PI_KIT_REMOTE_HOST_ID: id,
        PI_KIT_REMOTE_CONNECTOR_KEY: connectorKey,
        NODE_EXTRA_CA_CERTS: cert,
      };
      transferBackend = new BackendFixture(root, profile);
      await transferBackend.ready('the transfer destination backend');
      await transferBackend.createThread(transferWorld.project, 'Transfer destination setup');
      await transferBackend.trustOnce(transferWorld.project);
      managedConnectors.push(
        spawn(process.execPath, ['dist/apps/remote-connector/main.cjs', '--control'], {
          cwd: root,
          env: profile,
          stdio: ['ignore', 'ignore', 'inherit'],
        }),
      );
      return sourceCommit;
    },
    setSourceDirty: (dirty) => {
      const file = join(world.project, 'cloud-transfer-untracked-fixture.txt');
      if (dirty) writeFileSync(file, 'Scratch test change.\n', { flag: 'wx' });
      else unlinkSync(file);
    },
    approvalLog: () => readFileSync(backendEnv.PK_HITL_LOG, 'utf8'),
    encryptedKey: () => dbFact('select encrypted from remote_team_key'),
  });
  const policyKey = 'pi-kit.cloudHostPolicy';
  async function checkOfflinePolicy() {
    assert.equal((await direct('/health')).status, 200);
    const directStatus = await direct('/threads/events');
    assert.equal(directStatus.status, 200);
    const reader = directStatus.body.getReader();
    const { value } = await reader.read();
    assert.match(new TextDecoder().decode(value), /"type":"snapshot"/);
    await reader.cancel();
    const threads = await (await direct('/threads')).json();
    assert(threads.some((candidate) => candidate.title === 'Renamed from direct client'));
    await backend.restart(enrolledBackendEnv);
    const cached = await Poll.until('the cached host policy after restarting while offline', async () => {
      const settings = await (await direct('/settings')).json();
      return settings[policyKey]?.sync === 'cached' && settings;
    });
    assert.equal(cached.attendant.enabled, false);
    assert.equal(cached['collaboration.rooms'], false);
    assert.equal((await direct('/rooms')).status, 404);
    assert.deepEqual(cached[policyKey].requiredSkills, ['cloud-policy']);
    await backend.trustOnce(projectWorkspace.cwd);
    const writeRooms = await direct('/settings/collaboration.rooms', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: true }),
    });
    assert.equal(writeRooms.status, 403);
    const savedPolicy = join(world.data, 'cloud-host-policy.json');
    assert(!readFileSync(savedPolicy, 'utf8').includes(teamKey));
    const runLocally = async (prompt) => {
      const response = await direct('/copilotkit/agent/pi/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({
          threadId: thread.id,
          runId: randomUUID(),
          state: {},
          context: [],
          tools: [],
          messages: [{ id: randomUUID(), role: 'user', content: prompt }],
          forwardedProps: { cwd: world.project },
        }),
      });
      assert.equal(response.status, 200);
      return response.text();
    };
    const offlinePrompt = 'Run a local turn with the Cloud relay stopped.';
    assert.match(await runLocally(offlinePrompt), /RUN_FINISHED/);
    const localCall = modelCalls.find(({ prompt }) => prompt === offlinePrompt);
    assert.match(localCall?.context ?? '', /CLOUD_POLICY_FIXTURE/);
    assert.equal(localCall.authorization, 'Bearer llama-swap');
    const skillFile = join(skill, 'SKILL.md');
    const testOnlyBackup = skillFile + '.outage-test';
    renameSync(skillFile, testOnlyBackup);
    try {
      const missingPrompt = 'The locally managed skill is temporarily unavailable.';
      assert.match(await runLocally(missingPrompt), /required team skill is unavailable: cloud-policy/);
      assert(!modelCalls.some(({ prompt }) => prompt === missingPrompt));
      assert.equal((await direct('/threads')).status, 200);
    } finally {
      renameSync(testOnlyBackup, skillFile);
    }
    const recoveryPrompt = 'Resume a local turn after restoring the required skill.';
    assert.match(await runLocally(recoveryPrompt), /RUN_FINISHED/);
    assert.match(modelCalls.find(({ prompt }) => prompt === recoveryPrompt)?.context ?? '', /CLOUD_POLICY_FIXTURE/);
    assert.match(await runLocally('Delegate the offline policy check.'), /RUN_FINISHED/);
    const backgroundCall = await Poll.until('the background agent to use the cached team skill', () =>
      modelCalls.find(({ prompt }) => prompt.includes('Confirm the cached policy in a background agent.')),
    );
    assert.match(backgroundCall.context, /CLOUD_POLICY_FIXTURE/);
    console.info(
      'Verified cached settings locks, local and background-agent turns, and required-skill recovery after an offline restart.',
    );
  }

  async function waitForPolicySync() {
    await Poll.until('the host to resume Cloud policy sync after the outage', async () => {
      const settings = await (await direct('/settings')).json();
      return settings[policyKey]?.sync === 'current';
    });
  }

  if (verifyPolicyOutage) {
    stack.run('stop', 'remote-api');
    await checkOfflinePolicy();
    stack.run('start', 'remote-api');
    await waitForPolicySync();
    console.info('Verified that pi-kit resumed Cloud policy sync when the relay returned.');
  } else if (!verifyWorkbench) {
    const recoverOwner = (expectedOwner, newOwner) =>
      stack.run(
        'run',
        '--rm',
        '--no-deps',
        'team-migrate',
        '--recover-owner',
        '--team',
        signedIn.recoveryTeam,
        '--expected-owner',
        expectedOwner,
        '--new-owner',
        newOwner,
        '--operator',
        'fixture-ops',
      );
    assert.throws(() => recoverOwner(subject, memberSubject), /stop the active Cloud relay before recovering/i);
    const leaseStopped = database.fact(
      "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'pi-kit-cloud-relay-lease'",
      { role: 'remote_admin' },
    );
    assert.equal(leaseStopped, 't');
    await Poll.until(
      'the relay closing after loss of database ownership',
      () => !stack.run('ps', '--status', 'running', '-q', 'remote-api'),
    );
    console.info('Verified active relay fencing and fail-closed shutdown after lease loss.');
    await checkOfflinePolicy();

    const { liveCookie, signedOutCookie, recoveryTeam } = signedIn;
    assert.match(recoverOwner(subject, memberSubject), /ownership recovered/i);
    assert.match(recoverOwner(subject, memberSubject), /already applied/i);
    assert.throws(() => recoverOwner(subject, randomUUID()), /different owner than expected/i);
    assert.equal(
      dbFact(
        `select string_agg(actor || ' ' || action || ' ' || target, ',' order by id) from remote_team_audit where team_id='${recoveryTeam}' and action in ('owner.recovered','owner.replaced')`,
      ),
      `deployment:fixture-ops owner.recovered ${memberSubject},deployment:fixture-ops owner.replaced ${subject}`,
    );

    const cookieDigest = createHash('sha256').update(liveCookie).digest('hex');
    const storedSessions = (where) => dbFact(`select count(*) from remote_browser_session where ${where}`);
    assert.equal(storedSessions(`token_digest='${cookieDigest}'`), '1');
    assert.equal(storedSessions(`token_digest='${cookieDigest}' and jsonb_typeof(claims)='object'`), '1');
    assert.equal(
      storedSessions(`token_digest='${liveCookie}' or subject='${liveCookie}' or claims::text like '%${liveCookie}%'`),
      '0',
    );
    const renewalToken = 'mobile_' + randomBytes(32).toString('base64url');
    const renewalDigest = createHash('sha256').update(renewalToken).digest('hex');
    const soon = Date.now() + 4 * 60_000;
    assert.equal(
      dbFact(`with fixture as (insert into remote_browser_session (token_digest,subject,claims,expires_at)
      select '${renewalDigest}',subject,claims || jsonb_build_object('mobile',true,'renewUntil',${Date.now() + 60 * 60_000}),
        to_timestamp(${soon} / 1000.0)
      from remote_browser_session where token_digest='${cookieDigest}' returning token_digest)
      select token_digest from fixture`),
      renewalDigest,
    );
    const sessionExpiry = async (cookie) =>
      JSON.parse((await SecureRequest.send(relay + '/api/remote/auth/session', { ca, cookie })).body).expiresAt;
    async function startRelay(command) {
      await Poll.until(
        'the previous relay to release its database session',
        () => dbFact("select count(*) from pg_stat_activity where application_name='pi-kit-cloud-relay-lease'") === '0',
        20_000,
      );
      stack.run(command, 'remote-api');
      await Poll.until(
        'the restarted relay',
        async () => (await SecureRequest.send(relay + '/readyz', { ca })).status === 200,
        60_000,
      );
    }
    await startRelay('start');
    await waitForPolicySync();
    assert.notEqual(await sessionExpiry(liveCookie), null);
    assert.equal(await sessionExpiry(signedOutCookie), null);
    const mobileSession = { ca, method: 'POST', token: renewalToken, origin: 'capacitor://localhost' };
    const renewed = await SecureRequest.send(relay + '/api/remote/auth/mobile/renew', mobileSession);
    assert.equal(renewed.status, 200);
    const { expiresAt: renewedExpiry } = JSON.parse(renewed.body);
    assert(renewedExpiry > soon);
    assert.equal(
      dbFact(
        `select (extract(epoch from expires_at) * 1000)::bigint from remote_browser_session where token_digest='${renewalDigest}'`,
      ),
      String(renewedExpiry),
    );
    const recovered = await SecureRequest.send(`${relay}/api/remote/cloud/teams/${recoveryTeam}`, {
      ca,
      cookie: liveCookie,
    });
    assert.equal(recovered.status, 200);
    assert.equal(JSON.parse(recovered.body).role, 'owner');
    stack.run('kill', 'remote-api');
    await startRelay('start');
    assert.notEqual(await sessionExpiry(liveCookie), null);
    const restoredMobile = await SecureRequest.send(relay + '/api/remote/auth/mobile/renew', mobileSession);
    assert.equal(restoredMobile.status, 200);
    assert.equal(JSON.parse(restoredMobile.body).expiresAt, renewedExpiry);
    assert.equal((await SecureRequest.send(relay + '/api/remote/auth/mobile/logout', mobileSession)).status, 204);
    assert.equal(storedSessions(`token_digest='${renewalDigest}'`), '0');
    console.info('Verified a mobile session extending its expiry in PostgreSQL and restoring after a relay restart.');
    const logout = await SecureRequest.send(relay + '/api/remote/auth/logout', {
      ca,
      method: 'POST',
      cookie: liveCookie,
      origin: relay,
    });
    assert.equal(logout.status, 204);
    assert.equal(storedSessions(`token_digest='${cookieDigest}'`), '0');
    stack.run('stop', 'remote-api');
    await startRelay('start');
    assert.equal(await sessionExpiry(liveCookie), null);
    assert.equal((await SecureRequest.send(relay + '/api/remote/cloud', { ca, cookie: liveCookie })).status, 401);
    console.info(
      'Verified operator owner recovery and browser sessions across planned and abrupt relay restarts, with durable sign-out.',
    );
    console.info(
      'Verified TLS, one-time pairing, live thread updates, connector reconnect and direct access with the relay stopped.',
    );
  }
} finally {
  await runnerFixture?.cleanup();
  await Promise.all(managedConnectors.map((child) => Processes.stop(child)));
  await destinationBackend?.stop();
  await transferBackend?.stop();
  await Processes.stop(connector);
  await backend?.stop();
  await model?.stop();
  try {
    if (composeStarted) stack.run('down', '--volumes');
  } finally {
    destinationWorld?.dispose();
    transferWorld?.dispose();
    world.dispose();
    rmSync(tls, { recursive: true, force: true });
    image.remove();
  }
}
