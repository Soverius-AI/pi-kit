import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MobileDevicesError, type MobileDeviceScreenshot, type MobileDeviceScreenshotFormat } from '../protocol.js';

export class SimulatorPanel {
  private static readonly TIMEOUT_MS = 30_000;

  static of(posture: string | null): string | undefined {
    if (posture === 'closed') return 'primary';
    return posture === 'open' ? 'primary-1' : undefined;
  }

  static async screenshot(
    deviceId: string,
    panel: string,
    format: MobileDeviceScreenshotFormat,
  ): Promise<MobileDeviceScreenshot> {
    const file = path.join(os.tmpdir(), `pi-kit-mobile-devices-${randomUUID()}.${format === 'png' ? 'png' : 'jpg'}`);
    try {
      await new Promise<void>((resolve, reject) => {
        execFile(
          'xcrun',
          ['simctl', 'io', deviceId, 'screenshot', `--type=${format}`, `--display=${panel}`, file],
          { timeout: SimulatorPanel.TIMEOUT_MS },
          (error) => (error ? reject(error) : resolve()),
        );
      });
      return { mime: format === 'png' ? 'image/png' : 'image/jpeg', data: new Uint8Array(await fs.readFile(file)) };
    } catch (cause) {
      throw new MobileDevicesError('failed', 'The screenshot could not be taken.', { cause });
    } finally {
      await fs.rm(file, { force: true });
    }
  }
}
