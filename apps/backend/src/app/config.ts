import { join } from 'node:path';
import { agentDirOf } from '../pi/pi-resolution';

export const DEFAULT_SHUTDOWN_POLICY = { parentPollMs: 1000, graceMs: 15_000 } as const;

export interface SkillsConfig {
  offline: boolean;
  catalogUrl: string;
  searchTimeoutMs: number;
  searchCacheMs: number;
  searchCacheEntries: number;
  gitTimeoutMs: number;
  previewCacheMs: number;
  previewCacheEntries: number;
  previewConcurrency: number;
}

export const DEFAULT_SKILLS_CONFIG: Readonly<SkillsConfig> = {
  offline: false,
  catalogUrl: 'https://skills.sh',
  searchTimeoutMs: 8_000,
  searchCacheMs: 60_000,
  searchCacheEntries: 100,
  gitTimeoutMs: 30_000,
  previewCacheMs: 120_000,
  previewCacheEntries: 20,
  previewConcurrency: 2,
};

export interface BackendConfig {
  token: string;
  port: number;
  host: string;
  /** Origins allowed by CORS (the renderer). */
  origins: string[];
  dev: boolean;
  /** Folder pi works in for a thread that does not name one (`PI_KIT_CWD`, default: the process's cwd). */
  defaultCwd: string;
  /** Folder for the SQLite database (`PI_KIT_DATA_DIR`, Electron passes its userData path). */
  dataDir: string;
  workspaceRoot?: string;
  managedHost?: { origin?: string; id?: string; key?: string };
  cloudWorkspace?: { projects: string[]; gitOrigin?: string };
  runnerWorkspace?: string;
  searchPath?: string;
  agentDir?: string;
  shutdown?: { parentPid?: number; parentPollMs: number; graceMs: number };
  skills?: Partial<SkillsConfig>;
  localRuntime?: {
    modelDirectories?: string[];
    probeMs?: number;
    installMs?: number;
    downloadMs?: number;
    inferenceMs?: number;
  };
}

/** Reads and validates the environment; the backend refuses to start without a token or a port. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): BackendConfig {
  const token = env['PI_KIT_TOKEN'];
  if (!token || token.length < 16) {
    throw new Error('PI_KIT_TOKEN is required (at least 16 characters).');
  }
  const port = Number(env['PI_KIT_PORT']);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PI_KIT_PORT is required and must be a valid port.');
  }
  const origins = (env['PI_KIT_ORIGIN'] ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const defaultCwd = env['PI_KIT_CWD'] || process.cwd();
  const dataDir = env['PI_KIT_DATA_DIR'] || join(process.cwd(), '.pi-kit-data');
  const parentPid = Number(env['PI_KIT_PARENT_PID']);
  const shutdown = {
    ...DEFAULT_SHUTDOWN_POLICY,
    ...(Number.isInteger(parentPid) && parentPid > 0 ? { parentPid } : {}),
  };
  const skills = {
    ...DEFAULT_SKILLS_CONFIG,
    offline: !!env['PI_OFFLINE'],
    catalogUrl: env['PI_KIT_SKILLS_API_URL'] || DEFAULT_SKILLS_CONFIG.catalogUrl,
  };
  return {
    skills,
    token,
    port,
    host: '127.0.0.1',
    origins,
    dev: env['NODE_ENV'] === 'development',
    defaultCwd,
    dataDir,
    workspaceRoot: env['PI_KIT_WORKSPACE_ROOT'] || undefined,
    managedHost:
      env['PI_KIT_MANAGED_REMOTE'] === '1'
        ? {
            origin: env['PI_KIT_REMOTE_URL'],
            id: env['PI_KIT_REMOTE_HOST_ID'],
            key: env['PI_KIT_REMOTE_CONNECTOR_KEY'],
          }
        : undefined,
    cloudWorkspace:
      env['PI_KIT_WORKSPACE'] === '1'
        ? {
            projects: (env['PI_KIT_WORKSPACE_PROJECTS'] ?? '').split(',').map((name) => name.trim()),
            gitOrigin: env['PI_KIT_WORKSPACE_GITHUB_ORIGIN'],
          }
        : undefined,
    runnerWorkspace: env['PI_KIT_RUNNER_WORKSPACE'] || undefined,
    searchPath: env['PATH'],
    agentDir: agentDirOf(env),
    shutdown,
  };
}
