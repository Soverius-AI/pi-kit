import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import type { IncomingHttpHeaders } from 'node:http';
import { createServer, type Server } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { vi } from 'vitest';
import { RunnerRegistrationInput, type RunnerResult } from '@pi-kit/remote-protocol';
import { runRunner } from './index';

export type RelayReply = { status: number; body?: unknown; headers?: Record<string, string>; hold?: boolean };
export type RelayRequest = { method: string; path: string; headers: IncomingHttpHeaders; body: unknown; at: number };
export type RelayScript = RelayReply | ((request: RelayRequest) => RelayReply);
export type ShimRule = {
  program: string;
  args: string[];
  exit?: number;
  stdout?: string;
  stderr?: string;
  delayMs?: number;
  hang?: boolean;
  scratch?: Record<string, string>;
};
export type ShimCall = {
  program: string;
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  scratch?: Record<string, string>;
};
export type ShimSignal = { program: string; signal: string };
export type BackendPlan = {
  exit?: number;
  unhealthy?: number;
  status?: number;
  body?: string;
  hold?: boolean;
  ignoreTerm?: boolean;
};
export type BackendStart = {
  script: string;
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  workspace: string[];
};
export type BackendRequest = { method: string; url: string; headers: IncomingHttpHeaders; body: string };

export class JsonLines {
  static readonly hostInjected = ['__CF_USER_TEXT_ENCODING'];

  static async read<T>(file: string): Promise<T[]> {
    const text = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
    return text
      .split('\n')
      .filter((line) => line)
      .map((line) => JSON.parse(line) as T);
  }

  static childEnv(env: Record<string, string>): Record<string, string> {
    return Object.fromEntries(Object.entries(env).filter(([name]) => !JsonLines.hostInjected.includes(name)));
  }
}

export class RelayCertificate {
  private trusted: string[] | undefined;

  private constructor(
    readonly key: string,
    readonly cert: string,
  ) {}

  static async issue(): Promise<RelayCertificate> {
    const directory = await mkdtemp(join(tmpdir(), 'pikit-runner-cert-'));
    try {
      await writeFile(
        join(directory, 'cert.cnf'),
        [
          '[req]',
          'distinguished_name=dn',
          'x509_extensions=v3',
          'prompt=no',
          '[dn]',
          'CN=pi-kit runner spec relay',
          '[v3]',
          'basicConstraints=critical,CA:TRUE',
          'keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign',
          'extendedKeyUsage=serverAuth',
          'subjectAltName=IP:127.0.0.1',
          '',
        ].join('\n'),
      );
      const issued = spawnSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-days',
          '1',
          '-keyout',
          join(directory, 'key.pem'),
          '-out',
          join(directory, 'cert.pem'),
          '-config',
          join(directory, 'cert.cnf'),
        ],
        { stdio: 'ignore' },
      );
      if (issued.status !== 0) throw new Error('Could not create the relay certificate.');
      return new RelayCertificate(
        await readFile(join(directory, 'key.pem'), 'utf8'),
        await readFile(join(directory, 'cert.pem'), 'utf8'),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  trust(): void {
    this.trusted = getCACertificates('default');
    setDefaultCACertificates([...this.trusted, this.cert]);
  }

  forget(): void {
    if (this.trusted) setDefaultCACertificates(this.trusted);
    this.trusted = undefined;
  }
}

export class FakeRelay {
  static readonly prefix = '/api/remote/runners';

  readonly requests: RelayRequest[] = [];
  private readonly scripts = new Map<string, RelayScript[]>();
  private readonly arrivals: (() => void)[] = [];

  private constructor(
    private readonly server: Server,
    readonly origin: string,
  ) {}

  static async start(certificate: RelayCertificate): Promise<FakeRelay> {
    const server = createServer({ key: certificate.key, cert: certificate.cert });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('The fake relay has no port.');
    const relay = new FakeRelay(server, `https://127.0.0.1:${address.port}`);
    server.on('request', (request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        const path = request.url ?? '';
        const received = {
          method: request.method ?? '',
          path,
          headers: request.headers,
          body: text ? JSON.parse(text) : undefined,
          at: Date.now(),
        };
        relay.requests.push(received);
        const reply = relay.next(path.slice(FakeRelay.prefix.length), received);
        for (const arrived of relay.arrivals.splice(0)) arrived();
        if (reply.hold) return;
        response.writeHead(reply.status, {
          ...(reply.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...reply.headers,
        });
        response.end(reply.body === undefined ? undefined : JSON.stringify(reply.body));
      });
    });
    return relay;
  }

  static identity(request: RelayRequest): RelayReply {
    const registration = RunnerRegistrationInput.safeParse(request.body);
    if (!registration.success) return { status: 400 };
    return { status: 201, body: { id: RunnerJob.runner, credential: registration.data.credential } };
  }

