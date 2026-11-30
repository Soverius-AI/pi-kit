import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { MobileDevicePlatform } from './protocol.js';

export type MobileDevicesRequirement = 'mac' | 'apple-silicon' | 'xcode' | 'android-sdk' | 'verified-system';

export interface MobileDevicesSupport {
  supported: boolean;
  missing: MobileDevicesRequirement[];
}

export interface MobileDevicesPlatformOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  run?: (file: string, args: string[]) => Promise<boolean>;
  exists?: (file: string) => Promise<boolean>;
}

export class MobileDevicesPlatform {
  static readonly EXPERIMENTAL = 'PI_KIT_MOBILE_DEVICES_EXPERIMENTAL';
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly home: string;
  private readonly run: (file: string, args: string[]) => Promise<boolean>;
  private readonly exists: (file: string) => Promise<boolean>;

  constructor(options: MobileDevicesPlatformOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.env = options.env ?? process.env;
    this.home = options.home ?? os.homedir();
    this.run =
      options.run ??
      ((file, args) =>
        new Promise((resolve) => {
          execFile(file, args, { timeout: 10_000, windowsHide: true }, (error) => resolve(!error));
        }));
    this.exists =
      options.exists ??
      ((file) =>
        fs.access(file).then(
          () => true,
          () => false,
        ));
  }

  async support(): Promise<Record<MobileDevicePlatform, MobileDevicesSupport>> {
    const [ios, android] = await Promise.all([this.ios(), this.android()]);
    return { ios, android };
  }

  async adb(): Promise<string | undefined> {
    const name = this.platform === 'win32' ? 'adb.exe' : 'adb';
    const roots = [
      this.env['ANDROID_HOME'],
      this.env['ANDROID_SDK_ROOT'],
      this.platform === 'darwin' ? path.join(this.home, 'Library', 'Android', 'sdk') : undefined,
      this.platform === 'win32' && this.env['LOCALAPPDATA']
        ? path.join(this.env['LOCALAPPDATA'], 'Android', 'Sdk')
        : undefined,
      this.platform === 'linux' ? path.join(this.home, 'Android', 'Sdk') : undefined,
    ].filter((root): root is string => Boolean(root));
    for (const root of roots) {
      const candidate = path.join(root, 'platform-tools', name);
      if (await this.exists(candidate)) return candidate;
    }
    for (const folder of (this.env['PATH'] ?? '').split(path.delimiter).filter(Boolean)) {
      const candidate = path.join(folder, name);
      if (await this.exists(candidate)) return candidate;
    }
    return undefined;
  }

  private async ios(): Promise<MobileDevicesSupport> {
    const missing: MobileDevicesRequirement[] = [];
    if (this.platform !== 'darwin') missing.push('mac');
    else if (this.arch !== 'arm64') missing.push('apple-silicon');
    else if (!(await this.run('xcrun', ['simctl', 'help']))) missing.push('xcode');
    return { supported: missing.length === 0, missing };
  }

  private async android(): Promise<MobileDevicesSupport> {
    const missing: MobileDevicesRequirement[] = (await this.adb()) ? [] : ['android-sdk'];
    if (this.platform !== 'darwin' && this.env[MobileDevicesPlatform.EXPERIMENTAL] !== '1')
      missing.push('verified-system');
    return { supported: missing.length === 0, missing };
  }
}
