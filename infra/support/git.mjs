import { execFileSync } from 'node:child_process';

export class Git {
  static run(cwd, ...args) {
    return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  }

  static basicAuth(token) {
    return 'Basic ' + Buffer.from('x-access-token:' + token).toString('base64');
  }
}
