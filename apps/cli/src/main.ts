import { execFileSync, execSync, spawn } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { parse as parseYaml } from 'yaml';
import { runRunner } from '@pi-kit/runner-agent';
import {
  appFolders,
  type CliContext,
  FileLog,
  FINISH_UPDATE_FLAG,
  FINISH_DESKTOP_UPDATE_FLAG,
  type DesktopUpdatePlan,
  finishDesktopUpdate,
  macAppUpdate,
  reserveDaemonUpdateRestart,
  linuxAppUpdate,
  startLinuxDesktopFinisher,
  preflightWindowsDesktopUpdate,
  startWindowsDesktopUpdate,
  type FinishPlan,
  finishWindowsUpdate,
  removeStagingAfterExit,
  windowsFinishOps,
  connectHostChannel,
  type HostDiscovery,
  bundledVersion,
  loginShellPath,
  liveDiscovery,
  desktopApp,
  otherInstall,
  ownAppImage,
  runCli,
  stopHost,
  serviceManager,
  serviceName,
  SUPERVISOR_FLAG,
  spawnServiceHost,
  superviseServiceHost,
} from '@pi-kit/service-host';

// pi-kit from a terminal: on the desktop app's binary run as Node, or on a server install's own Node runtime.

// A script run directly has its path in argv[1]; loaded with `-e` (the AppImage launcher) it has not, and gets AppRun's
// --no-sandbox first (APPRUN_NO_SANDBOX).
const args =
  require.main === module
    ? process.argv.slice(2)
    : process.argv.slice(1).filter((arg, i) => i > 0 || arg !== '--no-sandbox');

// Packaged (the app's Resources/backend, a server install's backend/), this bundle sits beside the host; in a checkout it is dist/apps/cli.
const packaged = existsSync(join(__dirname, 'service-host.cjs'));
const hostEntry = packaged ? join(__dirname, 'service-host.cjs') : join(__dirname, '..', 'desktop', 'service-host.cjs');
const folders = appFolders();
const scratch = process.env['PI_KIT_DATA_DIR'];
const dataDir = scratch || folders.dataDir;
const logDir = process.env['PI_KIT_LOG_DIR'] || (scratch ? join(dataDir, 'logs') : folders.logDir);
const version = packaged
  ? bundledVersion(__dirname)
  : `${process.versions['electron'] ?? process.versions.node} (development)`;
// Remote terminals inherit PI_KIT_DATA_DIR even for the normal installed profile. Its registration keeps the fixed name.
const name = serviceName(
  dataDir,
  packaged && resolve(dataDir) === resolve(folders.dataDir) && !process.env['PI_KIT_SMOKE'],
);
const path = (packaged ? loginShellPath() : undefined) ?? process.env['PATH'];

// A checkout names what a packaged host finds beside itself; a development desktop started by `pnpm dev` names its dev server as the origin instead.
const devEnv: Record<string, string> | undefined = packaged
  ? undefined
  : {
      PI_KIT_BACKEND_ENTRY: join(__dirname, '..', 'backend', 'main.js'),
      PI_KIT_ORIGIN: 'app://pi-kit',
      PI_KIT_VERSION: process.versions['electron'] ?? 'development',
      PI_KIT_RENDERER_ROOT: join(__dirname, '..', 'renderer', 'browser'),
    };

/** A server install carries its runtime beside the backend; its package.json names its version and release feed. */
function serverInstall(): CliContext['serverInstall'] {
  const root = join(__dirname, '..');
  if (!packaged || !existsSync(join(root, 'runtime'))) return undefined;
  const {
    version: installed,
    releases,
    npm,
  } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    version?: unknown;
    releases?: unknown;
    npm?: unknown;
  };
  if (typeof installed !== 'string' || typeof releases !== 'string') return undefined;
  return {
    root,
    version: installed,
    target: `${process.platform}-${process.arch}`,
    releases,
    ...(typeof npm === 'string' ? { npm } : {}),
  };
}

