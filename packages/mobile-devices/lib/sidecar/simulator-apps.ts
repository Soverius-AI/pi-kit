import { execFile } from 'node:child_process';
import { MobileDevicesError } from '../protocol.js';
import type { TapflowAgent } from './tapflow-runtime.js';

export class SimulatorApps {
  private static readonly LAUNCH_MS = 60_000;
  private static readonly BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

  constructor(private readonly agent: TapflowAgent) {}

  async launch(deviceId: string, bundleId: string): Promise<void> {
    if (!SimulatorApps.BUNDLE_ID.test(bundleId))
      throw new MobileDevicesError('invalid', `${bundleId} is not a bundle id such as com.apple.Preferences.`);
    await new Promise<void>((resolve, reject) => {
      execFile(
        'xcrun',
        ['simctl', 'launch', deviceId, bundleId],
        { timeout: SimulatorApps.LAUNCH_MS },
        (error, _stdout, stderr) =>
          error
            ? reject(new MobileDevicesError('refused', stderr.trim() || `The app ${bundleId} could not be launched.`))
            : resolve(),
      );
    });
    const launched = (this.agent as { lastBundleIds?: unknown }).lastBundleIds;
    if (launched instanceof Map) launched.set(deviceId, bundleId);
  }
}
