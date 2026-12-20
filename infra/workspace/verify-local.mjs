import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  fixtureSkill,
  WorkspaceGit,
  workspaceGitOrigin,
  workspaceGitToken,
  workspaceReadme,
  workspaceRepository,
} from './git-fixture.mjs';
import { HostGateway, Poll, Processes } from '../support/index.mjs';

export class Workspaces {
  static async verify({ root, tls, project, owner, member, request, dbFact, readQr }) {
    const override = join(tls, 'workspaces.json');
    writeFileSync(
      override,
      JSON.stringify({
        services: {
          workspace: {
            environment: {
              NODE_EXTRA_CA_CERTS: '/pikit-test-ca.pem',
              PI_KIT_WORKSPACE_GITHUB_ORIGIN: workspaceGitOrigin,
            },
            volumes: [
              `${join(tls, 'cert.pem')}:/pikit-test-ca.pem:ro`,
              `${join(tls, 'cert.pem')}:/etc/ssl/certs/ca-certificates.crt:ro`,
            ],
            networks: ['default', 'relay'],
          },
        },
        networks: { relay: { external: true, name: `${project}_identity` } },
      }),
    );
    const cloud = (...args) => request(owner.context, ...args);
    const team = await cloud('/cloud/teams', 'POST', { name: 'Workspace containers' }, 201);
    const teamPath = `/cloud/teams/${team.id}`;
    const tokensPath = teamPath + '/repository-tokens';
    const modelContainer = `${project}-workspace-model`;
    const modelFile = join(tls, 'workspace-model.mjs');
    const reply = 'The workspace model answered.';
    writeFileSync(
      modelFile,
      `import { firstUserMessage, startFakeModel } from '/pikit/e2e/support/fake-model.mjs';
    await startFakeModel({ port: 8080, host: '0.0.0.0', answer: (body) => {
      const lastUser = (body.messages ?? []).findLast(({ role }) => role === 'user');
      if (firstUserMessage({ messages: lastUser ? [lastUser] : [] }) !== 'Confirm the team installation.') return ${JSON.stringify(reply)};
      const system = JSON.stringify(body.messages.filter(({ role }) => role === 'system'));
      return system.includes('Updated team release procedure.') && !system.includes('Initial team release procedure.')
        ? 'The model received the updated team skill.'
        : 'The model received a different policy.';
    } });`,
    );
    const instances = [];
    const keys = mkdtempSync(join(tls, 'workspace-keys-'));
    const wizard = owner.page.getByRole('dialog', { name: 'Add a computer', exact: true });
    const wizardNext = wizard
      .locator('.pk-wizard-frame > .foot')
      .getByRole('button', { name: 'Continue', exact: true });
    const wizardModels = wizard.locator('pk-computer-models');
    const optionText = async (option) => (await option.textContent()).replace(/\s+/g, ' ').trim();
    const modelServer = 'http://workspace-model:8080/v1';
    async function enroll(name, control, fromBrowser = false) {
      let grant;
      if (fromBrowser) {
        await owner.page.getByLabel('Workspace team', { exact: true }).selectOption(team.id);
        await owner.page.getByRole('button', { name: 'Set up a computer', exact: true }).click();
        await wizard.getByRole('heading', { name: 'How will you connect?', exact: true }).waitFor();
        await wizard.getByRole('button', { name: /^Docker\b/ }).click();
        await Poll.until(
          'the suggested name to follow the chosen setup',
          async () => (await wizard.getByLabel('Computer name').inputValue()) === 'Docker container',
        );
        await wizard.getByLabel('Computer name').fill(name);
        const enrolled = owner.page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' && response.url().endsWith(teamPath + '/workspace-enrollments'),
        );
        await wizardNext.click();
        const response = await enrolled;
        assert.equal(response.status(), 201);
        const { id, code } = await response.json();
        await wizard.getByRole('heading', { name: 'Connect ' + name, exact: true }).waitFor();
        await wizard.locator('[data-testid="connect-state"][data-connected="false"]').waitFor();
        assert(await wizardNext.isDisabled());
        await wizard.getByRole('button', { name: 'Copy install command' }).click();
        await wizard.getByText('Installation command copied.', { exact: true }).waitFor();
        const command = await owner.page.evaluate(() => navigator.clipboard.readText());
        assert.match(command, /^curl -fsSL https:\/\/.+\/install-workspace\.sh \| sh -s -- https:\/\/\S+ docker$/);
        assert(!command.includes(code));
        const connectorKey = randomBytes(32).toString('base64url');
        const redeemWith = (setupCode, key) =>
          owner.context.request.post(new URL('/api/remote/cloud/workspace-enrollments/redeem', owner.page.url()).href, {
            headers: { Authorization: 'Bearer ' + setupCode },
            data: { connectorKey: key },
          });
        // A refresh must keep waiting for this id without persisting the setup secret.
        assert.deepEqual(response.request().postDataJSON(), { name, mode: 'docker' });
        await owner.page.reload();
        await wizard.getByRole('heading', { name: 'Connect ' + name, exact: true }).waitFor();
        assert.equal(await wizard.locator('input[type="password"]').count(), 0);
        assert(!(await owner.page.evaluate(() => JSON.stringify([sessionStorage, localStorage]))).includes(code));
        const renewed = owner.page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' && response.url().endsWith(teamPath + '/workspace-enrollments'),
        );
        await wizard.getByRole('button', { name: 'Get a new code', exact: true }).click();
        const renewal = await renewed;
        assert.equal(renewal.status(), 201);
        assert.deepEqual(renewal.request().postDataJSON(), { name, renew: id });
        const fresh = await renewal.json();
        assert.equal(fresh.id, id);
        assert.notEqual(fresh.code, code);
        assert.equal((await redeemWith(code, connectorKey)).status(), 401);
        await wizard.locator('[data-testid="connect-state"][data-connected="false"]').waitFor();
        const redeem = (key) => redeemWith(fresh.code, key);
        assert.deepEqual(await (await redeem(connectorKey)).json(), { id });
        assert.equal((await redeem(randomBytes(32).toString('base64url'))).status(), 401);
        assert.deepEqual(await (await redeem(connectorKey)).json(), { id });
        grant = { id, connectorKey };
      } else {
        grant = await cloud(teamPath + '/remotes', 'POST', { name }, 201);
      }
      const key = join(keys, `${grant.id}.key`);
      writeFileSync(key, grant.connectorKey, { mode: 0o444 });
      const compose = (...args) =>
        execFileSync(
          'docker',
          ['compose', '-p', `${project}-${control}`, '-f', 'infra/workspace/compose.yaml', '-f', override, ...args],
          {
            cwd: root,
            env: {
              ...process.env,
              PI_KIT_WORKSPACE_IMAGE: 'pikit-workspace:local',
              PI_KIT_REMOTE_URL: 'https://remote-api:8443',
              PI_KIT_REMOTE_HOST_ID: grant.id,
              PI_KIT_REMOTE_CONNECTOR_KEY_FILE: key,
              PI_KIT_WORKSPACE_CONTROL: control,
            },
            encoding: 'utf8',
            timeout: 90_000,
          },
        ).trim();
      const instance = { ...grant, compose, name, canControl: control === '1' };
      instances.push(instance);
      return instance;
    }
    const ready = async (...targets) => {
      await Poll.until('the workspace containers to connect and apply Cloud policy', async () => {
        const { remotes } = await cloud('/cloud');
        return targets.every(({ id, name, canControl }) =>
          remotes.some(
            (remote) =>
              remote.id === id &&
              remote.teamId === team.id &&
              remote.name === name &&
              remote.connected &&
              remote.canControl === canControl &&
              remote.policyState?.state === 'applied',
          ),
        );
      });
    };
    const sessions = async ({ id }) =>
      (await cloud(`/cloud/hosts/${id}/session-activity?days=7`)).sessions?.map(({ id: thread }) => thread);
    const workspace = ({ id }) => `/cloud/hosts/${id}/workspace`;
    const checkout = ({ id }) => `/cloud/hosts/${id}/workspace/checkout`;
    const execNode = ({ compose }, source, ...args) =>
      compose('exec', '-T', 'workspace', 'node', '-e', source, ...args);
    const command = ({ compose }, ...args) => compose('exec', '-T', 'workspace', 'pi-kit-workspace', ...args);
    const status = (instance) =>
      execNode(
        instance,
        `
      const fs = require('node:fs');
      fetch('http://127.0.0.1:4300/api/health', { headers: {
        Authorization: 'Bearer ' + fs.readFileSync('/run/pi-kit/backend-token', 'utf8'),
      } }).then(async response => console.log((await response.json()).bootId));
    `,
      );
    const connectorPid = (instance, stop = false) =>
      Number(
        execNode(
          instance,
          `
      const fs = require('node:fs');
      for (const id of fs.readdirSync('/proc').filter(id => /^\\d+$/.test(id))) {
        let args;
        try { args = fs.readFileSync('/proc/' + id + '/cmdline', 'utf8').split('\\0'); }
        catch { continue; }
        if (args[1] !== '/app/remote-connector/main.cjs') continue;
        if (process.argv[1] === 'stop') process.kill(Number(id), 'SIGKILL');
        console.log(id);
        break;
      }
    `,
          stop ? 'stop' : 'status',
        ),
      );

    let modelStarted = false;
    let stopGit;
    try {
      const git = WorkspaceGit.start({ root, tls, project });
      stopGit = git.stop;
      execFileSync(
        'docker',
        [
          'run',
          '-d',
          '--name',
          modelContainer,
          '--network',
          `${project}_identity`,
          '--network-alias',
          'workspace-model',
          '-v',
          `${modelFile}:/fixture.mjs:ro`,
          '-v',
          `${join(root, 'e2e/support')}:/pikit/e2e/support:ro`,
          '--entrypoint',
          'node',
          'pikit-workspace:local',
          '/fixture.mjs',
        ],
        { timeout: 45_000 },
      );
      modelStarted = true;
      const first = await enroll('Workspace alpha', '1', true);
      const second = await enroll('Workspace beta', '0');
      for (const instance of instances) {
        const { compose } = instance;
        compose('up', '-d', '--wait', '--wait-timeout', '45');
        assert.deepEqual(JSON.parse(compose('ps', '--format', 'json')).Publishers ?? [], []);
      }
      await ready(first, second);
      const installation = await cloud(
        teamPath + '/workspace-enrollments',
        'POST',
        { name: 'Installer verification' },
        201,
      );
      const installDir = mkdtempSync(join(tls, 'fresh-workspace-'));
      const setupCodeFile = join(installDir, 'setup-code');
      writeFileSync(setupCodeFile, installation.code + '\n', { mode: 0o600 });
      const port = new URL(owner.page.url()).port;
      const origin = `https://host.docker.internal:${port}`;
      const cert = join(tls, 'cert.pem');
      const config = join(installDir, 'workspaces');
      const installEnv = {
        ...process.env,
        CURL_HOME: installDir,
        CURL_CA_BUNDLE: cert,
        PI_KIT_WORKSPACE_CA_FILE: cert,
        PI_KIT_SETUP_CODE_FILE: setupCodeFile,
        PI_KIT_WORKSPACES_DIR: config,
      };
      writeFileSync(
        join(installDir, '.curlrc'),
        `resolve = "host.docker.internal:${port}:127.0.0.1"\nnoproxy = "host.docker.internal"\n`,
      );
      const gateway = await HostGateway.forward(Number(port));
      try {
        const output = execFileSync(
          'sh',
          ['-c', 'curl -fsSL "$1/install-workspace.sh" | sh -s -- "$1"', 'install-test', origin],
          { cwd: installDir, env: installEnv, encoding: 'utf8', timeout: 240_000 },
        );
        assert.match(output, /Workspace connected/);
        await Poll.until('the new Docker workspace in Fleet', async () => {
          const inventory = await cloud('/cloud');
          return inventory.remotes.some(({ id, connected }) => id === installation.id && connected);
        });
        console.info('Verified one-command installation from an empty directory on Docker.');
      } catch (error) {
        const container = 'pikit-' + installation.id + '-workspace';
        Processes.attempt(() =>
          execFileSync('docker', ['logs', '--tail', '25', container], { stdio: 'inherit', timeout: 5000 }),
        );
        throw error;
      } finally {
        await Processes.stop(gateway);
        if (existsSync(config)) {
          const [slot] = readdirSync(config);
          if (slot && existsSync(join(config, slot, 'workspace.env')))
            execFileSync(
              'docker',
              [
                'compose',
                '-f',
                'compose.yaml',
                '-f',
                'compose.ca.yaml',
                '--env-file',
                'workspace.env',
                '-p',
                'pikit-' + installation.id,
                'down',
                '--volumes',
              ],
              { cwd: join(config, slot), timeout: 45_000 },
            );
        }
      }

      await wizard.locator('[data-testid="connect-state"][data-connected="true"]').waitFor();
      await wizard.getByText('Online', { exact: true }).waitFor();
      assert(await wizardNext.isEnabled());
      const badToken = {
        project: 'project',
        operationId: randomUUID(),
        repository: workspaceRepository,
        token: workspaceGitToken + 'wrong',
      };
      await cloud(checkout(second), 'POST', badToken, 409);
      await request(member.context, checkout(first), 'POST', badToken, 404);
      await cloud(checkout(first), 'POST', { ...badToken, repository: 'https://elsewhere.test/acme/project.git' }, 400);
      await request(member.context, tokensPath, 'GET', undefined, 404);
      await request(
        member.context,
        tokensPath,
        'PUT',
        {
          repository: workspaceRepository,
          token: workspaceGitToken,
        },
        404,
      );
      await cloud(checkout(first), 'POST', badToken, 202);
      await Poll.until('the private checkout to reject an invalid token', async () => {
        const failed = await cloud(`${checkout(first)}/${badToken.operationId}?project=project`);
        return failed.state === 'failed';
      });
      await cloud(
        tokensPath,
        'PUT',
        {
          repository: `https://github.com/${workspaceRepository}.git`,
          token: workspaceGitToken,
        },
        204,
      );
      assert.deepEqual(await cloud(tokensPath), [{ repository: workspaceRepository, origin: workspaceGitOrigin }]);
      assert.equal(
        dbFact(`select count(*) from remote_workspace_git_credential
      where encrypted like 'v1.fixture-current.%' and position('github_pat' in encrypted)=0`),
        '1',
      );
      assert.deepEqual(await cloud(teamPath + '/keys/rewrap', 'POST'), { rewrapped: 0 });
      await cloud(
        checkout(first),
        'POST',
        {
          project: 'project',
          operationId: randomUUID(),
          repository: 'release/another-project',
          useSavedToken: true,
        },
        409,
      );
      await wizardNext.click();
      await wizard.getByRole('heading', { name: 'Choose your AI', exact: true }).waitFor();
      await wizardModels.getByRole('button', { name: /^Sign in with an account/ }).waitFor();
      assert.equal(await wizardModels.getByTestId('default-model').count(), 0);
      assert(!(await wizardModels.getByTestId('choose-endpoint').isVisible()));
      await wizardModels.getByText('Advanced options', { exact: true }).click();
      // A manual provider needs no discovery service. The setup request is the only time the key leaves the form.
      const manualKey = 'pi-kit-manual-fixture-key';
      const endpointPath = workspace(first) + '/configuration';
      const manual = wizardModels.locator('pk-openai-endpoint');
      await wizardModels.getByTestId('choose-endpoint').click();
      await manual.getByTestId('endpoint-name').fill('Acme Inference');
      await manual.getByTestId('endpoint-url').fill('https://inference.example.test/v1');
      await manual.getByTestId('endpoint-models').fill('team/only-model');
      await manual.getByTestId('endpoint-key').fill(manualKey);
      await manual.getByTestId('endpoint-save').click();
      await wizardModels.getByTestId('edit-endpoint').waitFor();
      const manualOverview = await cloud(endpointPath, 'POST', { action: 'overview' });
      const manualId = manualOverview.providers.find((entry) => entry.name === 'Acme Inference')?.id;
      assert.match(manualId, /^custom-openai-[0-9a-f]{32}$/);
      const readEndpoint = async () => cloud(endpointPath, 'POST', { action: 'endpointRead', provider: manualId });
      assert.deepEqual((await readEndpoint()).endpoint, {
        name: 'Acme Inference',
        provider: manualId,
        baseUrl: 'https://inference.example.test/v1',
        hasApiKey: true,
        models: ['team/only-model'],
      });
      assert(!JSON.stringify(manualOverview).includes(manualKey));
      await wizardModels.getByTestId('edit-endpoint').click();
      await manual.getByTestId('endpoint-auth').waitFor();
      assert.equal(await manual.getByTestId('endpoint-key').count(), 0);
      await manual.getByTestId('endpoint-name').fill('Acme Renamed');
      await manual.getByTestId('endpoint-save').click();
      await manual.waitFor({ state: 'detached' });
      const edited = await readEndpoint();
      assert.equal(edited.endpoint.hasApiKey, true);
      assert.equal(edited.endpoint.name, 'Acme Renamed');
      await wizardModels.getByTestId('remove-endpoint').click();
      await wizardModels.locator('pk-cloud-confirmation button[type="submit"]').click();
      await wizardModels.getByTestId('edit-endpoint').waitFor({ state: 'detached' });
      assert(!(await cloud(endpointPath, 'POST', { action: 'overview' })).providers.some((p) => p.id === manualId));
      console.info('Verified creating, renaming and removing an authenticated single-model Cloud endpoint.');
      await wizardModels.getByRole('button', { name: /^Sign in with an account/ }).click();
      await wizardModels.locator('button[data-provider="openai"]').waitFor();
      await wizardModels.getByRole('button', { name: 'Go back', exact: true }).click();
      await wizardModels.getByRole('button', { name: /^Use an API key/ }).click();
      const qwenPlan = wizardModels.locator('button[data-provider="qwen-token-plan-individual"]');
      await qwenPlan.getByText('Qwen Token Plan Individual', { exact: true }).waitFor();
      await qwenPlan.getByText('International', { exact: true }).waitFor();
      await qwenPlan.click();
      await wizardModels.getByRole('button', { name: 'Enter the key', exact: true }).click();
      const qwenKey = wizardModels.locator('input[type="password"]');
      const qwenFixtureKey = 'pikit-qwen-workspace-fixture';
      await qwenKey.fill(qwenFixtureKey);
      await wizardModels.locator('pk-provider-sign-in').getByRole('button', { name: 'Continue', exact: true }).click();
      await wizardModels.getByText('Qwen Token Plan Individual is connected to Workspace alpha').waitFor();
      await wizardModels.getByRole('button', { name: 'Add another provider', exact: true }).waitFor();
      const qwenConfigurationPath = workspace(first) + '/configuration';
      const qwenOverview = await cloud(qwenConfigurationPath, 'POST', { action: 'overview' });
      assert(qwenOverview.providers.some(({ id, stored }) => id === 'qwen-token-plan-individual' && stored));
      assert(!JSON.stringify(qwenOverview).includes(qwenFixtureKey));
      await cloud(qwenConfigurationPath, 'POST', { action: 'signOut', provider: 'qwen-token-plan-individual' });
      console.info('Verified Cloud workspace provider setup, including the Qwen Token Plan key prompt.');

      await wizard.getByRole('button', { name: 'Set up later', exact: true }).click();
      await wizard.getByRole('heading', { name: 'Choose a project', exact: true }).waitFor();
      await wizard.getByRole('button', { name: /^Import from GitHub/ }).click();
      const clone = wizard.locator('pk-workspace-checkout-form');
      await clone.getByLabel('GitHub repository').fill(`https://github.com/${workspaceRepository}.git`);
      await clone.getByRole('checkbox', { name: 'Use saved repository token' }).check();
      const checkoutRequest = owner.page.waitForRequest(
        (pending) => pending.method() === 'POST' && pending.url().endsWith(checkout(first)),
      );
      await clone.getByRole('button', { name: 'Clone repository' }).click();
      const original = (await checkoutRequest).postDataJSON();
      assert.equal(original.useSavedToken, true);
      assert(!Object.hasOwn(original, 'token'));
      // A completed checkout closes its dialog and refreshes the project's summary in the wizard.
      await clone.waitFor({ state: 'detached' });
      await wizard.getByTestId('ready-projects').filter({ hasText: 'project' }).waitFor();
      const cwd = '/var/lib/pi-kit/projects/project';
      const verifyCheckout = () => {
        assert.equal(first.compose('exec', '-T', 'workspace', 'cat', `${cwd}/README.md`), workspaceReadme);
        const config = first.compose('exec', '-T', 'workspace', 'cat', `${cwd}/.git/config`);
        assert(!config.includes(workspaceGitToken));
        assert(!config.includes('127.0.0.1'));
        assert(config.includes(`${workspaceGitOrigin}/${workspaceRepository}.git`));
      };
      verifyCheckout();
      const duplicate = { ...badToken, operationId: randomUUID() };
      await cloud(checkout(first), 'POST', duplicate, 202);
      await Poll.until('the second checkout to leave the existing project alone', async () => {
        const state = await cloud(`${checkout(first)}/${duplicate.operationId}?project=project`);
        return state.state === 'failed' && state.message === 'This project already has a checkout.';
      });
      assert.deepEqual(await cloud(checkout(first), 'POST', original, 202), { state: 'ready' });
      execNode(second, "require('node:fs').mkdirSync('/var/lib/pi-kit/projects/project', { recursive: true });");
      await wizardNext.click();
      await wizard.getByRole('heading', { name: 'Start chatting', exact: true }).waitFor();
      const newSession = wizard.locator('pk-new-workspace-session-form');
      await newSession.getByText('Set a default model in the workspace configuration.').waitFor();
      assert(await newSession.getByRole('button', { name: 'Start chat' }).isDisabled());

      await cloud(teamPath + '/keys/openai', 'PUT', { value: 'sk-pikit-workspace-team-fixture' }, 204);
      assert.deepEqual((await cloud(teamPath)).providers, ['openai']);
      await newSession.getByRole('button', { name: 'Configure providers and model' }).click();
      await wizard.getByRole('heading', { name: 'Choose your AI', exact: true }).waitFor();
      await wizardModels.getByRole('button', { name: /^Run on the connected computer/ }).click();
      await wizardModels.getByRole('radio', { name: 'Existing server', exact: true, checked: true }).waitFor();
      const address = wizardModels.getByLabel('Server address', { exact: true });
      for (const [preset, baseUrl] of [
        ['Ollama', 'http://127.0.0.1:11434/v1'],
        ['LM Studio', 'http://127.0.0.1:1234/v1'],
        ['llama-server / llama-swap', 'http://127.0.0.1:8080/v1'],
      ]) {
        await wizardModels.getByRole('button', { name: preset, exact: true }).click();
        await Poll.until(`the ${preset} address preset`, async () => (await address.inputValue()) === baseUrl);
      }
      const configurationResponse = (action) =>
        owner.page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            response.url().endsWith(workspace(first) + '/configuration') &&
            response.request().postDataJSON().action === action,
        );
      await address.fill('https://models.example.com/v1');
      const refusedTest = configurationResponse('localServerTest');
      await wizardModels.getByRole('button', { name: 'Test connection', exact: true }).click();
      assert.equal((await refusedTest).status(), 409);
      await wizardModels
        .getByRole('alert')
        .getByText('The computer only uses model servers on itself or its local network', { exact: false })
        .waitFor();
      await address.fill(modelServer);
      const acceptedTest = configurationResponse('localServerTest');
      await wizardModels.getByRole('button', { name: 'Test connection', exact: true }).click();
      const tested = await (await acceptedTest).json();
      assert.equal(tested.ok, true);
      assert.equal(tested.models.length, 1);
      const [localModel] = tested.models;
      assert(await wizardModels.getByRole('checkbox', { name: localModel, exact: true }).isChecked());
      const savedServer = configurationResponse('localServerSave');
      await wizardModels.getByRole('button', { name: 'Use these models', exact: true }).click();
      const { provider: localProvider, models: savedModels } = await (await savedServer).json();
      assert.equal(savedModels, 1);
      await wizardModels.getByText('The server is added with 1 models', { exact: true }).waitFor();
      const summary = wizardModels.getByRole('region', { name: 'What this computer can use', exact: true });
      await summary.getByRole('button', { name: 'Choose default model', exact: true }).click();
      const defaultModel = wizardModels.locator('select[name="model"]');
      const configured = await cloud(endpointPath, 'POST', { action: 'overview' });
      const localName = configured.providers.find((entry) => entry.id === localProvider)?.name;
      assert(localName);
      const localOption = defaultModel.locator('option', { hasText: localModel });
      assert((await optionText(localOption)).endsWith(`· ${localName} · local`));
      await defaultModel.selectOption(await localOption.getAttribute('value'));
      await wizardModels.getByRole('button', { name: 'Save default', exact: true }).click();
      await wizardModels.getByText('Default model saved.', { exact: true }).waitFor();
      await wizardModels.locator('[data-testid="default-model"]', { hasText: `· ${localName}` }).waitFor();
      const localOverview = await cloud(workspace(first) + '/configuration', 'POST', { action: 'overview' });
      assert.deepEqual(localOverview.defaultModel, { provider: localProvider, modelId: localModel });
      const { models: usable } = await cloud(workspace(first) + '/configuration', 'POST', { action: 'models' });
      assert(usable.some((model) => model.provider === localProvider && model.modelId === localModel && model.local));
      await Poll.until('Fleet to report the computer’s local provider', async () => {
        const { workspace: setup } = (await cloud('/cloud')).remotes.find(({ id }) => id === first.id);
        return setup.localProviders?.length === 1 && setup.localProviders[0] === localProvider;
      });
      await wizardNext.click();
      await wizard.getByRole('heading', { name: 'Choose a project', exact: true }).waitFor();
      await wizard.locator('[data-testid="ready-projects"]', { hasText: 'project' }).waitFor();
      await wizardNext.click();
      await newSession.getByText('Ready to chat', { exact: true }).waitFor();
      assert(!(await newSession.innerText()).includes(`${localProvider}/${localModel}`));
      await newSession.getByText('Name this chat', { exact: true }).click();
      await newSession.getByLabel('Chat title (optional)').fill('Release checklist');
      console.info(
        'Verified a model server added by address through the wizard beside a team key for another provider.',
      );
      const created = owner.page.waitForResponse(
        (response) => response.request().method() === 'POST' && response.url().endsWith(workspace(first) + '/sessions'),
      );
      await newSession.getByRole('button', { name: 'Start chat' }).click();
      const creation = await created;
      assert.equal(creation.status(), 200);
      await wizard.waitFor({ state: 'hidden' });
      first.thread = (await creation.json()).thread;
      assert.equal(
        (await cloud(workspace(first) + '/sessions', 'POST', creation.request().postDataJSON())).thread,
        first.thread,
      );
      await cloud(workspace(first) + '/check', 'POST', { project: '../home' }, 400);
      await cloud(workspace(first) + '/check', 'POST', { project: 'unapproved' }, 409);
      await cloud(workspace(second) + '/check', 'POST', { project: 'project' }, 409);
      await request(member.context, workspace(first) + '/check', 'POST', { project: 'project' }, 404);
      await owner.page.getByLabel('Message', { exact: true }).fill('What is the release status?');
      await owner.page.getByRole('button', { name: 'Send message', exact: true }).click();
      await owner.page.getByText(reply, { exact: true }).waitFor();

      const messages = owner.page.getByRole('region', { name: 'Session messages', exact: true });
      const conversation = owner.page.getByRole('log', { name: 'Conversation', exact: true });
      const viewport = () =>
        messages.evaluate(({ scrollHeight, scrollTop, clientHeight }) => ({
          gap: scrollHeight - scrollTop - clientHeight,
          top: scrollTop,
          overflow: scrollHeight - clientHeight,
        }));
      const commandPath = `/hosts/${first.id}/command`;
      const send = (text) =>
        cloud(commandPath, 'POST', { type: 'prompt', threadId: first.thread, operationId: randomUUID(), text });
      const longPrompt = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the scroll fixture.`).join('\n');
      const sendButton = owner.page.getByRole('button', { name: 'Send message', exact: true });
      await sendButton.waitFor();
      assert.equal((await send(longPrompt)).status, 'accepted');
      await Poll.until('the new transcript to stream at the bottom', async () => {
        const current = await viewport();
        const replies = await conversation.getByText(reply, { exact: true }).count();
        assert(
          current.overflow > 200 && current.gap < 4 && replies === 2,
          `Expected an overflowing transcript at the bottom with two replies. Received ${JSON.stringify({ ...current, replies })}.`,
        );
        return true;
      });
      await messages.evaluate((element) => {
        element.scrollTop = 90;
      });
      const latest = owner.page.getByRole('button', { name: 'Scroll to bottom', exact: true });
      await latest.waitFor();
      await sendButton.waitFor();
      assert.equal((await send('A reply while reading earlier messages.')).status, 'accepted');
      await Poll.until(
        'the reply while the viewport is scrolled up',
        async () => (await conversation.getByText(reply, { exact: true }).count()) === 3,
      );
      assert.equal((await viewport()).top, 90);
      await latest.click();
      await Poll.until('Latest to jump to the bottom', async () => (await viewport()).gap < 4);
      await latest.waitFor({ state: 'hidden' });
      console.info('Verified Cloud follows at the end, preserves scroll while reading, and jumps to the latest reply.');

      const sessionRow = owner.page.getByRole('button', { name: 'Release checklist', exact: true });
      await sessionRow.hover();
      await sessionRow.getByRole('button', { name: 'Archive session', exact: true }).click();
      await owner.page
        .getByRole('dialog', { name: 'Archive session', exact: true })
        .getByRole('button', { name: 'Archive session', exact: true })
        .click();
      await sessionRow.waitFor({ state: 'hidden' });
      await owner.page.getByRole('button', { name: 'Show archived sessions', exact: true }).click();
      await sessionRow.hover();
      await sessionRow.getByRole('button', { name: 'Restore session', exact: true }).click();
      await owner.page
        .getByRole('dialog', { name: 'Restore session', exact: true })
        .getByRole('button', { name: 'Restore session', exact: true })
        .click();
      await sessionRow.waitFor({ state: 'hidden' });
      await owner.page.getByRole('button', { name: 'Show active sessions', exact: true }).click();
      await sessionRow.waitFor();
      await cloud(workspace(first) + '/projects', 'POST', { project: '../escape' }, 400);
      await cloud(workspace(second) + '/projects', 'POST', { project: 'blocked' }, 409);
      await request(member.context, workspace(first) + '/projects', 'POST', { project: 'blocked' }, 404);
      await owner.page.getByLabel('Computer actions', { exact: true }).click();
      await owner.page.getByRole('button', { name: 'Add project', exact: true }).click();
      const addProject = owner.page.getByRole('dialog', { name: 'Add project', exact: true });
      await addProject.getByLabel('Start with').selectOption('repository');
      await addProject.getByLabel('Project name', { exact: true }).fill('documentation');
      await addProject.getByRole('button', { name: 'Add project', exact: true }).click();
      const nextCheckout = owner.page.getByRole('dialog', { name: 'Clone repository' });
      assert.equal(await nextCheckout.getByLabel('Project', { exact: true }).inputValue(), 'documentation');
      await nextCheckout.getByRole('button', { name: 'Cancel', exact: true }).click();

      second.thread = command(second, 'session', 'project', 'Maintenance notes');
      await owner.page.getByLabel('Computer actions', { exact: true }).click();
      await owner.page.getByLabel('Switch computer', { exact: true }).selectOption(second.id);
      await owner.page.getByRole('button', { name: 'Maintenance notes', exact: true }).click();
      await owner.page
        .getByText('This computer is read-only. Remote commands are disabled on the connector.')
        .waitFor();
      assert.equal(await owner.page.getByRole('button', { name: 'New session' }).count(), 0);

      const boot = status(first);
      assert(boot && boot !== 'undefined');
      const previousConnector = connectorPid(first, true);
      assert(previousConnector > 0);
      await Poll.until('only the connector to restart', () => {
        const pid = connectorPid(first);
        return pid > 0 && pid !== previousConnector;
      });
      await ready(first, second);
      assert.equal(status(first), boot);
      assert.match(command(first, 'status'), /Cloud connector is connected/);
      assert.deepEqual(await sessions(first), [first.thread]);
      assert.deepEqual(await sessions(second), [second.thread]);

      await owner.page.getByRole('button', { name: 'Team settings', exact: true }).click();
      await owner.page.getByRole('tab', { name: 'Policy', exact: true }).click();
      const [initial, updated] = git.versions;
      const skillPath = teamPath + '/skill-installs';
      await request(member.context, skillPath, 'PUT', { ...fixtureSkill, commit: initial.commit }, 404);
      await cloud(
        skillPath,
        'PUT',
        { ...fixtureSkill, source: 'https://example.test/team-skills', commit: initial.commit },
        400,
      );
      await owner.page.getByRole('button', { name: 'Add required skill', exact: true }).click();
      const addSkill = owner.page.getByRole('dialog', { name: 'Add required skill', exact: true });
      await addSkill.getByLabel('Skill name').fill(fixtureSkill.name);
      await addSkill.getByLabel('Public GitHub repository').fill(fixtureSkill.source);
      await addSkill.getByLabel('Commit SHA').fill(initial.commit);
      await addSkill.getByRole('button', { name: 'Save team installation' }).click();
      await addSkill.waitFor({ state: 'hidden' });
      assert.deepEqual((await cloud(teamPath)).skillInstalls, [{ ...fixtureSkill, commit: initial.commit }]);

      const currentPolicy = await Poll.until('both Docker workspaces to auto-install the team skill', async () => {
        const inventory = await cloud('/cloud');
        const hosts = [first, second].map(({ id }) => inventory.remotes.find((remote) => remote.id === id));
        return (
          hosts.every((host) => host?.policyState?.revision === 2 && host.policyState.state === 'applied') &&
          hosts[0].policyState
        );
      });
      const receiptUrl = new URL(`/api/remote/cloud/hosts/${first.id}/policy-receipt`, owner.page.url()).href;
      const oldReceipt = await owner.context.request.put(receiptUrl, {
        headers: { Authorization: 'Bearer ' + first.connectorKey },
        data: { revision: currentPolicy.revision },
      });
      assert.equal(oldReceipt.status(), 409);

      await owner.page.getByRole('button', { name: `Edit installation for ${fixtureSkill.name}` }).click();
      const editSkill = owner.page.getByRole('dialog', { name: 'Edit skill installation' });
      await editSkill.getByLabel('Commit SHA').fill(updated.commit);
      await editSkill.getByRole('button', { name: 'Save team installation' }).click();
      await editSkill.waitFor({ state: 'hidden' });
      for (const workspace of [first, second]) {
        await Poll.until(
          `the new pin to install on ${workspace.name}`,
          () =>
            execNode(
              workspace,
              `
        const fs = require('node:fs');
        const root = '/var/lib/pi-kit/data/team-skills';
        for (const pin of fs.readdirSync(root)) {
          const base = root + '/' + pin + '/skills/' + process.argv[1];
          if (fs.existsSync(base + '/SKILL.md') && fs.readFileSync(base + '/SKILL.md', 'utf8').includes(process.argv[2]))
            console.log('installed');
        }
      `,
              fixtureSkill.name,
              updated.instruction,
            ) === 'installed',
        );
      }
      await ready(first, second);
      assert.equal((await send('Confirm the team installation.')).status, 'accepted');
      await Poll.until('the current pinned skill to reach the model', async () => {
        const result = await cloud(commandPath, 'POST', { type: 'transcript', threadId: first.thread });
        return result.transcript.messages.some(({ text }) => text === 'The model received the updated team skill.');
      });
      await owner.page.getByRole('button', { name: `Remove required skill ${fixtureSkill.name}` }).click();
      await owner.page
        .getByRole('dialog', { name: 'Remove required skill' })
        .getByRole('button', { name: 'Remove skill' })
        .click();
      await Poll.until(
        'the team skill requirement to be removed',
        async () => (await cloud(teamPath)).skillInstalls.length === 0,
      );
      console.info('Verified team installation across two Docker workspaces, pin changes, and use in live sessions.');

      const configuration = workspace(first) + '/configuration';
      const workspaceSettings = owner.page.getByRole('region', { name: 'Computer setup' });
      assert.equal(await workspaceSettings.getByRole('button', { name: /Workspace beta$/ }).count(), 0);
      for (const action of ['Add project', 'Add skills'])
        assert.equal(
          await workspaceSettings.getByRole('button', { name: `${action} to Workspace alpha`, exact: true }).count(),
          1,
        );
      const addProvider = workspaceSettings.getByRole('button', {
        name: 'Add provider to Workspace alpha',
        exact: true,
      });
      await addProvider.click();
      const providers = owner.page.getByRole('dialog', { name: 'Add provider', exact: true });
      const providerSetup = providers.locator('pk-computer-models');
      const closeProviderSettings = async () => {
        await providerSetup.getByRole('button', { name: 'Close', exact: true }).click();
        await providers.getByRole('button', { name: 'Done', exact: true }).click();
        await providers.waitFor({ state: 'hidden' });
      };
      const settings = await cloud(configuration, 'POST', { action: 'overview' });
      assert.deepEqual(settings.defaultModel, { provider: localProvider, modelId: localModel });
      assert(settings.providers.some(({ id }) => id === 'openai'));
      await providerSetup.getByText('openai: sent to every team computer by Cloud.', { exact: true }).waitFor();
      await providerSetup.getByRole('button', { name: /^Use an API key/ }).click();
      await providerSetup.locator('button[data-provider="openai"]').waitFor();
      assert.equal(await providerSetup.locator('button[data-provider="openai"]').count(), 1);
      await request(member.context, configuration, 'POST', { action: 'overview' }, 404);
      await cloud(workspace(second) + '/configuration', 'POST', { action: 'overview' }, 409);
      const { id: loginId } = await cloud(configuration, 'POST', {
        action: 'signIn',
        login: { provider: 'openai', type: 'api_key' },
      });
      const prompt = await Poll.until('an API key prompt from the workspace', async () => {
        const updates = await cloud(configuration, 'POST', { action: 'loginEvents', cursor: 0, id: loginId });
        return updates.events.find(({ type }) => type === 'prompt');
      });
      const fixtureKey = 'sk-pikit-cloud-workspace-fixture';
      await cloud(configuration, 'POST', {
        action: 'answer',
        id: loginId,
        answer: { promptId: prompt.promptId, value: fixtureKey },
      });
      await Poll.until('the provider sign-in to finish', async () => {
        const updates = await cloud(configuration, 'POST', { action: 'loginEvents', cursor: 0, id: loginId });
        assert(!JSON.stringify(updates).includes(fixtureKey));
        const error = updates.events.find(({ type }) => type === 'error');
        assert(!error, error?.message);
        return updates.events.some(({ type }) => type === 'done');
      });
      assert(!JSON.stringify(await cloud(configuration, 'POST', { action: 'overview' })).includes(fixtureKey));
      await cloud(configuration, 'POST', { action: 'signOut', provider: 'openai' });
      await closeProviderSettings();
      console.info('Verified workspace provider configuration, secret handling, and tenant boundaries.');

      const policyDialog = owner.page.getByRole('dialog', { name: 'Edit managed computer settings', exact: true });
      const allowLocalModels = policyDialog.getByRole('switch', { name: 'Allow local models', exact: true });
      const localModelListed = async () =>
        (await cloud(configuration, 'POST', { action: 'models' })).models.some(
          (model) => model.provider === localProvider && model.modelId === localModel,
        );
      const setLocalModels = async (allowed) => {
        await owner.page.getByRole('button', { name: 'Edit computer settings', exact: true }).click();
        assert.equal(await allowLocalModels.isChecked(), !allowed);
        await allowLocalModels.setChecked(allowed);
        await policyDialog.getByRole('button', { name: 'Save computer settings' }).click();
        await policyDialog.waitFor({ state: 'hidden' });
        assert.equal((await cloud(teamPath)).hostPolicy.localModelsDisabled, allowed ? undefined : true);
        await ready(first, second);
      };
      assert(await localModelListed());
      await setLocalModels(false);
      const localModelsRow = (state) =>
        owner.page.getByRole('listitem').filter({ hasText: new RegExp(`^\\s*Local models\\s*${state}\\s*$`) });
      await localModelsRow('Disabled by team').waitFor();
      await Poll.until('the local model to leave the picker', async () => !(await localModelListed()));
      const refused = await cloud(configuration, 'POST', { action: 'localServerTest', baseUrl: modelServer }, 409);
      assert.equal(refused.message, 'The team has turned local models off.');
      assert.equal(refused.code, 'host.local-models-off');
      const refusedSave = await cloud(
        configuration,
        'POST',
        { action: 'localServerSave', baseUrl: modelServer, models: [localModel] },
        409,
      );
      assert.equal(refusedSave.message, 'The team has turned local models off.');
      assert.deepEqual((await cloud(workspace(first) + '/check', 'POST', { project: 'project' })).issues, [
        'The team has turned local models off. Choose another default model.',
      ]);
      await addProvider.click();
      await providerSetup.locator('[data-testid="local-models-off"]').waitFor();
      assert.equal(
        await providerSetup.locator('[data-testid="local-models-off"]').innerText(),
        'The team has turned local models off.',
      );
      assert.equal(await providerSetup.getByRole('button', { name: /^Run on the connected computer/ }).count(), 0);
      const providerSummary = providerSetup.getByRole('region', { name: 'What this computer can use', exact: true });
      await providerSummary.getByRole('button', { name: 'Choose default model', exact: true }).click();
      const picker = providerSetup.locator('select[name="model"]');
      await picker.or(providerSetup.getByText('Connect a model provider on this computer first.')).waitFor();
      assert.equal(await picker.locator('option', { hasText: localModel }).count(), 0);
      assert.equal(await picker.locator('option', { hasText: '· local' }).count(), 0);
      await closeProviderSettings();
      await setLocalModels(true);
      await localModelsRow('Allowed').waitFor();
      await Poll.until('the local model to return to the picker', localModelListed);
      assert.deepEqual((await cloud(workspace(first) + '/check', 'POST', { project: 'project' })).issues, []);
      await addProvider.click();
      await providerSetup.getByRole('button', { name: /^Run on the connected computer/ }).waitFor();
      assert.equal(await providerSetup.locator('[data-testid="local-models-off"]').count(), 0);
      await providerSummary.getByRole('button', { name: 'Choose default model', exact: true }).click();
      assert((await optionText(picker.locator('option', { hasText: localModel }))).endsWith('· local'));
      await closeProviderSettings();
      console.info(
        'Verified the team policy switch removes the local model and refuses a model server, and restores both.',
      );

      const repositoryTokens = owner.page.getByRole('region', { name: 'Repository tokens' });
      await repositoryTokens.getByRole('button', { name: 'Replace token' }).click();
      const replace = owner.page.getByRole('dialog', { name: 'Replace repository token' });
      await replace.getByLabel('GitHub token', { exact: true }).fill(workspaceGitToken + 'replacement');
      await replace.getByRole('button', { name: 'Save token' }).click();
      await replace.waitFor({ state: 'hidden' });
      assert.deepEqual(await cloud(tokensPath), [{ repository: workspaceRepository, origin: workspaceGitOrigin }]);
      await repositoryTokens.getByRole('button', { name: /^Delete the token for / }).click();
      const remove = owner.page.getByRole('dialog', { name: 'Delete repository token' });
      await remove.getByRole('button', { name: 'Delete token', exact: true }).click();
      await repositoryTokens.getByText('No repository tokens saved.').waitFor();
      assert.deepEqual(await cloud(tokensPath), []);
      assert.equal(dbFact('select count(*) from remote_workspace_git_credential'), '0');
      await cloud(checkout(first), 'POST', { ...original, operationId: randomUUID() }, 409);

      await owner.page.getByRole('button', { name: 'Fleet', exact: true }).click();
      const fleet = owner.page.getByRole('region', { name: 'Team computers' });
      for (const { name } of instances) {
        await fleet
          .getByRole('button', { name: new RegExp('^' + name, 'i') })
          .getByText('Online', { exact: true })
          .waitFor();
      }

      const unaffected = second.compose('ps', '-q', 'workspace');
      first.compose('down');
      await Poll.until('only the replaced workspace to go offline', async () => {
        const { remotes } = await cloud('/cloud');
        return (
          remotes.some((remote) => remote.id === first.id && !remote.connected) &&
          remotes.some((remote) => remote.id === second.id && remote.connected)
        );
      });
      first.compose('up', '-d', '--wait', '--wait-timeout', '45');
      await ready(first, second);
      verifyCheckout();
      await Poll.until('the new project to remain available after replacement', async () => {
        const inventory = await cloud('/cloud');
        return inventory.remotes.find(({ id }) => id === first.id)?.workspace?.cloneProjects?.includes('documentation');
      });
      assert.equal(second.compose('ps', '-q', 'workspace'), unaffected);
      assert.deepEqual(await sessions(first), [first.thread]);
      assert.deepEqual(await sessions(second), [second.thread]);
      console.info(
        'Verified scoped encrypted repository tokens, reuse and revocation, Docker enrollment, private Git checkout, session creation and retry, team access, real prompt delivery, connector recovery, and persistence after replacement.',
      );

      await owner.page.setViewportSize({ width: 390, height: 844 });
      await owner.page.getByRole('button', { name: 'Account and workspace', exact: true }).click();
      await owner.page.getByRole('button', { name: 'Connect a computer', exact: true }).click();
      const desktopEnrollment = wizard;
      await desktopEnrollment.getByRole('heading', { name: 'How will you connect?', exact: true }).waitFor();
      await desktopEnrollment.getByRole('button', { name: /^Desktop app/ }).click();
      await desktopEnrollment.getByLabel('Computer name').fill('Desktop QR fixture');
      const issued = owner.page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' && response.url().endsWith(teamPath + '/workspace-enrollments'),
      );
      await desktopEnrollment.getByRole('button', { name: 'Continue', exact: true }).click();
      const enrollment = await issued;
      assert.equal(enrollment.status(), 201);
      const { code: desktopCode, id: desktopId } = await enrollment.json();
      await desktopEnrollment.getByRole('heading', { name: 'Connect Desktop QR fixture', exact: true }).waitFor();
      const qr = desktopEnrollment.getByRole('img', { name: 'Computer setup QR code' });
      const setupLink = new URL(await readQr(qr));
      const cloudOrigin = new URL(owner.page.url()).origin;
      assert.equal(setupLink.origin, cloudOrigin);
      assert.equal(setupLink.pathname, '/setup/desktop');
      assert.equal(setupLink.search, '');
      assert.equal(setupLink.hash, '#' + desktopCode);
      const redeem = (connectorKey) =>
        owner.context.request.post(cloudOrigin + '/api/remote/cloud/workspace-enrollments/redeem', {
          headers: { Authorization: 'Bearer ' + setupLink.hash.slice(1) },
          data: { connectorKey },
        });
      assert.deepEqual(await (await redeem(randomBytes(32).toString('base64url'))).json(), { id: desktopId });
      assert.equal((await redeem(randomBytes(32).toString('base64url'))).status(), 401);
      console.info('Verified phone-sized Cloud can issue a desktop QR and its one-time code enrolls one computer.');
    } finally {
      for (const { compose } of instances) compose('down', '--volumes');
      if (modelStarted) execFileSync('docker', ['rm', '-f', modelContainer], { timeout: 30_000 });
      stopGit?.();
    }
  }
}
