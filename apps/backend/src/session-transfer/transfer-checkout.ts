import { createHash } from 'node:crypto';
import { run } from '../worktree/worktree-git';

export class TransferCheckout {
  static readonly identityTimeoutMs = 2000;
  static readonly changesTimeoutMs = 6000;
  private static readonly env = { GIT_OPTIONAL_LOCKS: '0' };

  static digest(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  static async identify(cwd: string): Promise<{ repository: string; commit: string } | undefined> {
    const options = { timeoutMs: TransferCheckout.identityTimeoutMs, env: TransferCheckout.env };
    const [origin, head] = await Promise.all([
      run(cwd, ['config', '--get', 'remote.origin.url'], options),
      run(cwd, ['rev-parse', '--show-prefix', 'HEAD'], options),
    ]);
    const repository = origin.ok ? TransferCheckout.repository(origin.stdout.trim()) : undefined;
    const [folder, commit] = head.stdout.trimEnd().split(/\r?\n/);
    if (!repository || !head.ok || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) return undefined;
    return { repository: TransferCheckout.digest(JSON.stringify([repository, folder])), commit };
  }

  static async changes(cwd: string): Promise<'clean' | 'dirty' | undefined> {
    const status = await run(
      cwd,
      ['-c', 'core.fsmonitor=false', 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none'],
      { timeoutMs: TransferCheckout.changesTimeoutMs, env: TransferCheckout.env },
    );
    if (!status.ok) return undefined;
    return status.stdout.length > 0 ? 'dirty' : 'clean';
  }

  private static repository(remote: string): string | undefined {
    const scp = /^(?:[^@/:]+@)?([^/:]+):([^/].*)$/.exec(remote);
    const url = URL.parse(scp ? `ssh://${scp[1]}/${scp[2]}` : remote);
    if (!url || !['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol)) return undefined;
    const path = url.pathname.replace(/\/+$/, '').replace(/\.git$/, '');
    if (!url.hostname || path.length < 2) return undefined;
    return TransferCheckout.digest(url.host.toLowerCase() + path);
  }
}
