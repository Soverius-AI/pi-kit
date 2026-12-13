import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { Poll } from './poll.mjs';
import { Processes } from './processes.mjs';

export class BackendFixture {
  log = '';

  constructor(root, profile) {
    this.root = root;
    this.api = `http://127.0.0.1:${profile.PI_KIT_PORT}/api`;
    this.token = profile.PI_KIT_TOKEN;
    this.start(profile);
  }

  request = (path, options = {}) =>
    fetch(this.api + path, {
      ...options,
      headers: { Authorization: `Bearer ${this.token}`, ...options.headers },
      signal: AbortSignal.timeout(5000),
    });

  start(profile, desktopLink) {
    this.child = spawn(process.execPath, ['dist/apps/backend/main.js'], {
      cwd: this.root,
      env: { ...process.env, ...profile, NODE_ENV: 'production', ...(desktopLink && { PI_KIT_DESKTOP: '1' }) },
      stdio: ['ignore', 'pipe', 'pipe', ...(desktopLink ? ['ipc'] : [])],
    });
    // A linked desktop receives its enrollment from the service host over IPC.
    if (desktopLink) {
      this.child.on('message', ({ type, id }) => {
        if (id)
          this.child.send({ type: 'desktop-answer', id, result: type === 'cloud-link' ? desktopLink : undefined });
      });
    }
    for (const stream of [this.child.stdout, this.child.stderr]) {
      stream.on('data', (data) => {
        this.log = (this.log + data).slice(-6000);
      });
    }
  }

  stop() {
    return Processes.stop(this.child);
  }

  async restart(profile, desktopLink) {
    await this.stop();
    this.start(profile, desktopLink);
  }

  send(path, method, body) {
    return this.request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async ready(description) {
    try {
      await Poll.until(description, async () => (await this.request('/health')).ok);
    } catch (error) {
      console.error(this.log);
      throw error;
    }
  }

  async createThread(cwd, title) {
    const created = await this.send('/threads', 'POST', { cwd, title });
    assert.equal(created.status, 201);
    return created.json();
  }

  async trustOnce(cwd) {
    const trust = await this.send('/workspaces/' + encodeURIComponent(cwd) + '/trust', 'POST', { decision: 'once' });
    assert.equal(trust.status, 200);
    assert.equal((await trust.json()).status, 'trusted');
  }
}
