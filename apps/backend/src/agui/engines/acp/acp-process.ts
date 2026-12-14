import type * as acp from '@agentclientprotocol/sdk/experimental/v2';
import { spawn } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, relative, sep } from 'node:path';
import type { AcpProvider as BuiltinAcpProvider, CustomAcpAgent } from '@pi-kit/protocol';

export type AcpProvider = BuiltinAcpProvider | CustomAcpAgent;

/** Resolve only host installations. Never search arbitrary PATH entries or accept launch details from a client. */
export function acpExecutable(provider: AcpProvider, cwd?: string): string | undefined {
  const name =
    provider.executable + (process.platform === 'win32' && !/\.exe$/i.test(provider.executable) ? '.exe' : '');
  const override =
    'pathVariable' in provider
      ? process.env[provider.pathVariable]
      : isAbsolute(provider.executable)
        ? provider.executable
        : undefined;
  if (!override && !/^[a-zA-Z0-9][\w.-]*$/.test(name)) return undefined;
  const home = homedir();
  const nvm = join(home, '.nvm', 'versions', 'node');
  const bins = [
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    join(home, '.npm-global', 'bin'),
    join(home, '.volta', 'bin'),
    ...(process.env['PATH'] ?? '')
      .split(delimiter)
      .filter((dir) => /^v[0-9.]+[/\\]bin$/.test(relative(nvm, dir)) && isAbsolute(dir)),
  ];
  for (const candidate of override ? [override] : bins.map((bin) => join(bin, name))) {
    if (!isAbsolute(candidate)) continue;
    try {
      const file = realpathSync(candidate);
      if (cwd) {
        const path = relative(realpathSync(cwd), file);
        if (!path.startsWith('..' + sep) && !isAbsolute(path)) continue;
      }
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      /* Try the next host installation. */
    }
  }
  return undefined;
}

export function launch(provider: AcpProvider, cwd: string) {
  const file = acpExecutable(provider, cwd);
  if (!file) {
    if (!('pathVariable' in provider))
      throw new Error('Cannot find an executable outside the project for ' + provider.name + '.');
    throw new Error(
      `Install ${provider.executable} for ${provider.name}, or set ${provider.pathVariable} to its absolute executable path.`,
    );
  }
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    'HOME',
    'USER',
    'PATH',
    'SHELL',
    'LANG',
    'TMPDIR',
    'TMP',
    'TEMP',
    'SystemRoot',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'HTTPS_PROXY',
    'HTTP_PROXY',
    'NO_PROXY',
  ])
    if (process.env[key]) env[key] = process.env[key];
  return spawn(file, [...provider.args], {
    cwd,
    env,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
}

export const setupTimeout = () => ({ cancellationSignal: AbortSignal.timeout(20_000), stopWaitingOnCancel: true });
export const info = { name: 'pi-kit', version: process.env['PI_KIT_VERSION'] ?? 'dev' };

export function ownProcess(
  child: ReturnType<typeof launch>,
  connection: Pick<acp.ClientConnection, 'close' | 'closed'>,
  signal: AbortSignal,
) {
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    connection.close();
    child.kill();
    setTimeout(() => {
      if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    }, 1500).unref();
  };
  child.once('error', (error) => connection.close(error));
  child.stdin.on('error', (error) => connection.close(error));
  signal.addEventListener('abort', close, { once: true });
  void connection.closed.then(() => {
    signal.removeEventListener('abort', close);
    close();
  });
  return close;
}

/** The grace period applies only during teardown. Normal model work has no deadline. */
export function closeProcess(close: () => void, sessionClose?: Promise<unknown>) {
  if (!sessionClose) return close();
  const force = setTimeout(close, 1500).unref();
  void sessionClose
    .catch(() => undefined)
    .finally(() => {
      clearTimeout(force);
      close();
    });
}
