import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { RunnerEnvironment } from './runner-environment';
import { RunnerProfile } from './runner-profile';

export class RunnerServiceInstall {
  static readonly unit = 'pi-kit-runner.service';
  static readonly restartSeconds = 5;
  private static readonly exec = promisify(execFile);

  constructor(
    private readonly command: string[],
    private readonly config: string,
  ) {}

  async install(): Promise<void> {
    if (process.platform !== 'linux')
      throw new Error('Automatic runner service setup currently requires Linux systemd.');
    await RunnerProfile.read(this.config);
    if (this.command[0]?.includes('$'))
      throw new Error(`systemd cannot start a program whose path contains "$": ${this.command[0]}`);
    const directory = join(process.env['XDG_CONFIG_HOME'] ?? join(homedir(), '.config'), 'systemd', 'user');
    const args = [...this.command, 'run', '--config', this.config].map((value, index) =>
      RunnerServiceInstall.quoted(index ? value.replaceAll('$', () => '$$') : value),
    );
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, RunnerServiceInstall.unit),
      [
        '[Unit]',
        'Description=pi-kit Cloud runner',
        'After=network-online.target',
        '',
        '[Service]',
        `ExecStart=${args.join(' ')}`,
        'Restart=on-failure',
        `RestartSec=${RunnerServiceInstall.restartSeconds}`,
        ...(process.versions.electron ? ['Environment=ELECTRON_RUN_AS_NODE=1'] : []),
        ...RunnerEnvironment.names.flatMap((name) => {
          const value = RunnerEnvironment.read(name);
          return value ? [`Environment=${RunnerServiceInstall.quoted(`${name}=${value}`)}`] : [];
        }),
        '',
        '[Install]',
        'WantedBy=default.target',
        '',
      ].join('\n'),
      { mode: 0o600 },
    );
    await RunnerServiceInstall.exec('systemctl', ['--user', 'daemon-reload']);
    await RunnerServiceInstall.exec('systemctl', ['--user', 'enable', '--now', RunnerServiceInstall.unit]);
    console.log('The pi-kit runner service is enabled and started.');
  }

  private static quoted(value: string): string {
    return (
      '"' + value.replaceAll('%', '%%').replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n') + '"'
    );
  }
}
