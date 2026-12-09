import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CloudRelease } from './cloud-release.mjs';
import { CoolifyService } from './coolify-service.mjs';

class Deployment {
  static uuid = 'c0olify5ervice';
  static token = 'coolify-token-fixture';
  static digest = 'a'.repeat(64);
  static image = `ghcr.io/soverius-ai/pi-kit-cloud:1.4.0@sha256:${Deployment.digest}`;

  calls = [];
  variables = [{ key: 'PI_KIT_CLOUD_DOMAIN', value: 'cloud.example.com' }];
  running = '1.3.0';
  ready = true;
  pollsUntilRestart = 2;
  restarting = false;
  refused = [];
  log = [];

  async start() {
    this.server = createServer((request, response) => void this.answer(request, response));
    await new Promise((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.origin = `http://127.0.0.1:${this.server.address().port}`;
  }

  stop() {
    return new Promise((resolve) => this.server.close(resolve));
  }

  release(overrides = {}) {
    return new CloudRelease({
      service: new CoolifyService({ url: this.origin + '/', token: Deployment.token, uuid: Deployment.uuid }),
      origin: this.origin,
      image: Deployment.image,
      version: '1.4.0',
      timeout: 2000,
      interval: 5,
      log: (line) => this.log.push(line),
      ...overrides,
    });
  }

  async answer(request, response) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    const reply = (status, value) =>
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (request.url === '/healthz') return this.health(reply);
    if (request.url === '/readyz') return reply(this.ready ? 200 : 503, { status: this.ready ? 'ready' : 'down' });
    this.calls.push({ method: request.method, url: request.url, body });
    if (request.headers.authorization !== `Bearer ${Deployment.token}`)
      return reply(401, { message: 'Unauthenticated.' });
    const base = `/api/v1/services/${Deployment.uuid}`;
    if (!request.url.startsWith(base)) return reply(404, { message: 'Service not found.' });
    const route = `${request.method} ${request.url.slice(base.length)}`;
    if (this.refused.includes(route)) return reply(403, { message: 'Invalid ability provided.' });
    if (route === 'GET /envs') return reply(200, this.variables);
    if (route === 'PATCH /envs') return this.update(body, reply);
    if (route === 'POST /envs') {
      this.variables.push({ key: body.key, value: body.value });
      return reply(201, { uuid: `env-${body.key}` });
    }
    if (route === 'PATCH ') {
      this.compose = Buffer.from(body.docker_compose_raw, 'base64').toString();
      return reply(200, { uuid: Deployment.uuid });
    }
    if (route === 'POST /restart?latest=true') {
      this.restarting = true;
      return reply(200, { message: 'Service restarting request queued.' });
    }
    reply(404, { message: 'Not found.' });
  }

  update(body, reply) {
    const variable = this.variables.find(({ key }) => key === body.key);
    if (!variable) return reply(404, { message: 'Environment variable not found.' });
    variable.value = body.value;
    reply(201, variable);
  }

  health(reply) {
    if (this.restarting && this.pollsUntilRestart-- <= 0) {
      this.running = this.variables.find(({ key }) => key === CloudRelease.variable).value.match(/:([\d.]+)@/)[1];
      this.restarting = false;
    }
    reply(200, this.running ? { status: 'ok', version: this.running } : { status: 'ok' });
  }
}

describe('CloudRelease', () => {
  let deployment;

  beforeEach(async () => {
    deployment = new Deployment();
    await deployment.start();
  });

  afterEach(() => deployment.stop());

  it('pins the service to the image, restarts it with a pull and waits for the relay to report the version', async () => {
    deployment.variables.push({
      key: CloudRelease.variable,
      value: 'ghcr.io/soverius-ai/pi-kit-cloud:1.3.0@sha256:' + 'b'.repeat(64),
    });
    const result = await deployment.release().deploy();
    assert.deepEqual(
      deployment.calls.map(({ method, url }) => `${method} ${url}`),
      [
        `GET /api/v1/services/${Deployment.uuid}/envs`,
        `PATCH /api/v1/services/${Deployment.uuid}/envs`,
        `POST /api/v1/services/${Deployment.uuid}/restart?latest=true`,
      ],
    );
    assert.deepEqual(deployment.calls[1].body, { key: CloudRelease.variable, value: Deployment.image });
    assert.equal(deployment.running, '1.4.0');
    assert.equal(result.previous, 'ghcr.io/soverius-ai/pi-kit-cloud:1.3.0@sha256:' + 'b'.repeat(64));
    assert.match(
      CloudRelease.summary(result, '1.4.0'),
      /Previous image: `ghcr\.io\/soverius-ai\/pi-kit-cloud:1\.3\.0@sha256:b+`/,
    );
    assert(deployment.log.some((line) => line.endsWith('reports version 1.3.0, ready.')));
  });

  it('deploys when Coolify hides the current value from the token', async () => {
    deployment.variables.push({ key: CloudRelease.variable });
    const result = await deployment.release().deploy();
    assert.equal(result.previous, undefined);
    assert.match(CloudRelease.summary(result, '1.4.0'), /not revealed/);
  });

  it('deploys with a token that may not list variables', async () => {
    deployment.variables.push({ key: CloudRelease.variable, value: 'old' });
    deployment.refused = ['GET /envs'];
    const result = await deployment.release().deploy();
    assert.equal(result.previous, undefined);
    assert.equal(deployment.running, '1.4.0');
  });

  it('stops when the token may not change variables', async () => {
    deployment.variables.push({ key: CloudRelease.variable, value: 'old' });
    deployment.refused = ['PATCH /envs'];
    await assert.rejects(deployment.release().deploy(), /Coolify answered PATCH \/envs with HTTP 403/);
    assert.equal(deployment.calls.length, 2);
    assert.equal(deployment.running, '1.3.0');
  });

  it('creates the image variable when the service does not have it yet', async () => {
    const result = await deployment.release().deploy();
    assert.deepEqual(
      deployment.calls.map(({ method, url }) => `${method} ${url}`),
      [
        `GET /api/v1/services/${Deployment.uuid}/envs`,
        `PATCH /api/v1/services/${Deployment.uuid}/envs`,
        `POST /api/v1/services/${Deployment.uuid}/envs`,
        `POST /api/v1/services/${Deployment.uuid}/restart?latest=true`,
      ],
    );
    assert.equal(result.previous, undefined);
    assert.equal(deployment.running, '1.4.0');
  });

  it('applies the compose file and the forwarded settings before the image, then restarts', async () => {
    deployment.variables.push({ key: CloudRelease.variable, value: 'old' });
    const compose = 'services:\n  pi-kit-cloud:\n    image: ${PI_KIT_CLOUD_IMAGE:?}\n';
    await deployment
      .release({
        compose,
        variables: {
          PI_KIT_CLOUD_DOMAIN: 'cloud.example.com',
          PI_KIT_REMOTE_PRIVACY_URL: 'https://example.com/privacy',
        },
      })
      .deploy();
    assert.deepEqual(
      deployment.calls.map(({ method, url, body }) => `${method} ${url.split('/').pop()} ${body?.key ?? ''}`.trim()),
      [
        'GET envs',
        `PATCH ${Deployment.uuid}`,
        'PATCH envs PI_KIT_CLOUD_DOMAIN',
        'PATCH envs PI_KIT_REMOTE_PRIVACY_URL',
        'POST envs PI_KIT_REMOTE_PRIVACY_URL',
        `PATCH envs ${CloudRelease.variable}`,
        'POST restart?latest=true',
      ],
    );
    assert.equal(deployment.compose, compose);
    assert.equal(deployment.variables.find(({ key }) => key === 'PI_KIT_CLOUD_DOMAIN').value, 'cloud.example.com');
    assert.equal(deployment.running, '1.4.0');
  });

  it('restarts nothing when the token may not change the compose file', async () => {
    deployment.variables.push({ key: CloudRelease.variable, value: 'old' });
    deployment.refused = ['PATCH '];
    await assert.rejects(
      deployment.release({ compose: 'services: {}\n' }).deploy(),
      /Coolify answered PATCH {2}with HTTP 403/,
    );
    assert(!deployment.calls.some(({ url }) => url.includes('restart')));
    assert.equal(deployment.running, '1.3.0');
  });

  it('reads the compose file from the repository and forwards only the settings that are set', () => {
    const release = CloudRelease.fromEnvironment({
      COOLIFY_URL: 'https://coolify.example.com',
      COOLIFY_TOKEN: Deployment.token,
      COOLIFY_CLOUD_UUID: Deployment.uuid,
      PI_KIT_CLOUD_DOMAIN: 'cloud.example.com',
      PI_KIT_CLOUD_IMAGE: Deployment.image,
      PI_KIT_CLOUD_VERSION: '1.4.0',
      PI_KIT_REMOTE_TRUSTED_PROXIES: '10.0.1.5',
      PI_KIT_KEYCLOAK_GOOGLE_CLIENT_SECRET: 'google-secret',
      PI_KIT_KEYCLOAK_SMTP_PASSWORD: 'smtp-secret',
      PI_KIT_REMOTE_PRIVACY_URL: '',
      PI_KIT_CLOUD_COMPOSE: fileURLToPath(new URL('../remote/compose.coolify.yaml', import.meta.url)),
    });
    assert.match(release.compose, /pull_policy: \$\{PI_KIT_CLOUD_PULL_POLICY:-missing\}/);
    assert.deepEqual(release.variables, {
      PI_KIT_CLOUD_DOMAIN: 'cloud.example.com',
      PI_KIT_REMOTE_TRUSTED_PROXIES: '10.0.1.5',
      PI_KIT_KEYCLOAK_GOOGLE_CLIENT_SECRET: 'google-secret',
      PI_KIT_KEYCLOAK_SMTP_PASSWORD: 'smtp-secret',
    });
  });

  it('gives Keycloak its vault from the forwarded secrets', () => {
    const compose = readFileSync(new URL('../remote/compose.coolify.yaml', import.meta.url), 'utf8');
    assert.match(compose, /KC_VAULT: file/);
    assert.match(compose, /KC_VAULT_DIR: \/opt\/keycloak\/data\/vault/);
    for (const name of ['PI_KIT_KEYCLOAK_GOOGLE_CLIENT_SECRET', 'PI_KIT_KEYCLOAK_SMTP_PASSWORD'])
      assert.match(compose, new RegExp(`${name}: \\$\\{${name}:\\?`));
  });

  it('logs the names of forwarded secrets but never their values', async () => {
    deployment.variables.push({ key: CloudRelease.variable, value: 'old' });
    await deployment.release({ variables: { PI_KIT_KEYCLOAK_SMTP_PASSWORD: 'smtp-secret' } }).deploy();
    assert(deployment.log.includes('Set PI_KIT_KEYCLOAK_SMTP_PASSWORD.'));
    assert(!deployment.log.join('\n').includes('smtp-secret'));
  });

  it('reports a refused token without repeating it', async () => {
    const service = new CoolifyService({ url: deployment.origin, token: 'wrong-token', uuid: Deployment.uuid });
    const failure = await deployment
      .release({ service })
      .deploy()
      .catch((error) => error);
    assert.match(failure.message, /Coolify answered GET \/envs with HTTP 401/);
    assert(!failure.message.includes('wrong-token'));
    assert.equal(deployment.calls.length, 1);
  });

  it('fails when the relay keeps reporting the previous version', async () => {
    deployment.variables.push({ key: CloudRelease.variable, value: 'old' });
    deployment.pollsUntilRestart = Infinity;
    await assert.rejects(
      deployment.release({ timeout: 60 }).deploy(),
      /did not report version 1\.4\.0 in time\. Last state: version 1\.3\.0, ready\./,
    );
  });

  it('waits for readiness after the version changes', async () => {
    deployment.variables.push({ key: CloudRelease.variable, value: 'old' });
    deployment.ready = false;
    await assert.rejects(
      deployment.release({ timeout: 60 }).deploy(),
      /Last state: version 1\.4\.0, HTTP 503 on \/readyz\./,
    );
  });

  it('keeps waiting while the relay is unreachable', async () => {
    const stopped = new Deployment();
    await stopped.start();
    await stopped.stop();
    const release = deployment.release({ origin: stopped.origin, timeout: 40 });
    await assert.rejects(release.released(), /Last state: no answer \(ECONNREFUSED\)\./);
  });

  it('refuses an image that is not pinned to a digest', () => {
    assert.throws(() => deployment.release({ image: 'ghcr.io/soverius-ai/pi-kit-cloud:1.4.0' }), /must be pinned/);
  });

  it('names every missing setting', () => {
    assert.throws(
      () =>
        CloudRelease.fromEnvironment({
          COOLIFY_URL: 'https://coolify.example.com',
          PI_KIT_CLOUD_IMAGE: Deployment.image,
        }),
      /Missing Cloud release settings: COOLIFY_TOKEN, COOLIFY_CLOUD_UUID, PI_KIT_CLOUD_DOMAIN, PI_KIT_CLOUD_VERSION, PI_KIT_REMOTE_TRUSTED_PROXIES, PI_KIT_KEYCLOAK_GOOGLE_CLIENT_SECRET, PI_KIT_KEYCLOAK_SMTP_PASSWORD/,
    );
  });
});
