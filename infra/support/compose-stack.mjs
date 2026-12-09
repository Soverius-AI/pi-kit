import { execFileSync } from 'node:child_process';

export class ComposeStack {
  constructor({ root, project, files, env }) {
    this.root = root;
    this.project = project;
    this.files = files;
    this.env = env;
  }

  run(...args) {
    return this.invoke(args, 120_000);
  }

  pull(...services) {
    this.invoke(['pull', '--quiet', ...services], 600_000);
  }

  invoke(args, timeout) {
    return execFileSync(
      'docker',
      ['compose', '-p', this.project, ...this.files.flatMap((file) => ['-f', file]), ...args],
      { cwd: this.root, env: this.env, encoding: 'utf8', timeout },
    ).trim();
  }
}
