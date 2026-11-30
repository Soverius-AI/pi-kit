import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { MobileDevicesPlatform, type MobileDevicesPlatformOptions } from '../lib/platform.js';

class Machine {
  static support(options: MobileDevicesPlatformOptions & { files?: string[]; xcode?: boolean }) {
    const files = new Set(options.files ?? []);
    return new MobileDevicesPlatform({
      home: '/home/me',
      env: {},
      run: async () => options.xcode !== false,
      exists: async (file) => files.has(file),
      ...options,
    }).support();
  }
}

test('a Mac with Apple silicon, Xcode and the Android SDK hosts both', async () => {
  const adb = path.join('/home/me', 'Library', 'Android', 'sdk', 'platform-tools', 'adb');
  assert.deepEqual(await Machine.support({ platform: 'darwin', arch: 'arm64', files: [adb] }), {
    ios: { supported: true, missing: [] },
    android: { supported: true, missing: [] },
  });
});

test('iOS says what the Mac lacks', async () => {
  assert.deepEqual((await Machine.support({ platform: 'darwin', arch: 'x64' })).ios.missing, ['apple-silicon']);
  assert.deepEqual((await Machine.support({ platform: 'darwin', arch: 'arm64', xcode: false })).ios.missing, ['xcode']);
  assert.deepEqual((await Machine.support({ platform: 'linux', arch: 'x64' })).ios.missing, ['mac']);
});

test('Android needs the SDK, found by its variables, its usual folder or the PATH', async () => {
  assert.deepEqual((await Machine.support({ platform: 'darwin', arch: 'arm64' })).android, {
    supported: false,
    missing: ['android-sdk'],
  });
  const fromVariable = path.join('/sdk', 'platform-tools', 'adb');
  assert.equal(
    (await Machine.support({ platform: 'darwin', arch: 'arm64', env: { ANDROID_HOME: '/sdk' }, files: [fromVariable] }))
      .android.supported,
    true,
  );
  const onPath = path.join('/tools', 'adb');
  assert.equal(
    await new MobileDevicesPlatform({
      platform: 'darwin',
      home: '/home/me',
      env: { PATH: ['/bin', '/tools'].join(path.delimiter) },
      exists: async (file) => file === onPath,
    }).adb(),
    onPath,
  );
});

test('hosting Android off macOS stays off until someone asks to try it', async () => {
  const adb = path.join('/home/me', 'Android', 'Sdk', 'platform-tools', 'adb');
  assert.deepEqual((await Machine.support({ platform: 'linux', arch: 'x64', files: [adb] })).android, {
    supported: false,
    missing: ['verified-system'],
  });
  assert.deepEqual((await Machine.support({ platform: 'linux', arch: 'x64' })).android.missing, [
    'android-sdk',
    'verified-system',
  ]);
  assert.deepEqual(
    (
      await Machine.support({
        platform: 'linux',
        arch: 'x64',
        files: [adb],
        env: { [MobileDevicesPlatform.EXPERIMENTAL]: '1' },
      })
    ).android,
    { supported: true, missing: [] },
  );
  const windows = path.join('C:\\Users\\me\\AppData\\Local', 'Android', 'Sdk', 'platform-tools', 'adb.exe');
  assert.equal(
    await new MobileDevicesPlatform({
      platform: 'win32',
      home: 'C:\\Users\\me',
      env: { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' },
      exists: async (file) => file === windows,
    }).adb(),
    windows,
  );
});