/** Desktop installs use the embedded feed and update this exact bundle/image, never a separate server install. */
function desktopUpdateInstall(): CliContext['desktopUpdate'] {
  if (!packaged || !process.versions['electron'] || serverInstall()) return undefined;
  if (process.env['PORTABLE_EXECUTABLE_FILE'])
    throw new Error(
      'The Windows portable build cannot update itself; download a new portable build or install pi-kit.',
    );
  const resources = join(__dirname, '..');
  const feed = parseYaml(readFileSync(join(resources, 'app-update.yml'), 'utf8')) as {
    provider?: string;
    owner?: string;
    repo?: string;
  };
  if (feed.provider !== 'github' || !/^[\w.-]+$/.test(feed.owner ?? '') || !/^[\w.-]+$/.test(feed.repo ?? ''))
    throw new Error('This desktop install has no supported GitHub update feed.');
  const common = {
    target: `${process.platform}-${process.arch}`,
    releases: `https://api.github.com/repos/${feed.owner}/${feed.repo}/releases/latest`,
  };
  if (process.platform === 'darwin') {
    const root = join(resources, '..', '..');
    if (!root.endsWith('.app')) return undefined;
    return { ...macAppUpdate(root), ...common, root, hostInstall: resources };
  }
  if (process.platform === 'linux') {
    const image = ownAppImage(__dirname);
    if (!image)
      throw new Error(
        'Only the installed AppImage updates itself; update other Linux packages with their package manager.',
      );
    return { ...linuxAppUpdate(image), ...common, root: image, hostInstall: image };
  }
  if (process.platform === 'win32') {
    const root = dirname(process.execPath);
    return {
      ...common,
      root,
      hostInstall: resources,
      version: () => bundledVersion(__dirname),
      preflight: () => preflightWindowsDesktopUpdate(root, undefined, !!discover()),
      stage: async () => {
        throw new Error('Windows desktop updates use the external silent installer helper.');
      },
    };
  }
  return undefined;
}

const discover = (): HostDiscovery | undefined => liveDiscovery(dataDir);
const desktop = desktopApp();
/**
 * npm on this computer. Windows' npm is a .cmd, which runs only through a shell: there it gets one command line (package
 * specs carry nothing cmd reads, and the prefix is quoted), elsewhere its arguments as they are.
 */
const runNpm = (args: string[], stdio: 'pipe' | 'inherit'): string =>
  process.platform === 'win32'
    ? execSync(`npm ${args.map((arg) => (arg.includes(' ') ? `"${arg}"` : arg)).join(' ')}`, {
        encoding: 'utf8',
        stdio: ['ignore', stdio, stdio === 'pipe' ? 'ignore' : 'inherit'],
      })
    : execFileSync('npm', args, {
        encoding: 'utf8',
        stdio: ['ignore', stdio, stdio === 'pipe' ? 'ignore' : 'inherit'],
      });
const npm = {
  view: (spec: string) => {
    try {
      return runNpm(['view', spec, 'version'], 'pipe').trim() || undefined;
    } catch {
      return undefined;
    }
  },
  install: (prefix: string, spec: string) => {
    try {
      runNpm(['install', '-g', '--prefix', prefix, spec], 'inherit');
      return true;
    } catch {
      return false;
    }
  },
};
const connect = (host: HostDiscovery, signal?: AbortSignal) => connectHostChannel(host.socket, host.token, signal);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const registration = {
  name,
  program: process.execPath,
  hostEntry,
  dataDir,
  logDir,
  ...(path ? { path } : {}),
  ...(process.env['APPIMAGE'] ? { appImage: process.env['APPIMAGE'] } : {}),
  ...(devEnv ? { devEnv } : {}),
  // A server install's scheduled task runs this bundle as the supervisor; the desktop app's entry runs the app itself.
  supervisorArgs: !process.versions['electron']
    ? [__filename, SUPERVISOR_FLAG]
    : packaged
      ? [SUPERVISOR_FLAG]
      : [join(__dirname, '..', 'desktop', 'main.cjs'), SUPERVISOR_FLAG],
  stopHost: async () => {
    const host = discover();
    if (host) await stopHost({ connect, discover, sleep }, host);
  },
  // On its own Node, a server install registers a scheduled task on Windows, which runs the supervisor below.
  server: !process.versions['electron'],
};
const manager = serviceManager(registration);
const bootManager = process.platform === 'darwin' ? serviceManager({ ...registration, level: 'boot' }) : undefined;

