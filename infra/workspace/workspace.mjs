#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const profile = '/var/lib/pi-kit';
const projects = join(profile, 'projects');
const tokenPath = '/run/pi-kit/backend-token';
const connectorKeyPath = '/run/secrets/connector_key';
const relayState = '/run/pi-kit/relay';
const port = '4300';
const exec = promisify(execFile);

class WorkspaceProcess {
  constructor(name, script, args, env) {
    this.child = spawn(process.execPath, [script, ...args], { cwd: projects, env, stdio: 'inherit' });
    this.exit = new Promise((done) => {
      this.child.once('error', (error) => done(`${name} could not start: ${error.message}`));
      this.child.once('exit', (code, signal) => done(`${name} exited (${signal ?? code}).`));
    });
  }

  stop() {
    this.child.kill('SIGTERM');
  }
}

class Workspace {
  static async serve() {
    const control = process.env.PI_KIT_WORKSPACE_CONTROL ?? '0';
    if (control !== '0' && control !== '1') throw new Error('PI_KIT_WORKSPACE_CONTROL must be 0 or 1.');
    const connectorKey = (await readFile(connectorKeyPath, 'utf8')).trim();
    if (!/^[\w-]{43}$/.test(connectorKey)) throw new Error('Invalid Cloud connector key.');

    const env = {
      ...process.env,
      HOME: join(profile, 'home'),
      NODE_ENV: 'production',
      PI_CODING_AGENT_DIR: join(profile, 'agent'),
      PI_KIT_CWD: projects,
      PI_KIT_DATA_DIR: join(profile, 'data'),
      PI_KIT_MANAGED_REMOTE: '1',
      PI_KIT_WORKSPACE: '1',
      PI_KIT_WORKSPACE_CONNECTION_FILE: relayState,
      PI_KIT_PORT: port,
      PI_KIT_REMOTE_CONNECTOR_KEY: connectorKey,
      PI_KIT_TOKEN: randomBytes(32).toString('base64url'),
    };
    await Promise.all(
      [env.HOME, env.PI_CODING_AGENT_DIR, env.PI_KIT_CWD, env.PI_KIT_DATA_DIR].map((dir) =>
        mkdir(dir, { recursive: true, mode: 0o700 }),
      ),
    );
    await writeFile(tokenPath, env.PI_KIT_TOKEN, { mode: 0o600 });

    const shutdown = new AbortController();
    const stop = new Promise((done) => {
      process.once('SIGINT', () => done());
      process.once('SIGTERM', () => done());
    });
    const backend = new WorkspaceProcess('Backend', '/app/backend/main.js', [], env);
    const connector = Workspace.keepConnector(env, control === '1', shutdown.signal).catch((error) => error.message);
    const failure = await Promise.race([stop, backend.exit, connector]);
    shutdown.abort();
    backend.stop();
    if (failure) console.error(failure);
    await Promise.all([backend.exit, connector]);
    process.exitCode = failure ? 1 : 0;
  }

  static async keepConnector(env, control, signal) {
    let backoff = 1000;
    while (!signal.aborted) {
      await writeFile(relayState, 'disconnected');
      if (signal.aborted) return;
      const start = Date.now();
      const connector = new WorkspaceProcess(
        'Cloud connector',
        '/app/remote-connector/main.cjs',
        control ? ['--control'] : [],
        env,
      );
      const stop = () => connector.stop();
      signal.addEventListener('abort', stop, { once: true });
      const failure = await connector.exit;
      signal.removeEventListener('abort', stop);
      if (signal.aborted) return;
      await writeFile(relayState, 'disconnected');
      if (Date.now() - start > 30_000) backoff = 1000;
      console.error(`${failure} Restarting the connector in ${backoff / 1000}s.`);
      await delay(backoff, undefined, { signal }).catch(() => undefined);
      backoff = Math.min(backoff * 2, 30_000);
    }
  }

  static async backend(path, body, method = body === undefined ? 'GET' : 'POST', headers = {}) {
    const token = await readFile(tokenPath, 'utf8');
    const response = await fetch(`http://127.0.0.1:${port}/api/${path}`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers },
      method,
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) throw new Error(`The workspace backend returned HTTP ${response.status}.`);
    return response;
  }

  static async prepare(project, repository) {
    const allowed = (process.env.PI_KIT_WORKSPACE_PROJECTS ?? 'project').split(',').map((name) => name.trim());
    if (!project || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(project) || !allowed.includes(project))
      throw new Error('Choose a project name included in PI_KIT_WORKSPACE_PROJECTS.');
    const url = URL.parse(repository ?? '');
    if (url?.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
      throw new Error('Use an HTTPS Git repository URL without embedded credentials.');
    const destination = join(projects, project);
    if (
      await stat(destination).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      })
    )
      throw new Error('This project already exists. Update the checkout in place.');
    const staging = await mkdtemp(join(projects, '.checkout-'));
    try {
      await exec('git', ['clone', '--', url.href, staging], {
        env: { ...process.env, HOME: join(profile, 'home'), GIT_TERMINAL_PROMPT: '0' },
        timeout: 120_000,
      });
      await rename(staging, destination);
      console.info(`Prepared ${project}. Cloud can now check the project.`);
    } catch {
      throw new Error('Git checkout failed. Check the URL and host credentials, or mount a prepared checkout.');
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  static async session(project = '.', title = 'Workspace session') {
    const cwd = await realpath(resolve(projects, project));
    const inside = relative(projects, cwd);
    if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside) || !(await stat(cwd)).isDirectory()) {
      throw new Error('Choose a directory inside the workspace projects folder.');
    }
    const response = await Workspace.backend('threads', { cwd, title });
    const thread = await response.json();
    console.info(thread.id);
  }
}

process.umask(0o077);
try {
  switch (process.argv[2]) {
    case 'serve':
      await Workspace.serve();
      break;
    case 'health':
      await Workspace.backend('health');
      break;
    case 'status': {
      await Workspace.backend('health');
      const state = await readFile(relayState, 'utf8').catch(() => 'disconnected');
      console.info(
        state === 'connected'
          ? 'Backend is healthy. Cloud connector is connected.'
          : 'Backend is healthy. Cloud is disconnected. Check the relay URL, certificate and enrollment key.',
      );
      break;
    }
    case 'prepare':
      await Workspace.prepare(process.argv[3], process.argv[4]);
      break;
    case 'model': {
      const [provider, modelId] = process.argv.slice(3);
      if (!provider || !modelId) throw new Error('Usage: pi-kit-workspace model PROVIDER MODEL');
      await Workspace.backend('pi-settings', { defaultModel: { provider, modelId } }, 'PATCH');
      console.info('Default model saved. Check it in Cloud.');
      break;
    }
    case 'trust': {
      const key = (await readFile(connectorKeyPath, 'utf8')).trim();
      await Workspace.backend('internal/cloud/workspace/trust', { project: process.argv[3] }, 'POST', {
        'x-pi-kit-connector': key,
      });
      console.info('Project trusted.');
      break;
    }
    case 'session':
      await Workspace.session(process.argv[3], process.argv[4]);
      break;
    default:
      throw new Error(
        'Usage: pi-kit-workspace serve | health | status | prepare PROJECT REPOSITORY | model PROVIDER MODEL | trust PROJECT | session [project directory] [title]',
      );
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
