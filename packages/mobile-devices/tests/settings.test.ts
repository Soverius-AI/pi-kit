import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MobileDevicesSettings } from '../lib/settings.js';

test('mobile devices are off until switched on, and sharing needs them on', (context) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-devices-settings-'));
  context.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'agent', 'mobile-devices.json');
  const settings = new MobileDevicesSettings(file);
  assert.deepEqual(settings.read(), { enabled: false, shareWithPeers: false });
  assert.deepEqual(settings.write({ shareWithPeers: true }), { enabled: false, shareWithPeers: false });
  assert.deepEqual(settings.write({ enabled: true }), { enabled: true, shareWithPeers: false });
  assert.deepEqual(settings.write({ shareWithPeers: true }), { enabled: true, shareWithPeers: true });
  assert.deepEqual(new MobileDevicesSettings(file).read(), { enabled: true, shareWithPeers: true });
  assert.deepEqual(settings.write({ enabled: false }), { enabled: false, shareWithPeers: false });
  assert.deepEqual(settings.write({ enabled: true }), { enabled: true, shareWithPeers: false });
  fs.writeFileSync(file, 'not json');
  assert.deepEqual(settings.read(), { enabled: false, shareWithPeers: false });
});

test('the settings file sits in the agent folder', () => {
  assert.equal(
    MobileDevicesSettings.defaultFile({ PI_CODING_AGENT_DIR: '/agent' }),
    path.join('/agent', 'mobile-devices.json'),
  );
  assert.equal(MobileDevicesSettings.defaultFile({}), path.join(os.homedir(), '.pi', 'agent', 'mobile-devices.json'));
});