  script(route: string, ...replies: RelayScript[]): this {
    this.scripts.set(route, replies);
    return this;
  }

  to(route: string): RelayRequest[] {
    return this.requests.filter((request) => request.path === FakeRelay.prefix + route);
  }

  async received(route: string, count = 1): Promise<RelayRequest[]> {
    while (this.to(route).length < count) await new Promise<void>((resolve) => this.arrivals.push(resolve));
    return this.to(route);
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private next(route: string, request: RelayRequest): RelayReply {
    const replies = this.scripts.get(route) ?? [];
    const reply = (replies.length > 1 ? replies.shift() : replies[0]) ?? { status: 204 };
    return typeof reply === 'function' ? reply(request) : reply;
  }
}

export class ProcessShims {
  static readonly programs = ['git', 'docker', 'systemctl'];
  static readonly source = [
    `#!${process.execPath}`,
    `const fs = require('node:fs');`,
    `const path = require('node:path');`,
    `class Shim {`,
    `  constructor() {`,
    `    this.home = __dirname;`,
    `    this.program = path.basename(__filename);`,
    `    this.argv = process.argv.slice(2);`,
    `    const bind = 'type=bind,source=';`,
    `    const mount = this.argv.find((value) => value.startsWith(bind));`,
    `    this.scratch = mount ? mount.slice(bind.length, mount.lastIndexOf(',target=')) : undefined;`,
    `  }`,
    `  snapshot(directory, prefix, files) {`,
    `    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {`,
    `      const name = prefix + entry.name;`,
    `      if (entry.isDirectory()) {`,
    `        files[name + '/'] = '';`,
    `        this.snapshot(path.join(directory, entry.name), name + '/', files);`,
    `      } else files[name] = fs.readFileSync(path.join(directory, entry.name), 'utf8');`,
    `    }`,
    `    return files;`,
    `  }`,
    `  finish(rule) {`,
    `    if (rule.stdout) process.stdout.write(rule.stdout);`,
    `    if (rule.stderr) process.stderr.write(rule.stderr);`,
    `    for (const [name, content] of Object.entries(rule.scratch ?? {})) {`,
    `      fs.writeFileSync(path.join(this.scratch, name + '.part'), content);`,
    `      fs.renameSync(path.join(this.scratch, name + '.part'), path.join(this.scratch, name));`,
    `    }`,
    `    process.exitCode = rule.exit ?? 0;`,
    `  }`,
    `  run() {`,
    `    const container = this.program === 'docker' && this.argv[0] === 'run' && this.scratch;`,
    `    const call = { program: this.program, argv: this.argv, cwd: process.cwd(), env: process.env };`,
    `    if (container) call.scratch = this.snapshot(this.scratch, '', {});`,
    `    const rules = JSON.parse(fs.readFileSync(path.join(this.home, 'rules.json'), 'utf8'));`,
    `    const matches = (rule) => rule.program === this.program && rule.args.every((arg) => this.argv.includes(arg));`,
    `    const rule = rules.find(matches) ?? {};`,
    `    if (rule.hang) {`,
    `      process.on('SIGTERM', () => {`,
    `        const signal = { program: this.program, signal: 'SIGTERM' };`,
    `        fs.appendFileSync(path.join(this.home, 'signals.jsonl'), JSON.stringify(signal) + '\\n');`,
    `        process.exit(143);`,
    `      });`,
    `      setTimeout(() => process.exit(9), 30000);`,
    `    }`,
    `    fs.appendFileSync(path.join(this.home, 'calls.jsonl'), JSON.stringify(call) + '\\n');`,
    `    if (!rule.hang) setTimeout(() => this.finish(rule), rule.delayMs ?? 0);`,
    `  }`,
    `}`,
    `new Shim().run();`,
    ``,
  ].join('\n');

  private readonly rules: ShimRule[] = [];

  private constructor(readonly directory: string) {}

  static async install(directory: string): Promise<ProcessShims> {
    await mkdir(directory);
    await writeFile(join(directory, 'rules.json'), '[]');
    for (const program of ProcessShims.programs)
      await writeFile(join(directory, program), ProcessShims.source, { mode: 0o755 });
    vi.stubEnv('PATH', directory);
    return new ProcessShims(directory);
  }

  async rule(rule: ShimRule): Promise<void> {
    this.rules.push(rule);
    await writeFile(join(this.directory, 'rules.json'), JSON.stringify(this.rules));
  }

  container(result: unknown, delayMs = 0): Promise<void> {
    return this.rule({
      program: 'docker',
      args: ['run'],
      delayMs,
      scratch: { 'result.json': typeof result === 'string' ? result : JSON.stringify(result) },
    });
  }

