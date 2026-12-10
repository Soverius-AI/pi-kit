import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { MobileDevicesHost, type MobileDeviceFrame } from '../dist/host.js';

class FakeRuntime {
  readonly root = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-devices-host-'));
  readonly runtime = path.join(this.root, 'runtime');
  readonly dataDir = path.join(this.root, 'data');
  readonly journalFile = path.join(this.root, 'journal.log');
  readonly log: string[] = [];

  constructor(withRelay = true) {
    const fixtures = path.resolve(import.meta.dirname, '../tests/fixtures/fake-runtime');
    const modules = path.join(this.runtime, 'node_modules');
    fs.mkdirSync(path.join(modules, 'ws'), { recursive: true });
    fs.writeFileSync(path.join(this.runtime, 'package.json'), '{"private":true,"type":"module"}');
    fs.writeFileSync(path.join(modules, 'ws', 'package.json'), '{"name":"ws","main":"index.js"}');
    fs.copyFileSync(path.join(fixtures, 'ws.cjs'), path.join(modules, 'ws', 'index.js'));
    if (!withRelay) return;
    const relay = path.join(modules, '@tapflowio', 'relay');
    fs.mkdirSync(path.join(relay, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(relay, 'package.json'), '{"name":"@tapflowio/relay","type":"module"}');
    fs.copyFileSync(path.join(fixtures, 'relay.mjs'), path.join(relay, 'dist', 'index.js'));
  }

  host(): MobileDevicesHost {
    return new MobileDevicesHost({
      runtime: this.runtime,
      dataDir: this.dataDir,
      platforms: [],
      env: { ...process.env, FAKE_RELAY_JOURNAL: this.journalFile },
      startTimeoutMs: 20_000,
      log: (line) => this.log.push(line),
    });
  }

  journal(): string[] {
    return fs.existsSync(this.journalFile) ? fs.readFileSync(this.journalFile, 'utf8').trim().split('\n') : [];
  }

  port(): number {
    const line = this.journal().find((entry) => entry.startsWith('listening '));
    return Number(/:(\d+) /.exec(line ?? '')?.[1]);
  }

  dispose(): void {
    fs.rmSync(this.root, { recursive: true, force: true });
  }
}

class Probe {
  static request(port: number, headers: http.OutgoingHttpHeaders): Promise<number | string> {
    return new Promise((resolve) => {
      const request = http.get(
        { host: '127.0.0.1', port, path: '/api/v1/sessions/session-a/screenshot?format=png', headers },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      request.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
    });
  }

  static async until(check: () => boolean, what: string): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`timed out waiting for ${what}`);
  }
}

