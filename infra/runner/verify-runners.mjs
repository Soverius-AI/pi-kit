import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { Certificates, Poll, Processes, SecureRequest } from '../support/index.mjs';

const cli = 'dist/apps/remote-runner/main.cjs';

export class RunnerFixture {
  static settings(port) {
    return {
      PI_KIT_RUNNER_TEST_IMAGE: process.env.PI_KIT_RUNNER_TEST_IMAGE || 'pikit-runner:local',
      PI_KIT_RUNNER_TEST_PUBLISH_TOKEN: randomBytes(32).toString('base64url'),
      PI_KIT_RUNNER_TEST_GIT_PORT: String(port),
    };
  }

  static async start({ root, tls, env, stack, database, project }) {
    const name = project + '-runner-git';
    const gitOrigin = 'https://127.0.0.1:' + env.PI_KIT_RUNNER_TEST_GIT_PORT;
    const repository = gitOrigin + '/test/tasks.git';
    const container = stack.run('ps', '-q', 'remote-api');
    const workspace = join(tls, 'runner-tests');
    mkdirSync(workspace, { mode: 0o700 });
    const invoke = (program, args, options = {}) =>
      execFileSync(program, args, {
        cwd: root,
        encoding: 'utf8',
        timeout: 180000,
        ...options,
      }).trim();
    let local;
    let ownedCluster;
    let clusterName;
    let ns;
    let kube;
    const log = [];
    const cert = join(tls, 'cert.pem');
    const gitReadToken = randomBytes(32).toString('base64url');
    const gitReadTokenFile = join(workspace, 'git-read-token');
    writeFileSync(gitReadTokenFile, gitReadToken, { mode: 0o600 });
    const workerEnv = {
      ...process.env,
      NODE_EXTRA_CA_CERTS: cert,
      GIT_SSL_CAINFO: cert,
      PI_KIT_RUNNER_EXECUTOR_IMAGE: env.PI_KIT_RUNNER_TEST_IMAGE,
      PI_KIT_RUNNER_EXECUTOR_NETWORK: project + '_identity',
      PI_KIT_RUNNER_GIT_TOKEN_FILE: gitReadTokenFile,
      PI_KIT_RUNNER_GIT_TOKEN_REPOSITORY: repository,
      PI_KIT_RUNNER_PROVIDER: 'llama-swap',
      ...(process.env.PI_KIT_RUNNER_TEST_DEBUG ? { PI_KIT_RUNNER_DEBUG: '1' } : {}),
    };

    function models(origin) {
      return {
        providers: {
          'llama-swap': {
            baseUrl: origin + '/model/v1',
            api: 'openai-completions',
            apiKey: 'fixture-model-key',
            models: [
              {
                id: 'runner-fixture',
                name: 'Runner fixture',
                reasoning: false,
                input: ['text'],
                cost: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0 },
                contextWindow: 32000,
                maxTokens: 4096,
              },
            ],
          },
        },
      };
    }