  async calls(program: string): Promise<ShimCall[]> {
    const calls = await JsonLines.read<ShimCall>(join(this.directory, 'calls.jsonl'));
    return calls
      .filter((call) => call.program === program)
      .map((call) => ({ ...call, env: JsonLines.childEnv(call.env) }));
  }

  async commands(program: string): Promise<string[][]> {
    return (await this.calls(program)).map((call) => call.argv);
  }

  signals(): Promise<ShimSignal[]> {
    return JsonLines.read<ShimSignal>(join(this.directory, 'signals.jsonl'));
  }
}

export class FakeBackend {
  static readonly source = [
    `const fs = require('node:fs');`,
    `const http = require('node:http');`,
    `const path = require('node:path');`,
    `const plan = JSON.parse(fs.readFileSync(path.join(__dirname, 'plan.json'), 'utf8'));`,
    `const start = {`,
    `  script: process.argv[1],`,
    `  argv: process.argv.slice(2),`,
    `  cwd: process.cwd(),`,
    `  env: process.env,`,
    `  workspace: fs.readdirSync(path.join(process.cwd(), '..')).sort(),`,
    `};`,
    `fs.writeFileSync(path.join(__dirname, 'started.json'), JSON.stringify(start));`,
    `if (plan.exit !== undefined) process.exit(plan.exit);`,
    `process.on('SIGTERM', () => {`,
    `  fs.appendFileSync(path.join(__dirname, 'signals.jsonl'), JSON.stringify('SIGTERM') + '\\n');`,
    `  if (!plan.ignoreTerm) process.exit(0);`,
    `});`,
    `setTimeout(() => process.exit(9), 30000);`,
    `let probes = 0;`,
    `const server = http.createServer((request, response) => {`,
    `  const chunks = [];`,
    `  request.on('data', (chunk) => chunks.push(chunk));`,
    `  request.on('end', () => {`,
    `    const entry = {`,
    `      method: request.method,`,
    `      url: request.url,`,
    `      headers: request.headers,`,
    `      body: Buffer.concat(chunks).toString(),`,
    `    };`,
    `    fs.appendFileSync(path.join(__dirname, 'requests.jsonl'), JSON.stringify(entry) + '\\n');`,
    `    if (request.url === '/api/health') {`,
    `      probes += 1;`,
    `      response.writeHead(probes > (plan.unhealthy ?? 0) ? 200 : 503).end();`,
    `      return;`,
    `    }`,
    `    if (plan.hold) return;`,
    `    response.writeHead(plan.status ?? 200, { 'Content-Type': 'application/json' }).end(plan.body ?? '');`,
    `  });`,
    `});`,
    `server.listen(Number(process.env.PI_KIT_PORT), '127.0.0.1');`,
    ``,
  ].join('\n');

  readonly script: string;

  private constructor(private readonly directory: string) {
    this.script = join(directory, 'backend.cjs');
  }

  static async install(directory: string, plan: BackendPlan = {}): Promise<FakeBackend> {
    await mkdir(directory);
    const backend = new FakeBackend(directory);
    await writeFile(backend.script, FakeBackend.source);
    await writeFile(join(directory, 'plan.json'), JSON.stringify(plan));
    return backend;
  }

  async started(): Promise<BackendStart | undefined> {
    const [start] = await JsonLines.read<BackendStart>(join(this.directory, 'started.json'));
    return start && { ...start, env: JsonLines.childEnv(start.env) };
  }

  requests(): Promise<BackendRequest[]> {
    return JsonLines.read<BackendRequest>(join(this.directory, 'requests.jsonl'));
  }

  async to(url: string): Promise<BackendRequest[]> {
    return (await this.requests()).filter((request) => request.url === url);
  }

  received(url: string): Promise<BackendRequest> {
    return vi.waitFor(
      async () => {
        const [request] = await this.to(url);
        if (!request) throw new Error(`The fake backend has not received ${url}.`);
        return request;
      },
      { timeout: 10000, interval: 20 },
    );
  }

  signals(): Promise<string[]> {
    return JsonLines.read<string>(join(this.directory, 'signals.jsonl'));
  }
}

export class HostProcess {
  private readonly restores: (() => void)[] = [];
  private readonly listeners = {
    SIGINT: process.rawListeners('SIGINT'),
    SIGTERM: process.rawListeners('SIGTERM'),
  };

  platform(value: NodeJS.Platform): void {
    this.define(process, 'platform', value);
  }

  electron(version: string): void {
    this.define(process.versions, 'electron', version);
  }

  stdin(stream: Readable, tty: boolean): void {
    this.define(process, 'stdin', Object.assign(stream, { isTTY: tty }));
  }

