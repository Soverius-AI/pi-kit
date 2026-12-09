import { appendFileSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { CoolifyService } from './coolify-service.mjs';

export class CloudRelease {
  static variable = 'PI_KIT_CLOUD_IMAGE';
  static reference = /^[\w./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/;
  static settings = [
    'COOLIFY_URL',
    'COOLIFY_TOKEN',
    'COOLIFY_CLOUD_UUID',
    'PI_KIT_CLOUD_DOMAIN',
    'PI_KIT_CLOUD_IMAGE',
    'PI_KIT_CLOUD_VERSION',
    'PI_KIT_REMOTE_TRUSTED_PROXIES',
    'PI_KIT_KEYCLOAK_GOOGLE_CLIENT_SECRET',
    'PI_KIT_KEYCLOAK_SMTP_PASSWORD',
  ];
  static compose = 'infra/remote/compose.coolify.yaml';
  static forwarded = [
    'PI_KIT_CLOUD_DOMAIN',
    'PI_KIT_REMOTE_TRUSTED_PROXIES',
    'PI_KIT_KEYCLOAK_GOOGLE_CLIENT_SECRET',
    'PI_KIT_KEYCLOAK_SMTP_PASSWORD',
    'PI_KIT_REMOTE_PRIVACY_URL',
    'PI_KIT_REMOTE_OIDC_ADMIN_URL',
    'PI_KIT_REMOTE_OIDC_ADMIN_CA_FILE',
    'PI_KIT_REMOTE_OIDC_REGISTRATION_ENABLED',
  ];

  constructor({
    service,
    origin,
    image,
    version,
    compose,
    variables = {},
    timeout = 600_000,
    interval = 10_000,
    log = console.log,
  }) {
    if (!CloudRelease.reference.test(image))
      throw new Error(`The image must be pinned as name:tag@sha256:digest, got '${image}'.`);
    this.service = service;
    this.origin = origin.replace(/\/+$/, '');
    this.image = image;
    this.version = version;
    this.compose = compose;
    this.variables = variables;
    this.target = `version ${version}, ready`;
    this.timeout = timeout;
    this.interval = interval;
    this.log = log;
  }

  static fromEnvironment(env) {
    const missing = CloudRelease.settings.filter((name) => !env[name]);
    if (missing.length) throw new Error(`Missing Cloud release settings: ${missing.join(', ')}`);
    return new CloudRelease({
      service: new CoolifyService({ url: env.COOLIFY_URL, token: env.COOLIFY_TOKEN, uuid: env.COOLIFY_CLOUD_UUID }),
      origin: `https://${env.PI_KIT_CLOUD_DOMAIN}`,
      image: env.PI_KIT_CLOUD_IMAGE,
      version: env.PI_KIT_CLOUD_VERSION,
      compose: readFileSync(env.PI_KIT_CLOUD_COMPOSE || CloudRelease.compose, 'utf8'),
      variables: Object.fromEntries(
        CloudRelease.forwarded.filter((name) => env[name]).map((name) => [name, env[name]]),
      ),
    });
  }

  async deploy() {
    const previous = await this.service.variable(CloudRelease.variable);
    this.log(
      previous ? `Coolify currently runs ${previous}.` : 'Coolify does not reveal the current image to this token.',
    );
    const before = await this.reported();
    this.log(`${this.origin} reports ${before} before the deployment.`);
    if (before === this.target) this.log('The relay already reports this version, so the restart cannot be observed.');
    if (this.compose) {
      await this.service.setCompose(this.compose);
      this.log(`Applied ${CloudRelease.compose} to the Coolify service.`);
    }
    for (const [key, value] of Object.entries(this.variables)) {
      await this.service.setVariable(key, value);
      this.log(`Set ${key}.`);
    }
    await this.service.setVariable(CloudRelease.variable, this.image);
    this.log(`Set ${CloudRelease.variable} to ${this.image}.`);
    this.log(`Coolify: ${await this.service.restart()}`);
    await this.released();
    this.log(`${this.origin} reports version ${this.version} and is ready.`);
    return { image: this.image, previous };
  }

  async released() {
    const deadline = Date.now() + this.timeout;
    let seen;
    for (;;) {
      const state = await this.reported();
      if (state !== seen) this.log(`${this.origin} reports ${state}.`);
      seen = state;
      if (state === this.target) return;
      if (Date.now() >= deadline) {
        throw new Error(`${this.origin} did not report version ${this.version} in time. Last state: ${state}.`);
      }
      await delay(this.interval);
    }
  }

  async reported() {
    try {
      const health = await fetch(`${this.origin}/healthz`, { signal: AbortSignal.timeout(10_000) });
      if (!health.ok) return `HTTP ${health.status} on /healthz`;
      const { version } = await health.json();
      const ready = await fetch(`${this.origin}/readyz`, { signal: AbortSignal.timeout(10_000) });
      return `${version ? `version ${version}` : 'no version'}, ${ready.ok ? 'ready' : `HTTP ${ready.status} on /readyz`}`;
    } catch (error) {
      return `no answer (${error.cause?.code ?? error.name})`;
    }
  }

  static summary({ image, previous }, version) {
    return [
      `### pi-kit Cloud ${version} deployed`,
      '',
      `- Image: \`${image}\``,
      `- Previous image: ${previous ? `\`${previous}\`` : 'not revealed by Coolify to this token'}`,
      '',
    ].join('\n');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const release = CloudRelease.fromEnvironment(process.env);
    const result = await release.deploy();
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, CloudRelease.summary(result, release.version));
    }
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