    function runLocal(profile, agentDir, once = false) {
      const child = spawn(process.execPath, [cli, 'run', '--config', profile, ...(once ? ['--once'] : [])], {
        cwd: root,
        env: { ...workerEnv, PI_KIT_RUNNER_AGENT_CONFIG: agentDir },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      for (const stream of [child.stderr, child.stdout])
        stream.on('data', (data) => {
          log.push(String(data).slice(-1800));
          if (log.length > 12) log.shift();
        });
      return child;
    }

    async function stopLocal() {
      await Processes.stop(local);
      local = undefined;
    }

    async function cleanup() {
      await stopLocal();
      if (kube && ns)
        Processes.attempt(() => kube('delete', 'namespace', ns, '--ignore-not-found=true', '--wait=false'));
      if (ownedCluster && clusterName)
        Processes.attempt(() =>
          invoke('kind', ['delete', 'cluster', '--name', clusterName, '--kubeconfig', ownedCluster]),
        );
      Processes.attempt(() => invoke('docker', ['rm', '-f', name]));
    }

    try {
      invoke('docker', [
        'run',
        '--rm',
        '-d',
        '--name',
        name,
        '--network',
        'container:' + container,
        '--entrypoint',
        'node',
        '-v',
        tls + ':/fixture:ro',
        '-v',
        join(root, 'infra') + ':/pikit/infra:ro',
        '-v',
        join(root, 'e2e/support') + ':/pikit/e2e/support:ro',
        '-e',
        'FIXTURE_PORT=' + env.PI_KIT_RUNNER_TEST_GIT_PORT,
        '-e',
        'FIXTURE_GITHUB_TOKEN=' + env.PI_KIT_RUNNER_TEST_PUBLISH_TOKEN,
        '-e',
        'FIXTURE_GIT_READ_TOKEN=' + gitReadToken,
        env.PI_KIT_RUNNER_TEST_IMAGE,
        '/pikit/infra/runner/git-fixture.mjs',
      ]);
      const { commit, alternate } = await Poll.until('the private Git and model fixture', async () => {
        const probe = await SecureRequest.send(gitOrigin + '/fixture/commit', { ca: readFileSync(cert) });
        return probe.status === 200 && JSON.parse(probe.body);
      });

      return {
        cleanup,
        async verify({ owner, member, request, relay, recording }) {
          const page = owner.page;
          const groupSelector = page.getByLabel('Runner group', { exact: true });
          try {
            const team = await request(owner.context, '/cloud/teams', 'POST', { name: 'Runner lab' }, 201);
            const base = '/cloud/teams/' + team.id + '/runners';
            const outsideRepository = gitOrigin + '/test/outside.git';
            const bindings = (teamId) =>
              writeFileSync(
                join(tls, 'github-bindings.json'),
                JSON.stringify([{ teamId, repositories: [repository], token: env.PI_KIT_RUNNER_TEST_PUBLISH_TOKEN }]),
                { mode: 0o644 },
              );
            bindings(team.id);
            const fixtureGroup = {
              name: 'Workstations',
              mode: 'machine',
              repositories: [repository, outsideRepository],
              concurrency: 1,
            };
            await request(member.context, base + '/groups', 'POST', fixtureGroup, 403);
            await owner.page.getByLabel('Workspace team', { exact: true }).selectOption(team.id);
            await owner.page.getByRole('button', { name: 'Team settings', exact: true }).click();
            await recording?.mark('03-team-settings', page.getByRole('tab', { name: 'Runners', exact: true }));
            await owner.page.getByRole('tab', { name: 'Runners', exact: true }).click();
            await page.getByRole('button', { name: 'Create a runner group', exact: true }).click();
            await recording?.mark('04-group-setup', page.getByLabel('Group name', { exact: true }));
            await owner.page.getByLabel('Group name', { exact: true }).fill(fixtureGroup.name);
            await owner.page
              .getByLabel('Allowed HTTPS repositories', { exact: true })
              .fill(fixtureGroup.repositories.join('\n'));
            await recording?.mark('05-workstation-group', page.getByRole('button', { name: 'Create group' }));
            await owner.page.getByRole('button', { name: 'Create group', exact: true }).click();
            await page.getByRole('button', { name: 'New runner', exact: true }).click();
            await owner.page.getByLabel('Runner name', { exact: true }).fill('Lab machine');
            await owner.page.getByLabel('Operating system', { exact: true }).selectOption(process.platform);
            await owner.page.getByLabel('Architecture', { exact: true }).selectOption(process.arch);
            await owner.page.getByLabel('Runner labels', { exact: true }).fill('lab');
            await recording?.mark(
              '06-enrollment-form',
              page.getByRole('button', { name: 'Generate enrollment token' }),
            );
            await owner.page.getByRole('button', { name: 'Generate enrollment token', exact: true }).click();
            const tokenInput = owner.page.getByLabel('Enrollment token', { exact: true });
            await tokenInput.waitFor();
            const token = await tokenInput.inputValue();
            assert.equal(await tokenInput.getAttribute('type'), 'password');
            await page.getByRole('button', { name: 'Copy token', exact: true }).click();
            await page.getByText('Enrollment token copied.', { exact: true }).waitFor();
            assert.equal(await page.evaluate(() => navigator.clipboard.readText()), token);
            await recording?.mark('07-enrollment-token', tokenInput);
            const {
              groups: [machine],
            } = await request(owner.context, base);
            const tokenFile = join(workspace, 'token');
            const profile = join(workspace, 'runner.json');
            const config = join(workspace, 'agent');
            mkdirSync(config);
            const executorModel = 'https://remote-api:' + env.PI_KIT_RUNNER_TEST_GIT_PORT;
            writeFileSync(join(config, 'models.json'), JSON.stringify(models(executorModel)));
            writeFileSync(
              join(config, 'settings.json'),
              JSON.stringify({ defaultProvider: 'llama-swap', defaultModel: 'runner-fixture' }),
            );
            writeFileSync(tokenFile, token, { mode: 0o600 });
            const enroll = (file) =>
              invoke(process.execPath, [cli, 'enroll', '--url', relay, '--config', file, '--token-file', tokenFile], {
                env: workerEnv,
              });
            const enrolled = enroll(profile);
            if (recording) recording.evidence.enrollment = enrolled;
            assert.throws(() => enroll(join(workspace, 'second.json')), /HTTP 401/);
            assert.equal(JSON.parse(readFileSync(profile, 'utf8')).origin, relay);
            const grant = await request(
              owner.context,
              base + '/groups/' + machine.id + '/enrollment',
              'POST',
              { name: 'Expired machine', platform: process.platform, arch: process.arch, labels: [] },
              201,
            );
            database.fact("update remote_runner_enrollment set expires_at=now()-interval '1 second'", {
              role: 'remote_migrator',
            });
            writeFileSync(tokenFile, grant.token, { mode: 0o600 });
            assert.throws(() => enroll(join(workspace, 'expired.json')), /HTTP 401/);
            local = runLocal(profile, config);
            const { id, credential: privateKey } = JSON.parse(readFileSync(profile, 'utf8'));
            await Poll.until('the enrolled runner is online', async () =>
              (await request(owner.context, base)).runners.some((row) => row.id === id && row.status === 'online'),
            );
            await page.getByRole('button', { name: 'Dismiss token' }).click();
            await recording?.mark('08-runner-online', page.getByText('Lab machine', { exact: true }));
            await page.getByRole('button', { name: 'Drain', exact: true }).click();
            await page.getByRole('button', { name: 'Resume', exact: true }).waitFor();
            const emptyClaim = await SecureRequest.send(relay + '/api/remote/runners/claim', {
              ca: readFileSync(cert),
              method: 'POST',
              token: privateKey,
              body: {},
            });
            assert.equal(emptyClaim.status, 204);
            assert.equal(emptyClaim.body, '');
            const jobTitle = 'Write runner result';
            await page.getByRole('button', { name: 'New job', exact: true }).click();
            await owner.page.getByLabel('Commit SHA', { exact: true }).fill(commit);
            await owner.page.getByLabel('Job title', { exact: true }).fill(jobTitle);
            await owner.page
              .getByLabel('Task instructions', { exact: true })
              .fill('Write a short fixture result. Please wait before editing.');
            await recording?.mark('09-job-form', page.getByRole('button', { name: 'Queue job' }));
            await owner.page.getByRole('button', { name: 'Queue job', exact: true }).click();
            const job = await Poll.until('the job is persisted while the runner is draining', async () =>
              (await request(owner.context, base)).jobs.find((row) => row.title === jobTitle && row.state === 'queued'),
            );
            await recording?.mark('10-queued', page.getByRole('button', { name: jobTitle, exact: true }));
            await stopLocal();
            const keys = '/cloud/teams/' + team.id + '/keys/';
            await request(owner.context, keys + 'llama-swap', 'PUT', { value: 'fixture-model-key' }, 204);
            await request(owner.context, keys + 'another-provider', 'PUT', { value: 'second-fixture-key' }, 204);
            await page.getByRole('button', { name: 'Resume', exact: true }).click();
            await page.getByRole('button', { name: 'Drain', exact: true }).waitFor();
            const rejected = await SecureRequest.send(relay + '/api/remote/runners/claim', {
              ca: readFileSync(cert),
              method: 'POST',
              token: privateKey,
              body: { provider: 'unconfigured' },
            });
            assert.equal(rejected.status, 422);
            const stillQueued = await request(owner.context, base + '/jobs/' + job.id);
            assert.equal(stillQueued.state, 'queued');
            assert.deepEqual(stillQueued.attempts, []);
            local = runLocal(profile, config);
            await Poll.until('the isolated machine executor is running', () => {
              const names = invoke('docker', [
                'ps',
                '--filter',
                'network=' + project + '_identity',
                '--filter',
                'name=pikit-job-',
                '--format',
                '{{.Names}}',
              ]);
              if (!names) return false;
              const mounts = JSON.parse(
                invoke('docker', ['inspect', names.split('\n')[0], '--format', '{{json .Mounts}}']),
              );
              assert.deepEqual(
                mounts.filter(({ Type }) => Type === 'bind').map(({ Destination }) => Destination),
                ['/scratch'],
              );
              return true;
            });
            const detail = await Poll.until('the restarted runner actually changed the checkout', async () => {
              const row = await request(owner.context, base + '/jobs/' + job.id);
              if (row.state === 'failed') throw new Error(JSON.stringify(row.result) + '\n' + log.join(''));
              return row.state === 'succeeded' && row;
            });
            assert.match(detail.result.diff, /runner-result\.txt/);
            assert.equal(detail.result.check, 'passed');
            assert.equal(detail.attempts.length, 1);
            const [measured] = detail.attempts;
            assert.equal(measured.coverage, 'measured', JSON.stringify(measured));
            assert(measured.claimedAt && measured.finishedAt && measured.finishedAt >= measured.claimedAt);
            assert(measured.usage.input > 0 && measured.usage.requests > 0);
            assert(measured.usage.cost.estimatedLines > 0);
            assert.equal('usage' in detail.result, false);
            assert.deepEqual(detail.outcomes, {
              diffValidation: 'passed',
              tests: 'unavailable',
              approval: null,
              pullRequest: null,
              merge: 'unavailable',
            });
            await recording?.mark('11-review', page.getByText('Review diff', { exact: true }));
            await request(member.context, base + '/jobs/' + job.id + '/publish', 'POST', {}, 403);
            const unrelatedTeam = await request(
              owner.context,
              '/cloud/teams',
              'POST',
              { name: 'Separate publishing team' },
              201,
            );
            bindings(unrelatedTeam.id);
            await request(owner.context, base + '/jobs/' + job.id + '/publish', 'POST', {}, 403);
            bindings(team.id);
            assert.equal(
              JSON.parse(
                (await SecureRequest.send(gitOrigin + '/fixture/publications', { ca: readFileSync(cert) })).body,
              ).count,
              0,
            );
            await owner.page.getByText('Publish changes', { exact: true }).click();
            await recording?.mark('12-approval', page.getByRole('button', { name: 'Approve and open pull request' }));
            const publishing = owner.page.waitForResponse(
              (response) =>
                response.url().endsWith('/jobs/' + job.id + '/publish') && response.request().method() === 'POST',
            );
            await owner.page.getByRole('button', { name: 'Approve and open pull request' }).click();
            await owner.page
              .getByRole('dialog', { name: 'Open pull request', exact: true })
              .getByRole('button', { name: 'Open pull request', exact: true })
              .click();
            const response = await publishing;
            assert.equal(response.status(), 200, await response.text());
            await owner.page.getByRole('link', { name: 'View pull request' }).waitFor();
            const repeated = await request(owner.context, base + '/jobs/' + job.id + '/publish', 'POST', {});
            assert.match(repeated.url, /\/test\/tasks\/pull\/1$/);
            await recording?.mark('13-pull-request', page.getByRole('link', { name: 'View pull request' }));
            const published = JSON.parse(
              (await SecureRequest.send(gitOrigin + '/fixture/publications', { ca: readFileSync(cert) })).body,
            );
            assert.equal(published.count, 1);
            assert.match(published.created[0].changed, /enrolled pi-kit runner/);
            const today = new Date().toISOString().slice(0, 10);
            const usage = await request(
              owner.context,
              `/cloud/teams/${team.id}/usage?from=${today}&to=${today}&scope=team&source=runner`,
            );
            assert.equal(usage.coverage.measured, 1);
            assert.equal(usage.runners.outcomes.diffValidationPassed, 1);
            assert.equal(usage.runners.outcomes.tests, 'unavailable');
            assert.equal(usage.runners.outcomes.approved, 1);
            assert.equal(usage.runners.outcomes.pullRequestsOpened, 1);
            assert.equal(usage.runners.outcomes.merges, 'unavailable');
            assert.equal(usage.runners.approved.measuredAttempts, 1);
            assert(usage.runners.approved.perApprovedJobUsd > 0);
            assert.equal(usage.runners.approved.numeratorComplete, true);
            const reviewed = await request(owner.context, base + '/jobs/' + job.id);
            assert(reviewed.outcomes.approval?.by && reviewed.outcomes.approval.at);
            assert.match(reviewed.outcomes.pullRequest, /\/pull\/1$/);
            await request(
              member.context,
              `/cloud/teams/${team.id}/usage?from=${today}&to=${today}&scope=mine`,
              'GET',
              undefined,
              403,
            );
            const exportUrl = new URL(
              `/api/remote/cloud/teams/${team.id}/usage/export.csv?from=${today}&to=${today}`,
              relay,
            ).href;
            const exported = await owner.context.request.get(exportUrl);
            assert.equal(exported.status(), 200);
            const csv = await exported.text();
            assert.match(csv, /"runner","[^"]+","runner:Lab machine"/);
            assert.doesNotMatch(csv, /fixture-model-key|Write a short fixture result/);

            console.info('Verified runner usage, priced attempts, approval, and pull request outcomes.');

            const separateJob = (input) =>
              request(
                owner.context,
                base + '/jobs',
                'POST',
                {
                  requestId: randomUUID(),
                  groupId: machine.id,
                  repository,
                  commit,
                  branch: 'main',
                  labels: [],
                  title: 'Verify reviewed branch',
                  instruction: 'Write a short fixture result.',
                  ...input,
                },
                201,
              );
            const divergent = await separateJob({ commit: alternate });
            await Poll.until(
              'the change on the alternate branch',
              async () => (await request(owner.context, base + '/jobs/' + divergent.id)).state === 'succeeded',
            );
            await request(owner.context, base + '/jobs/' + divergent.id + '/publish', 'POST', {}, 409);
            const question = await separateJob({
              repository: outsideRepository,
              title: 'Unattended clarification',
              instruction: 'Please record a clarification.',
            });
            const failedQuestion = await Poll.until('a useful unattended failure', async () => {
              const row = await request(owner.context, base + '/jobs/' + question.id);
              return row.state === 'failed' && row;
            });
            assert.match(failedQuestion.result.report, /needed clarification/);
            const checked = JSON.parse(
              (await SecureRequest.send(gitOrigin + '/fixture/publications', { ca: readFileSync(cert) })).body,
            );
            assert.equal(checked.count, 1);
            assert.equal(checked.branches.filter((name) => name.startsWith('pi-kit/job-')).length, 1);
            assert(checked.reads.scoped > 0 && checked.reads.outside > 0);
            assert.equal(checked.reads.outsideWithToken, 0);
            await request(owner.context, keys + 'llama-swap', 'DELETE', undefined, 204);
            await request(owner.context, keys + 'another-provider', 'DELETE', undefined, 204);
            await page.getByRole('button', { name: 'Revoke Lab machine', exact: true }).click();
            await page
              .getByRole('dialog', { name: 'Revoke runner' })
              .getByRole('button', { name: 'Revoke runner' })
              .click();
            await page.getByRole('button', { name: 'Revoke Lab machine', exact: true }).waitFor({ state: 'hidden' });
            await recording?.mark('14-revoked', page.getByText('Lab machine', { exact: true }));
            assert.equal(
              (
                await SecureRequest.send(relay + '/api/remote/runners/claim', {
                  ca: readFileSync(cert),
                  method: 'POST',
                  token: privateKey,
                  body: {},
                })
              ).status,
              401,
            );
            console.info(
              'Verified one-time machine enrollment, drain and restart, a real agent diff, and one approved GitHub publication.',
            );

            const explicit = process.env.PI_KIT_RUNNER_TEST_KUBECONFIG;
            const kubeConfig = explicit || join(workspace, 'kubeconfig');
            if (!explicit) {
              clusterName = project;
              ownedCluster = kubeConfig;
              invoke('kind', [
                'create',
                'cluster',
                '--name',
                clusterName,
                '--kubeconfig',
                kubeConfig,
                '--wait',
                '100s',
              ]);
              invoke('helm', [
                '--kubeconfig',
                kubeConfig,
                'upgrade',
                '--install',
                'keda',
                'keda',
                '--repo',
                'https://kedacore.github.io/charts',
                '--version',
                '2.19.0',
                '-n',
                'keda',
                '--create-namespace',
                '--wait',
                '--timeout',
                '120s',
              ]);
            }
            kube = (...args) => invoke('kubectl', ['--kubeconfig', kubeConfig, ...args]);
            const context = kube('config', 'current-context');
            if (!context.startsWith('kind-'))
              throw new Error('Runner verification requires a disposable kind cluster.');
            clusterName = context.slice('kind-'.length);
            ns = project;
            kube('create', 'namespace', ns);
            invoke('kind', ['load', 'docker-image', '--name', clusterName, env.PI_KIT_RUNNER_TEST_IMAGE]);
            invoke('docker', ['network', 'connect', 'kind', container]);
            const ip = invoke('docker', ['inspect', '-f', '{{.NetworkSettings.Networks.kind.IPAddress}}', container]);
            const gitPort = Number(env.PI_KIT_RUNNER_TEST_GIT_PORT);
            const address = `runner-cloud.${ns}.svc.cluster.local`;
            const kubeOrigin = `https://${address}:8443`;
            const kubeGit = `https://${address}:${gitPort}`;
            await page.getByRole('button', { name: 'Create a runner group', exact: true }).click();
            await page.getByLabel('Group name', { exact: true }).fill('Kubernetes');
            await page.getByLabel('Runner type', { exact: true }).selectOption('kubernetes');
            await page.getByLabel('Maximum concurrent jobs', { exact: true }).fill('2');
            await page.getByLabel('Allowed HTTPS repositories', { exact: true }).fill(kubeGit + '/test/tasks.git');
            await recording?.mark('15-pool-form', page.getByRole('button', { name: 'Create group', exact: true }));
            await page.getByRole('button', { name: 'Create group', exact: true }).click();
            const pool = await Poll.until('the Kubernetes group', async () =>
              (await request(owner.context, base)).groups.find(({ mode }) => mode === 'kubernetes'),
            );
            await page.getByRole('button', { name: 'New runner', exact: true }).click();
            await page.getByRole('button', { name: 'Issue new pool credentials', exact: true }).click();
            const bootstrap = page.getByLabel('Bootstrap credential', { exact: true });
            const metrics = page.getByLabel('Metrics credential', { exact: true });
            await metrics.waitFor();
            const credentials = { bootstrap: await bootstrap.inputValue(), metrics: await metrics.inputValue() };
            assert.equal(await metrics.getAttribute('type'), 'password');
            assert.equal(await bootstrap.getAttribute('type'), 'password');
            await page.getByRole('button', { name: 'Copy metrics credential', exact: true }).click();
            await page.getByText('Metrics credential copied.', { exact: true }).waitFor();
            assert.equal(await page.evaluate(() => navigator.clipboard.readText()), credentials.metrics);
            await recording?.mark('16-pool-credentials', metrics);
            await page.getByRole('button', { name: 'Dismiss credentials', exact: true }).click();
            const secretFile = join(workspace, 'pool.json');
            const metricsCert = join(workspace, 'metrics-cert.pem');
            const metricsKey = join(workspace, 'metrics-key.pem');
            Certificates.selfSigned({ key: metricsKey, cert: metricsCert, commonName: 'runner-metrics' });
            writeFileSync(
              secretFile,
              JSON.stringify({
                apiVersion: 'v1',
                kind: 'List',
                items: [
                  {
                    apiVersion: 'v1',
                    kind: 'Service',
                    metadata: { name: 'runner-cloud' },
                    spec: {
                      ports: [
                        { name: 'cloud', port: 8443 },
                        { name: 'git', port: gitPort },
                      ],
                    },
                  },
                  {
                    apiVersion: 'discovery.k8s.io/v1',
                    kind: 'EndpointSlice',
                    metadata: { name: 'runner-cloud', labels: { 'kubernetes.io/service-name': 'runner-cloud' } },
                    addressType: 'IPv4',
                    ports: [
                      { name: 'cloud', port: 8443 },
                      { name: 'git', port: gitPort },
                    ],
                    endpoints: [{ addresses: [ip], conditions: { ready: true } }],
                  },
                  {
                    apiVersion: 'v1',
                    kind: 'Secret',
                    metadata: { name: 'pi-kit-runner' },
                    stringData: { bootstrap: credentials.bootstrap, metrics: credentials.metrics },
                  },
                  {
                    apiVersion: 'v1',
                    kind: 'Secret',
                    metadata: { name: 'runner-ca' },
                    stringData: { 'ca.pem': readFileSync(cert, 'utf8') },
                  },
                  {
                    apiVersion: 'v1',
                    kind: 'Secret',
                    metadata: { name: 'runner-metrics-tls' },
                    stringData: {
                      'ca.pem': readFileSync(cert, 'utf8'),
                      'tls.crt': readFileSync(metricsCert, 'utf8'),
                      'tls.key': readFileSync(metricsKey, 'utf8'),
                    },
                  },
                  {
                    apiVersion: 'v1',
                    kind: 'Secret',
                    metadata: { name: 'runner-model' },
                    stringData: {
                      'models.json': JSON.stringify(models(kubeGit)),
                      'settings.json': JSON.stringify({
                        defaultProvider: 'llama-swap',
                        defaultModel: 'runner-fixture',
                      }),
                    },
                  },
                ],
              }),
              { mode: 0o600 },
            );
            kube('-n', ns, 'apply', '-f', secretFile);
            const valuesFile = join(workspace, 'values.json');
            writeFileSync(
              valuesFile,
              JSON.stringify({
                cloudOrigin: kubeOrigin,
                groupId: pool.id,
                image: env.PI_KIT_RUNNER_TEST_IMAGE,
                imagePullPolicy: 'Never',
                caSecret: 'runner-ca',
                metricsTlsSecret: 'runner-metrics-tls',
                agentConfigSecret: 'runner-model',
                pollingInterval: 2,
                maxRunners: 3,
              }),
            );
            invoke('helm', [
              '--kubeconfig',
              kubeConfig,
              'upgrade',
              '--install',
              'pikit',
              'infra/runner/chart',
              '-n',
              ns,
              '-f',
              valuesFile,
            ]);
            const jobs = await Promise.all(
              ['One', 'Two', 'Three'].map((suffix) =>
                request(
                  owner.context,
                  base + '/jobs',
                  'POST',
                  {
                    requestId: randomUUID(),
                    groupId: pool.id,
                    repository: kubeGit + '/test/tasks.git',
                    commit,
                    branch: 'main',
                    labels: [],
                    title: 'Kubernetes ' + suffix,
                    instruction: 'Please wait before editing.',
                  },
                  201,
                ),
              ),
            );
            const state = () => Promise.all(jobs.map((job) => request(owner.context, base + '/jobs/' + job.id)));
            const active = await Poll.until(
              'two Kubernetes jobs claiming work',
              async () => {
                const rows = await state();
                return rows.filter((row) => row.state === 'running').length === 2 && rows;
              },
              120000,
            );
            const victim = active.find((row) => row.state === 'running');
            const pod = victim.attempts.at(-1).runner;
            const readyMetrics = await SecureRequest.send(relay + '/api/remote/runners/pools/' + pool.id + '/queue', {
              ca: readFileSync(cert),
              token: credentials.metrics,
            });
            assert.equal(readyMetrics.status, 200);
            assert.equal(JSON.parse(readyMetrics.body).queue, 0);
            const runningPod = JSON.parse(kube('-n', ns, 'get', 'pod', pod, '-o', 'json'));
            assert.deepEqual(
              runningPod.spec.containers
                .find(({ name }) => name === 'executor')
                .volumeMounts.filter(({ name }) => !name.startsWith('kube-api-access'))
                .map(({ name }) => name),
              ['scratch', 'executor-tmp'],
            );
            if (recording) recording.evidence.active = kube('-n', ns, 'get', 'pods', '--no-headers');
            kube('-n', ns, 'delete', 'pod', pod, '--wait=false');
            const collected = await Poll.until(
              'three Kubernetes results after terminating a worker',
              async () => {
                const rows = await state();
                assert(rows.filter((row) => row.state === 'running').length <= 2);
                if (rows.some((row) => row.state === 'failed')) throw new Error(JSON.stringify(rows));
                return rows.every((row) => row.state === 'succeeded') && rows;
              },
              150000,
            );
            const recovered = collected.find((row) => row.id === victim.id);
            assert(recovered.attempts.some(({ state }) => state === 'lost'));
            assert(recovered.attempts.some(({ state }) => state === 'succeeded'));
            assert(collected.every((row) => row.result.diff.includes('runner-result.txt')));
            await page.getByRole('button', { name: recovered.title, exact: true }).click();
            await page.getByText(/Attempt 1 · .* · lost/).waitFor();
            await page.getByText(/Attempt 2 · .* · succeeded/).waitFor();
            await recording?.mark('17-recovered', page.getByText(/Attempt 1 · .* · lost/));
            assert.equal(await page.getByRole('button', { name: jobTitle, exact: true }).count(), 0);
            await groupSelector.selectOption(machine.id);
            await page.getByRole('button', { name: jobTitle, exact: true }).waitFor();
            assert.equal(await page.getByRole('button', { name: recovered.title, exact: true }).count(), 0);
            await Poll.until(
              'the Kubernetes pool scaling to zero',
              () => {
                const runners = JSON.parse(
                  kube('-n', ns, 'get', 'pods', '-l', 'app.kubernetes.io/instance=pikit', '-o', 'json'),
                ).items;
                return runners.every((pod) => ['Failed', 'Succeeded'].includes(pod.status.phase));
              },
              60000,
            );
            if (recording) {
              recording.evidence.completed = kube('-n', ns, 'get', 'pods', '--no-headers');
              recording.evidence.recovered = recovered.attempts;
            }
            await page.setViewportSize({ width: 390, height: 844 });
            await groupSelector.focus();
            await groupSelector.press('k');
            assert.equal(await groupSelector.inputValue(), pool.id);
            await page.getByRole('button', { name: recovered.title, exact: true }).waitFor();
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
            const visibleJobs = page.getByRole('region', { name: 'Runner jobs' });
            const bounds = await visibleJobs.boundingBox();
            assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 391);
            await recording?.mark('18-mobile', page.getByRole('button', { name: recovered.title, exact: true }));
            console.info(
              'Verified Kubernetes scaling to two workers, lease recovery after pod termination, and scale to zero.',
            );
          } catch (error) {
            if (log.length) console.error(log.join(''));
            Processes.attempt(() => console.error(stack.run('logs', '--tail=20', 'remote-api')));
            if (kube && ns) {
              Processes.attempt(() => console.error(kube('-n', ns, 'get', 'scaledjobs,jobs,pods', '-o', 'wide')));
              Processes.attempt(() => console.error(kube('-n', ns, 'describe', 'scaledjobs', 'pikit')));
            }
            throw error;
          }
        },
      };
    } catch (error) {
      await cleanup();
      throw error;
    }
  }
}
