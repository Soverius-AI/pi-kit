import { execFile } from 'node:child_process';
import { MobileDevicesError } from '../protocol.js';

export class EmulatorApps {
  private static readonly TIMEOUT_MS = 30_000;
  private static readonly PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;

  constructor(private readonly adb: string) {}

  async launch(deviceId: string, packageName: string): Promise<void> {
    if (!EmulatorApps.PACKAGE.test(packageName))
      throw new MobileDevicesError('invalid', `${packageName} is not a package name such as com.android.settings.`);
    const serial = await this.serial(deviceId);
    if (!serial) throw new MobileDevicesError('refused', 'The emulator is not running.');
    const output = await this.run([
      '-s',
      serial,
      'shell',
      'am',
      'start',
      '-a',
      'android.intent.action.MAIN',
      '-c',
      'android.intent.category.LAUNCHER',
      '-p',
      packageName,
    ]).catch((error: Error) => error.message);
    if (/^Error|unable to resolve Intent/im.test(output))
      throw new MobileDevicesError('refused', `The app ${packageName} is not installed or has nothing to launch.`);
  }

  private async serial(deviceId: string): Promise<string | undefined> {
    const name = deviceId.replace(/^avd:/, '');
    for (const line of (await this.run(['devices'])).split('\n')) {
      const serial = line.split('\t')[0] ?? '';
      if (!serial.startsWith('emulator-')) continue;
      const answer = await this.run(['-s', serial, 'emu', 'avd', 'name']).catch(() => '');
      if (answer.split('\n')[0]?.trim() === name) return serial;
    }
    return undefined;
  }

  private run(args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile(this.adb, args, { timeout: EmulatorApps.TIMEOUT_MS }, (error, stdout, stderr) =>
        error
          ? reject(new MobileDevicesError('failed', stderr.trim() || error.message))
          : resolve(`${stdout}${stderr}`),
      );
    });
  }
}