/** A remote terminal dies when its backend stops. Finishers must outlive its process group/session. */
async function startDesktopFinisher(plan: DesktopUpdatePlan): Promise<void> {
  mkdirSync(logDir, { recursive: true });
  const planFile = join(plan.staging, 'plan.json');
  writeFileSync(planFile, JSON.stringify(plan), { mode: 0o600 });
  if (process.platform === 'win32') {
    return startWindowsDesktopUpdate(plan, {
      root: dirname(process.execPath),
      executable: process.execPath,
      cliScript: __filename,
      dataDir,
      logDir,
      serviceName: name,
      hostPid: discover()?.pid,
    });
  }
  // Start a fresh AppImage mount: this CLI's temporary mount can disappear when the initiating command exits.
  const image = ownAppImage(__dirname);
  const childArgs = image
    ? [
        '-e',
        `require(require('path').join(process.execPath, '..', 'resources', 'backend', 'pi-kit.cjs'))`,
        '--',
        '--no-sandbox',
        FINISH_DESKTOP_UPDATE_FLAG,
        planFile,
      ]
    : [__filename, FINISH_DESKTOP_UPDATE_FLAG, planFile];
  if (process.platform === 'linux') {
    // A detached process still belongs to the host service's cgroup, where
    // KillMode=mixed kills it as soon as the update stops the host.
    startLinuxDesktopFinisher({
      program: image ?? process.execPath,
      args: childArgs,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    return;
  }
  const child = spawn(image ?? process.execPath, childArgs, {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  child.unref();
}

/** A line from the terminal (the prompt on stderr, so stdout stays data) or from piped stdin. */
async function readLine(prompt: string): Promise<string | undefined> {
  const reader = createInterface({ input: process.stdin, terminal: false });
  if (process.stdin.isTTY) process.stderr.write(prompt);
  try {
    for await (const line of reader) return line;
    return undefined;
  } finally {
    reader.close();
  }
}

/** A line typed without echo, for keys and pasted codes; Ctrl+C gives none. Piped stdin is read as a plain line. */
async function readSecret(prompt: string): Promise<string | undefined> {
  const stdin = process.stdin;
  if (!stdin.isTTY) return readLine(prompt);
  process.stderr.write(prompt);
  return new Promise((resolve) => {
    let value = '';
    const done = (result: string | undefined) => {
      stdin.off('data', typed);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write('\n');
      resolve(result);
    };
    const typed = (chunk: string) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') return done(value);
        if (char === '\u0003') return done(undefined);
        value = char === '\u007f' || char === '\b' ? value.slice(0, -1) : value + char;
      }
    };
    stdin.setEncoding('utf8');
    stdin.setRawMode(true);
    stdin.on('data', typed);
    stdin.resume();
  });
}

/** `pi-kit serve`: the host in this process, with the environment a registered service gives it; it stops on SIGINT or SIGTERM. */
function serve(): Promise<number> {
  Object.assign(process.env, {
    PI_KIT_DATA_DIR: dataDir,
    PI_KIT_LOG_DIR: logDir,
    PI_KIT_SERVICE_LEVEL: 'serve',
    ...(path ? { PATH: path } : {}),
    ...devEnv,
  });
  createRequire(__filename)(hostEntry);
  return new Promise<number>(() => undefined);
}

/** This computer's browser, unless the command runs over SSH or without a display. */
function openUrl(url: string): boolean {
  if (process.env['SSH_CONNECTION'] || process.env['SSH_TTY']) return false;
  const opener: [string, string[]] | undefined =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : process.env['DISPLAY'] || process.env['WAYLAND_DISPLAY']
          ? ['xdg-open', [url]]
          : undefined;
  if (!opener) return false;
  spawn(opener[0], opener[1], { detached: true, stdio: 'ignore' })
    .on('error', () => undefined)
    .unref();
  return true;
}

/** Whether a `pi-kit` command is already reachable through PATH (npm's, the desktop's, an earlier install's). */
function commandOnPath(): boolean {
  const names = process.platform === 'win32' ? ['pi-kit.cmd', 'pi-kit.exe', 'pi-kit.bat'] : ['pi-kit'];
  return (process.env['PATH'] ?? '')
    .split(delimiter)
    .some((dir) => dir && names.some((name) => existsSync(join(dir, name))));
}

/**
 * A server install's `pi-kit` for new terminals: on Windows its bin folder on the user's PATH, elsewhere a link in ~/.local/bin
 * when that folder is on PATH.
 */
function putOnPath(): string | undefined {
  const install = serverInstall();
  // npm puts its own `pi-kit` on PATH, which survives npm's updates; the package's bin folder is npm's to place.
  if (!install || install.npm || commandOnPath()) return undefined;
  const bin = join(install.root, 'bin');
  if (process.platform === 'win32') {
    // The registry value as it is (REG_EXPAND_SZ, %USERPROFILE% entries unexpanded): .NET's SetEnvironmentVariable would
    // write it back expanded as REG_SZ. Setting and clearing a variable through it only announces the change to new shells.
    const script = [
      "$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)",
      "$raw = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')",
      "if (($raw -split ';') -notcontains $env:PI_KIT_BIN) {",
      "  $kind = if ($raw) { $key.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }",
      "  $key.SetValue('Path', ((@($raw.TrimEnd(';'), $env:PI_KIT_BIN) | Where-Object { $_ }) -join ';'), $kind)",
      "  [Environment]::SetEnvironmentVariable('PI_KIT_PATH_CHANGED', '1', 'User')",
      "  [Environment]::SetEnvironmentVariable('PI_KIT_PATH_CHANGED', $null, 'User')",
      '}',
    ].join('\n');
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, PI_KIT_BIN: bin },
      stdio: 'ignore',
    });
    return `Added ${bin} to your PATH: "pi-kit" works in new terminals.`;
  }
  const dir = join(homedir(), '.local', 'bin');
  const link = join(dir, 'pi-kit');
  if (!(process.env['PATH'] ?? '').split(delimiter).includes(dir) || existsSync(link))
    return `To run "pi-kit" from anywhere, add ${bin} to your PATH.`;
  mkdirSync(dir, { recursive: true });
  symlinkSync(join(bin, 'pi-kit'), link);
  return `Linked ${link} to this install: "pi-kit" works from anywhere.`;
}

