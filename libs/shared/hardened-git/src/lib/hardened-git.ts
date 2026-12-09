import { execFile, type ExecFileOptions } from 'node:child_process';
import { promisify } from 'node:util';

export type HardenedGitOptions = Pick<ExecFileOptions, 'cwd' | 'timeout' | 'signal' | 'maxBuffer'> & {
  protocol: 'https' | 'http';
  config?: readonly string[];
  env?: NodeJS.ProcessEnv;
};

export class HardenedGit {
  private static readonly exec = promisify(execFile);

  constructor(private readonly options: HardenedGitOptions) {}

  static config(protocol: HardenedGitOptions['protocol']): string[] {
    return [
      '-c',
      'protocol.allow=never',
      '-c',
      `protocol.${protocol}.allow=always`,
      '-c',
      'http.followRedirects=false',
    ];
  }

  static environment(): NodeJS.ProcessEnv {
    return {
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
    };
  }

  run(...args: string[]): Promise<{ stdout: string; stderr: string }> {
    const { protocol, config = [], env, ...child } = this.options;
    return HardenedGit.exec('git', [...HardenedGit.config(protocol), ...config, ...args], {
      ...child,
      env: { ...HardenedGit.environment(), ...env },
    });
  }

  async checkoutCommit(repository: string, commit: string): Promise<void> {
    await this.run('init', '--template=');
    await this.run('fetch', '--depth=1', repository, commit);
    await this.run('checkout', '--detach', commit);
  }
}