test('the host drives devices through the sidecar and cleans up only what it started', async (context) => {
  const fake = new FakeRuntime();
  const host = fake.host();
  context.after(async () => {
    await host.stop();
    fake.dispose();
  });
  const exits: string[] = [];
  host.onExit((reason) => exits.push(reason));
  assert.equal(host.running, false);
  await assert.rejects(host.list(), { code: 'unavailable' });
  await host.start();
  await host.start();
  assert.equal(host.running, true);

  assert.deepEqual(await host.list(), [
    { id: 'DEVICE-A', platform: 'ios', name: 'iPhone Fake', status: 'shutdown', osVersion: '27.0' },
    { id: 'DEVICE-B', platform: 'android', name: 'Pixel Fake', status: 'booted' },
    { id: 'DEVICE-C', platform: 'ios', name: 'Broken Fake', status: 'booted' },
  ]);

  const stream = await host.watch('DEVICE-A');
  const frames: MobileDeviceFrame[] = [];
  stream.view((frame) => frames.push(frame));
  await Probe.until(() => frames.length >= 3, 'the first frames');
  assert.deepEqual(
    frames.slice(0, 3).map((frame) => [frame.sequence, frame.codec, frame.keyframe, [...frame.data]]),
    [
      [1, 'h264', true, [0, 0, 0, 1, 0x27]],
      [2, 'h264', false, [0, 0, 0, 1, 0x21]],
      [3, 'h264', false, [0, 0, 0, 1, 0x22]],
    ],
  );
  assert.deepEqual(await host.boot('DEVICE-A'), { cold: true });
  assert.deepEqual(await host.boot('DEVICE-B'), { cold: false });
  await assert.rejects(host.boot('DEVICE-C'), { code: 'failed', message: 'boot failed on purpose' });
  await assert.rejects(host.boot('DEVICE-X'), { code: 'not-found' });
  await assert.rejects(host.input('DEVICE-X', [{ kind: 'button', name: 'home' }]), { code: 'unavailable' });

  await host.input('DEVICE-A', [
    { kind: 'touch', phase: 'start', x: 0.25, y: 0.5 },
    { kind: 'touch', phase: 'move', x: 0.5, y: 2 },
    { kind: 'touch', phase: 'end', x: 0.5, y: 0.75 },
    { kind: 'text', text: 'hello' },
    { kind: 'key', code: 'Enter', modifiers: ['shift', 'meta'] },
    { kind: 'button', name: 'home' },
  ]);
  await assert.rejects(host.input('DEVICE-A', [{ kind: 'text', text: 'refuse' }]), {
    code: 'refused',
    message: 'input channel not ready',
  });
  await assert.rejects(host.input('DEVICE-A', [{ kind: 'button', name: 'refuse' }]), {
    code: 'refused',
    message: 'The button press was refused by the device. (channel-unavailable)',
  });
  await assert.rejects(host.input('DEVICE-A', [{ kind: 'touch', phase: 'start', x: Number.NaN, y: 0 }]), {
    code: 'invalid',
  });
  const paced = Date.now();
  await host.input('DEVICE-B', [
    { kind: 'touch', phase: 'start', x: 0, y: 0 },
    { kind: 'touch', phase: 'move', x: 0.1, y: 0.1, afterMs: 40 },
    { kind: 'touch', phase: 'move', x: 0.2, y: 0.2, afterMs: 40 },
    { kind: 'touch', phase: 'end', x: 0.2, y: 0.2, afterMs: 5000 },
  ]);
  const elapsed = Date.now() - paced;
  assert.ok(elapsed >= 300 && elapsed < 2500, `paced input took ${elapsed}ms`);
  await Probe.until(() => frames.length >= 9, 'the frames that follow input');

  const screenshot = await host.screenshot('DEVICE-A');
  assert.equal(screenshot.mime, 'image/png');
  assert.deepEqual([...screenshot.data], [0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  await host.screenshot('DEVICE-A', 'jpeg');

  const port = fake.port();
  assert.equal(await Probe.request(port, {}), 401);
  assert.equal(await Probe.request(port, { origin: 'http://localhost:5173' }), 'ECONNRESET');

  const ended: string[] = [];
  const second = await host.watch('DEVICE-B');
  second.onEnd((reason) => ended.push(reason));
  await host.release('DEVICE-B');
  assert.deepEqual(ended, ['released']);

  await host.stop();
  assert.equal(host.running, false);
  assert.equal(stream.closed, true);
  assert.equal(exits.length, 1);
  await assert.rejects(host.list(), { code: 'unavailable' });

  const journal = fake.journal();
  assert.match(journal[1] ?? '', /^listening 127\.0\.0\.1:\d+ idle=2147483647 screenshot=30000$/);
  assert.deepEqual(
    journal.filter((line) => !line.startsWith('listening ')),
    [
      'db data-dir',
      'token-scope view',
      'join session-a as dashboard',
      'boot DEVICE-A h264=true extras=',
      'join session-b as dashboard',
      'boot DEVICE-B h264=true extras=',
      'join session-c as dashboard',
      'input:touch:start 0.25,0.5',
      'input:touch:move 0.5,1',
      'input:touch:end {"x":0.5,"y":0.75}',
      'input:type {"text":"hello"}',
      'input:key {"code":"Enter","modifiers":10}',
      'input:button {"name":"home"}',
      'input:type {"text":"refuse"}',
      'input:button {"name":"refuse"}',
      'input:touch:start 0,0',
      'input:touch:move 0.1,0.1',
      'input:touch:move 0.2,0.2',
      'input:touch:end {"x":0.2,"y":0.2}',
      'screenshot session-a png',
      'screenshot session-a jpeg',
      'leave session-b',
      'shutdown DEVICE-A',
      'relay-stopped',
      'db-closed',
    ],
  );
});

test('a host can be started again after it stopped', async (context) => {
  const fake = new FakeRuntime();
  const host = fake.host();
  context.after(async () => {
    await host.stop();
    fake.dispose();
  });
  await host.start();
  await host.stop();
  await host.start();
  assert.equal((await host.list()).length, 3);
  await host.stop();
  assert.equal(fake.journal().filter((line) => line === 'relay-stopped').length, 2);
});

test('a runtime without the relay fails to start with the reason', async (context) => {
  const fake = new FakeRuntime(false);
  const host = fake.host();
  context.after(async () => {
    await host.stop();
    fake.dispose();
  });
  await assert.rejects(host.start(), { code: 'failed', message: /does not include @tapflowio\/relay/ });
  assert.equal(host.running, false);
});

test('a device that folds reports its postures and takes one', async (context) => {
  const fake = new FakeRuntime();
  const host = fake.host();
  context.after(async () => {
    await host.stop();
    fake.dispose();
  });
  await host.start();
  assert.deepEqual(host.postures('DEVICE-B'), { postures: [], current: null, rotation: 0, angle: null });
  const stream = await host.watch('DEVICE-B');
  const reported: (string | null)[] = [];
  stream.onPostures((postures) => reported.push(postures.current));
  await Probe.until(() => host.postures('DEVICE-B').current === 'open', 'the postures of the device');
  assert.deepEqual(host.postures('DEVICE-B').postures, [
    { id: 'closed', label: 'Folded' },
    { id: 'open', label: 'Unfolded' },
    { id: 'stuck', label: 'stuck' },
  ]);

  await host.input('DEVICE-B', [{ kind: 'posture', id: 'open' }]);
  await host.input('DEVICE-B', [{ kind: 'posture', id: 'closed' }]);
  assert.equal(host.postures('DEVICE-B').current, 'closed');
  assert.equal(reported.at(-1), 'closed');
  await assert.rejects(host.input('DEVICE-B', [{ kind: 'posture', id: 'stuck' }]), {
    code: 'refused',
    message: 'The device did not take the posture stuck.',
  });
  await assert.rejects(host.input('DEVICE-B', [{ kind: 'posture', id: 'flat' }]), {
    code: 'invalid',
    message: 'This device has no posture flat. It has closed, open, stuck.',
  });

  await host.boot('DEVICE-A');
  assert.deepEqual(host.postures('DEVICE-A'), { postures: [], current: null, rotation: 0, angle: null });
  await assert.rejects(host.input('DEVICE-A', [{ kind: 'posture', id: 'closed' }]), {
    code: 'refused',
    message: 'This device does not fold.',
  });

  await host.input('DEVICE-A', [{ kind: 'button', name: 'turn' }]);
  await Probe.until(() => host.postures('DEVICE-A').rotation === 90, 'the turn of the screen');
  await host.input('DEVICE-A', [
    { kind: 'touch', phase: 'start', x: 0.25, y: 0.1 },
    { kind: 'touch', phase: 'end', x: 1, y: 0.5 },
  ]);
  await host.input('DEVICE-B', [{ kind: 'button', name: 'turn' }]);
  await host.input('DEVICE-B', [{ kind: 'touch', phase: 'start', x: 0.25, y: 0.1 }]);
  assert.equal(host.postures('DEVICE-B').rotation, 0);

  await host.input('DEVICE-A', [{ kind: 'rotate', direction: 'counterclockwise' }]);
  await Probe.until(() => host.postures('DEVICE-A').rotation === 270, 'the counterclockwise turn of the device');
  assert.ok(fake.journal().includes('input:rotate counterclockwise'));

  stream.onStarved?.();
  await Probe.until(() => fake.journal().includes('keyframe session-b'), 'the keyframe request');

  const starting = host.watch('DEVICE-A');
  const releasing = host.release('DEVICE-A');
  await assert.rejects(starting, { code: 'unavailable', message: 'The device was released while it started.' });
  await releasing;
  assert.equal((await host.watch('DEVICE-A')).closed, false);

  await host.stop();
  assert.deepEqual(
    fake.journal().filter((line) => line.startsWith('input:posture') || line.startsWith('input:touch')),
    [
      'input:posture closed',
      'input:posture stuck',
      'input:touch:start 0.1,0.75',
      'input:touch:end {"x":0.5,"y":0}',
      'input:touch:start 0.25,0.1',
      'input:touch:cancel',
    ],
  );
});

test('a device still being released is shut down before the host stops', async (context) => {
  const fake = new FakeRuntime();
  const host = fake.host();
  context.after(async () => {
    await host.stop();
    fake.dispose();
  });
  await host.start();
  assert.deepEqual(await host.boot('DEVICE-A'), { cold: true });
  const releasing = host.release('DEVICE-A').catch(() => undefined);
  await host.stop();
  await releasing;
  const journal = fake.journal();
  assert.ok(journal.includes('shutdown DEVICE-A'), journal.join('\n'));
  assert.ok(journal.indexOf('shutdown DEVICE-A') < journal.indexOf('relay-stopped'));
});

test('a device hands over the picture of its body and where the screen sits in it', async (context) => {
  const fake = new FakeRuntime();
  const host = fake.host();
  context.after(async () => {
    await host.stop();
    fake.dispose();
  });
  await host.start();
  const stream = await host.watch('DEVICE-A');
  await host.boot('DEVICE-A');
  const seen: string[] = [];
  stream.onBezel((bezel) => seen.push(bezel.image));
  assert.deepEqual([stream.bezel], [undefined]);
  await host.input('DEVICE-A', [{ kind: 'button', name: 'frame' }]);
  await Probe.until(() => stream.bezel !== undefined, 'the body of the device');
  assert.deepEqual(stream.bezel, {
    image: 'iVBORw0KGgoBODY',
    width: 1040,
    height: 1424,
    screen: { x: 52, y: 40, width: 932, height: 1356 },
    radii: [16, 118, 118, 16],
    basis: 1856,
  });
  await host.input('DEVICE-A', [{ kind: 'button', name: 'frame' }]);
  await host.input('DEVICE-A', [{ kind: 'button', name: 'torn-frame' }]);
  await host.input('DEVICE-A', [{ kind: 'button', name: 'turn' }]);
  await Probe.until(() => host.postures('DEVICE-A').rotation === 90, 'the turn of the screen');
  assert.deepEqual(seen, ['iVBORw0KGgoBODY']);
  assert.equal(stream.bezel?.image, 'iVBORw0KGgoBODY');
});
