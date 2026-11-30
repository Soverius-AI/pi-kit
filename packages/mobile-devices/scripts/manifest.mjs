import fs from 'node:fs';
import path from 'node:path';

class RuntimeManifestWriter {
  static SHIMMED = new Set(['node_modules/better-sqlite3']);
  static EXECUTABLES = [
    'node_modules/@tapflowio/ios-agent/bin/guest-helper',
    'node_modules/@tapflowio/ios-agent/bin/keyboard-helper',
    'node_modules/@tapflowio/ios-agent/bin/rotation-helper',
    'node_modules/@tapflowio/ios-agent/bin/screencapture-helper',
    'node_modules/@tapflowio/ios-agent/bin/touch-helper',
    'node_modules/@tapflowio/android-agent/bin/emulator-encoder',
  ];

  constructor(lockfile, output) {
    this.lockfile = lockfile;
    this.output = output;
  }

  write() {
    const lock = JSON.parse(fs.readFileSync(this.lockfile, 'utf8'));
    const packages = Object.entries(lock.packages)
      .filter(([location]) => location && !RuntimeManifestWriter.SHIMMED.has(location))
      .map(([location, entry]) => ({
        path: location,
        url: entry.resolved,
        integrity: entry.integrity,
        ...(entry.os ? { os: entry.os } : {}),
        ...(entry.cpu ? { cpu: entry.cpu } : {}),
      }))
      .sort((left, right) => left.path.localeCompare(right.path));
    const version = lock.packages['node_modules/@tapflowio/relay'].version;
    const manifest = {
      version,
      shims: [...RuntimeManifestWriter.SHIMMED].map((location) => path.posix.basename(location)),
      executables: RuntimeManifestWriter.EXECUTABLES,
      packages,
    };
    fs.writeFileSync(this.output, `${JSON.stringify(manifest, null, 2)}\n`);
    return manifest;
  }
}

const [lockfile, output = new URL('../runtime/manifest.json', import.meta.url).pathname] = process.argv.slice(2);
if (!lockfile) {
  console.error('usage: node scripts/manifest.mjs <package-lock.json> [manifest.json]');
  process.exit(1);
}
const manifest = new RuntimeManifestWriter(lockfile, output).write();
console.log(`${manifest.packages.length} packages at ${manifest.version} -> ${output}`);