/**
 * Copies this runtime and bundle beside the download and starts them as the finisher. Through WMI, so that it leaves this
 * session's job object: Windows OpenSSH ends every process of a session that closes, which could stop the finisher halfway.
 */
function startFinisher(plan: FinishPlan): void {
  const dir = join(plan.staging, 'finisher');
  mkdirSync(dir);
  const node = join(dir, 'node.exe');
  const script = join(dir, 'pi-kit.cjs');
  const planFile = join(dir, 'plan.json');
  copyFileSync(process.execPath, node);
  copyFileSync(__filename, script);
  writeFileSync(planFile, JSON.stringify(plan));
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:PI_KIT_FINISHER }; exit $r.ReturnValue',
    ],
    {
      env: { ...process.env, PI_KIT_FINISHER: `"${node}" "${script}" ${FINISH_UPDATE_FLAG} "${planFile}"` },
      stdio: 'ignore',
    },
  );
}

if (args[0] === FINISH_UPDATE_FLAG) {
  const plan = JSON.parse(readFileSync(args[1] ?? '', 'utf8')) as FinishPlan;
  void finishWindowsUpdate(plan, windowsFinishOps(plan)).then((updated) => {
    removeStagingAfterExit(plan);
    process.exit(updated ? 0 : 1);
  });
} else if (args[0] === SUPERVISOR_FLAG) {
  const log = new FileLog(logDir, 'supervisor.log');
  log.line(`pi-kit ${version} supervising the service host`);
  void superviseServiceHost(
    () => spawnServiceHost(hostEntry, { ...process.env, PI_KIT_SERVICE_LEVEL: 'login' }),
    (line) => log.line(line),
  ).then(() => process.exit(0));
} else {
  const context: CliContext = {
    version,
    serviceName: name,
    dataDir,
    logDir,
    manager,
    ...(bootManager ? { bootManager } : {}),
    discover,
    connect,
    tail: (file, lines) => {
      const at = join(logDir, file);
      if (!existsSync(at)) return undefined;
      return readFileSync(at, 'utf8')
        .split('\n')
        .slice(-lines - 1)
        .join('\n');
    },
    sleep,
    openUrl,
    ...(desktop ? { desktop } : {}),
    npm,
    serve,
    otherInstall: () => (manager ? otherInstall(manager, ownAppImage(__dirname) ?? hostEntry) : undefined),
    ...(serverInstall() ? { serverInstall: serverInstall() } : {}),
    ...(process.platform === 'win32' ? { startFinisher } : {}),
    putOnPath,
  };
  const run = async (): Promise<number> => {
    if (args[0] === 'console') {
      const { runConsole } = await import('./console.ts');
      return runConsole(args.slice(1), context);
    }
    if (args[0] === 'runner') {
      const image = ownAppImage(__dirname);
      await runRunner(args.slice(1), {
        backend: packaged ? join(__dirname, 'main.js') : join(__dirname, '..', 'backend', 'main.js'),
        command: image
          ? [
              image,
              '-e',
              `require(require('path').join(process.execPath, '..', 'resources', 'backend', 'pi-kit.cjs'))`,
              '--',
              '--no-sandbox',
              'runner',
            ]
          : [process.execPath, __filename, 'runner'],
      });
      return 0;
    }
    if (args[0] === 'update' || args[0] === FINISH_DESKTOP_UPDATE_FLAG) {
      context.desktopUpdate = desktopUpdateInstall();
      context.startDesktopFinisher = startDesktopFinisher;
      let daemonRestart: Awaited<ReturnType<typeof reserveDaemonUpdateRestart>> | undefined;
      context.prepareDesktopServiceRestart = async () => {
        if (bootManager?.installed()) daemonRestart = await reserveDaemonUpdateRestart(name);
      };
      if (bootManager?.installed())
        context.restartDesktopService = async () => {
          if (!daemonRestart)
            throw new Error('Boot-service restart authorization was not obtained; refusing to prompt.');
          await daemonRestart.restart();
        };
      context.closeDesktopServiceRestart = () => daemonRestart?.close();
    }
    if (args[0] === FINISH_DESKTOP_UPDATE_FLAG) {
      const plan = JSON.parse(readFileSync(args[1] ?? '', 'utf8')) as DesktopUpdatePlan;
      const log = (text: string) => appendFileSync(plan.log, `${new Date().toISOString()} ${text}`);
      // Let the initiating command print its acknowledgement before a remote terminal is stopped.
      await sleep(1_000);
      return finishDesktopUpdate(plan, { out: log, err: log }, context);
    }
    return runCli(
      args,
      {
        out: (text) => void process.stdout.write(text),
        err: (text) => void process.stderr.write(text),
        readLine,
        readSecret,
        interactive: !!process.stdin.isTTY,
      },
      context,
    );
  };
  void run()
    .then((code) => process.exit(code))
    .catch((error: Error) => {
      process.stderr.write(`pi-kit: ${error.message}\n`);
      process.exit(1);
    });
}
