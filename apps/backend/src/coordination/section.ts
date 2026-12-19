import { LEASE_TTL_MS } from '../db/leases';

/** One agent that works next to the thread in the same folder, or in a worktree of the same repository. */
export interface OtherAgent {
  title: string;
  /** `terminal`: the pi command line, found from its session file (no lease details). */
  state: 'running' | 'idle' | 'waiting' | 'terminal';
  relation: 'same-folder' | 'worktree';
  branch: string | null;
  /** Files it edited in the last 30 minutes, newest first. */
  files: { path: string; at: number }[];
  /** For the command line: when its session file last changed. */
  lastActiveAt?: number;
}

export const SECTION_TITLE = 'Other agents in this workspace';

/** At most this many files are named per agent; the rest is counted. */
const FILES_PER_AGENT = 8;

/** A fixed edit time keeps an unchanged snapshot identical across requests. */
function time(at: number): string {
  return new Date(at).toISOString().slice(11, 16) + ' UTC';
}

const STATE_WORD: Record<OtherAgent['state'], string> = {
  running: 'running',
  idle: 'idle',
  waiting: 'waiting for input',
  terminal: 'pi in a terminal',
};

/** Live workspace data only. The coordination extension keeps the conflict rules in the fixed system prompt. */
export function buildSection(agents: readonly OtherAgent[]): string | undefined {
  if (agents.length === 0) return undefined;
  const lines: string[] = [
    SECTION_TITLE,
    `Workspace snapshot from pi-kit. Edits in the last ${LEASE_TTL_MS / 60_000} minutes are advisory.`,
  ];
  for (const agent of agents) {
    const where =
      agent.relation === 'same-folder'
        ? 'this same folder'
        : `its own worktree${agent.branch ? ` (branch ${agent.branch})` : ''}`;
    const head =
      agent.state === 'terminal'
        ? `- ${JSON.stringify(agent.title)} (${STATE_WORD.terminal}, ${where}${agent.lastActiveAt ? `, last active ${time(agent.lastActiveAt)}` : ''})`
        : `- ${JSON.stringify(agent.title)} (${STATE_WORD[agent.state]}, ${where})`;
    if (agent.state === 'terminal') {
      lines.push(`${head}: no file details.`);
    } else if (agent.files.length === 0) {
      lines.push(`${head}: no recent edits.`);
    } else {
      const shown = agent.files.slice(0, FILES_PER_AGENT).map((f) => `${f.path} (${time(f.at)})`);
      const more = agent.files.length - shown.length;
      lines.push(`${head}: edited ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`);
    }
  }
  return lines.join('\n');
}

/** What another thread did to a file, as a lease says it. */
export interface OtherLease {
  threadId: string;
  title: string;
  path: string;
  at: number;
}

export interface Notice {
  path: string;
  titles: string[];
  at: number;
  text: string;
}

/**
 * The notices for the next turn boundary: for every file this thread read or edited (`touched`, when it last did) that another thread edited after
 * that, and that the model was not already told about (`told`: the activity time the last notice for the file was about). One notice per file: several
 * threads that changed the same file are named in one line, and the same change is never announced twice. A file this thread read again after the change
 * needs no notice (its `touched` time is newer).
 */
export function computeNotices(input: {
  touched: ReadonlyMap<string, number>;
  leases: readonly OtherLease[];
  told: ReadonlyMap<string, number>;
}): Notice[] {
  const byPath = new Map<string, OtherLease[]>();
  for (const lease of input.leases) {
    const mine = input.touched.get(lease.path);
    if (mine === undefined || lease.at <= mine || lease.at <= (input.told.get(lease.path) ?? 0)) continue;
    byPath.set(lease.path, [...(byPath.get(lease.path) ?? []), lease]);
  }
  return [...byPath.entries()]
    .map(([path, leases]) => {
      const titles = [...new Set(leases.map((l) => l.title))];
      const names = titles.map((t) => `*${t}*`);
      const who = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
      return {
        path,
        titles,
        at: Math.max(...leases.map((l) => l.at)),
        text: `${who} changed \`${path}\` since you last read it.`,
      };
    })
    .sort((a, b) => a.at - b.at || a.path.localeCompare(b.path));
}