  handlers(signal: 'SIGINT' | 'SIGTERM') {
    return process.rawListeners(signal).filter((listener) => !this.listeners[signal].includes(listener));
  }

  deliver(signal: 'SIGINT' | 'SIGTERM'): void {
    for (const handler of this.handlers(signal)) handler.call(process, signal);
  }

  restore(): void {
    for (const restore of this.restores.splice(0).reverse()) restore();
  }

  private define(target: object, key: string, value: unknown): void {
    const original = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, enumerable: true, value });
    this.restores.push(() => {
      if (original) Object.defineProperty(target, key, original);
      else Reflect.deleteProperty(target, key);
    });
  }
}

export class RunnerJob {
  static readonly id = '5b1c2a44-9d0e-4c6f-8a31-7e2f0d9b6c15';
  static readonly runner = '0b0f6a0e-6f0c-4e55-9a57-2f1d0c9f3a11';
  static readonly pool = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  static readonly credential = 'c'.repeat(43);
  static readonly grant = 'g'.repeat(43);
  static readonly secret = 'sk-live-model-key';
  static readonly work = {
    repository: 'https://github.com/acme/widgets',
    commit: 'a'.repeat(40),
    branch: 'pi/fix-widget',
    title: 'Fix the widget',
    instruction: 'Make the widget pass its checks.',
    requiredSkills: ['review'],
    keys: { anthropic: RunnerJob.secret },
  };
  static readonly result: RunnerResult = {
    status: 'succeeded',
    report: 'The widget passes its checks.',
    diff: 'diff --git a/widget.ts b/widget.ts\n',
    check: 'passed',
    logs: ['pnpm test'],
  };

  static claim(heartbeatMs = 60000, attempt = 3) {
    return { id: RunnerJob.id, attempt, heartbeatMs, work: RunnerJob.work };
  }

  static sized(bytes: number): RunnerResult {
    const empty = Buffer.byteLength(JSON.stringify({ ...RunnerJob.result, diff: '' }));
    const quotes = Math.floor((bytes - empty) / 2);
    return { ...RunnerJob.result, diff: '"'.repeat(quotes) + 'a'.repeat(bytes - empty - quotes * 2) };
  }
}

export class RunnerSandbox {
  static readonly variables = [
    'PI_KIT_RUNNER_BACKEND',
    'PI_KIT_RUNNER_PROVIDER',
    'PI_KIT_RUNNER_DEBUG',
    'PI_KIT_RUNNER_AGENT_CONFIG',
    'PI_KIT_RUNNER_GIT_TOKEN_FILE',
    'PI_KIT_RUNNER_GIT_TOKEN_REPOSITORY',
    'PI_KIT_RUNNER_EXECUTOR_IMAGE',
    'PI_KIT_RUNNER_EXECUTOR_NETWORK',
    'PI_KIT_RUNNER_EXECUTOR_VOLUME',
    'PI_KIT_RUNNER_EXECUTOR_SCRATCH_VOLUME',
    'NODE_EXTRA_CA_CERTS',
    'GIT_SSL_CAINFO',
    'SSL_CERT_FILE',
    'SystemRoot',
    'XDG_CONFIG_HOME',
  ];
  static readonly defaults = {
    backend: '/opt/pi-kit/backend/main.js',
    command: ['/opt/pi-kit/node', '/opt/pi-kit/cli.js'],
  };

  readonly config: string;
  readonly tmp: string;

  private constructor(
    readonly root: string,
    readonly shims: ProcessShims,
  ) {
    this.config = join(root, 'profile', 'runner.json');
    this.tmp = join(root, 'tmp');
  }

  static async create(): Promise<RunnerSandbox> {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'pikit-runner-spec-')));
    for (const name of RunnerSandbox.variables) vi.stubEnv(name, undefined);
    const sandbox = new RunnerSandbox(root, await ProcessShims.install(join(root, 'bin')));
    await mkdir(sandbox.tmp);
    vi.stubEnv('TMPDIR', sandbox.tmp);
    return sandbox;
  }

  path(...parts: string[]): string {
    return join(this.root, ...parts);
  }

  runner(...args: string[]): Promise<void> {
    return runRunner([...args, '--config', this.config], RunnerSandbox.defaults);
  }

  async grant(token: string = RunnerJob.grant): Promise<string> {
    const file = this.path('grant.txt');
    await writeFile(file, ` ${token}\n`);
    return file;
  }

  async enrolled(origin: string): Promise<void> {
    await mkdir(join(this.root, 'profile'));
    await writeFile(this.config, JSON.stringify({ origin, id: RunnerJob.runner, credential: RunnerJob.credential }));
  }

  async remove(): Promise<void> {
    vi.unstubAllEnvs();
    await rm(this.root, { recursive: true, force: true });
  }
}
