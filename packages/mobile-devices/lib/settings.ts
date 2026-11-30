import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface MobileDevicesPreferences {
  enabled: boolean;
  shareWithPeers: boolean;
}

export class MobileDevicesSettings {
  constructor(private readonly file = MobileDevicesSettings.defaultFile()) {}

  static defaultFile(env: NodeJS.ProcessEnv = process.env): string {
    return path.join(env['PI_CODING_AGENT_DIR'] || path.join(os.homedir(), '.pi', 'agent'), 'mobile-devices.json');
  }

  read(): MobileDevicesPreferences {
    try {
      const stored = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<MobileDevicesPreferences>;
      const enabled = stored.enabled === true;
      return { enabled, shareWithPeers: enabled && stored.shareWithPeers === true };
    } catch {
      return { enabled: false, shareWithPeers: false };
    }
  }

  write(change: Partial<MobileDevicesPreferences>): MobileDevicesPreferences {
    const merged = { ...this.read(), ...change };
    const next = { enabled: merged.enabled, shareWithPeers: merged.enabled && merged.shareWithPeers };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temporary, this.file);
    return next;
  }
}
