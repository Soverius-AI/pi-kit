import { fuzzyFilter } from './fuzzy';
import { z } from 'zod';

/** The command registry served by `GET /api/threads/:id/commands`. */

export const CommandSourceSchema = z.enum(['skill', 'prompt', 'extension', 'builtin']);
/** `prompt`: the composer sends the raw text through AG-UI and pi expands it. `action`: the UI dispatches it locally. */
export const CommandKindSchema = z.enum(['prompt', 'action']);

export const CommandSchema = z
  .object({
    /** Without the leading slash, e.g. `skill:pdf-tools`, `review`, `compact`. */
    name: z.string(),
    description: z.string().optional(),
    source: CommandSourceSchema,
    kind: CommandKindSchema,
    argumentHint: z.string().optional(),
    /** Where it comes from, for the badge: `user`, `project`, or the extension / package name. */
    origin: z.string().optional(),
    disabled: z.boolean().optional(),
    disabledReason: z.string().optional(),
    /** Prompt templates only: the template's frontmatter has `suggested: true`, so the composer offers it as a suggestion pill. */
    suggested: z.boolean().optional(),
    /** The pill's title (`suggestion-title` in the frontmatter); the command name when absent. */
    suggestionTitle: z.string().optional(),
  })
  .meta({ id: 'Command' });
export type Command = z.infer<typeof CommandSchema>;
export type CommandSource = z.infer<typeof CommandSourceSchema>;

/** Shared Pi and pi-kit commands, including disabled actions shown by clients. */
interface Action {
  name: string;
  description?: string;
  argumentHint?: string;
  shortcut?: boolean;
  insert?: boolean;
  piOnly?: boolean;
  localOnly?: boolean;
  noCloud?: boolean;
  noPeer?: boolean;
}
export const BUILTINS: readonly (Action & { description: string })[] = [
  { name: 'settings', description: 'Open settings menu', argumentHint: '[section]' },
  { name: 'model', description: 'Select model (opens selector UI)', argumentHint: '<provider/model>' },
  {
    name: 'side',
    shortcut: true,
    piOnly: true,
    noCloud: true,
    description: 'Reopen a saved side conversation',
    argumentHint: '[tools] [new <question>|id [question]|send id|delete id]',
  },
  {
    name: 'stash',
    shortcut: true,
    description: 'Save or restore a prompt in this thread',
    argumentHint: '[save <text>|list|pop [number]|drop <number>]',
  },
  {
    name: 'btw',
    piOnly: true,
    noCloud: true,
    description: 'Ask a temporary question about this conversation',
    argumentHint: '<question>',
  },
  { name: 'undo', piOnly: true, noCloud: true, description: 'Preview and undo the last turn and its file changes' },
  { name: 'redo', piOnly: true, noCloud: true, description: 'Preview and restore an undone turn' },
  { name: 'tree', shortcut: true, description: 'Navigate session tree (switch branches)' },
  { name: 'thinking', description: 'Set thinking level', argumentHint: '<level>' },
  { name: 'scoped-models', localOnly: true, description: 'Enable/disable models for Ctrl+P cycling' },
  {
    name: 'export',
    localOnly: true,
    noCloud: true,
    description: 'Export session (HTML default, or specify path: .html/.jsonl)',
    argumentHint: '[path]',
  },
  {
    name: 'import',
    insert: true,
    localOnly: true,
    noCloud: true,
    description: 'Import and resume a session from a JSONL file',
    argumentHint: '<path>',
  },
  { name: 'share', description: 'Share session as a secret GitHub gist' },
  { name: 'bug', description: 'Report a bug to the Pi developers', argumentHint: '<description>' },
  { name: 'copy', shortcut: true, description: 'Copy last agent message to clipboard' },
  { name: 'name', insert: true, description: 'Set session display name', argumentHint: '[name]' },
  { name: 'session', description: 'Show session info and stats' },
  { name: 'cost', description: 'Show usage and cost by model and by turn' },
  { name: 'changelog', description: 'Show changelog entries' },
  { name: 'hotkeys', shortcut: true, description: 'Show all keyboard shortcuts' },
  { name: 'fork', shortcut: true, piOnly: true, description: 'Create a new fork from a previous user message' },
  { name: 'clone', piOnly: true, description: 'Duplicate the current session at the current position' },
  { name: 'trust', insert: true, noCloud: true, description: 'Save project trust decision for future sessions' },
  { name: 'login', localOnly: true, description: 'Configure provider authentication', argumentHint: '<provider>' },
  { name: 'logout', localOnly: true, description: 'Remove provider authentication' },
  { name: 'new', shortcut: true, description: 'Start a new session' },
  {
    name: 'compact',
    piOnly: true,
    description: 'Manually compact the session context',
    argumentHint: '[instructions]',
  },
  { name: 'resume', description: 'Resume a different session' },
  {
    name: 'reload',
    piOnly: true,
    noCloud: true,
    description: 'Reload keybindings, extensions, skills, prompts, themes, and context files',
  },
  { name: 'quit', insert: true, description: 'Quit pi-kit' },
  {
    name: 'llama',
    localOnly: true,
    description: 'Manage local models, Hugging Face downloads and llama-swap configuration',
  },
  // pi-kit's own: the sidebar's projects, the attendant and the first-run setup.
  { name: 'setup', localOnly: true, description: 'Open the setup: sign in, add a key or a local model, pick defaults' },
  {
    name: 'connect',
    localOnly: true,
    description: 'Connect Linear, GitHub, Slack, Notion and more: remote MCP servers with a one-click sign-in',
  },
  { name: 'project', description: 'Open the menu of the current project: new thread, fold, hide, move' },
  {
    name: 'worktree',
    shortcut: true,
    description:
      'Start a thread in its own git worktree (new), or sync it with its base branch and merge it back (sync, merge)',
    argumentHint: '[new|sync|merge]',
  },
  {
    name: 'attendant',
    localOnly: true,
    description: 'Turn the attendant on or off for this project (activity: open what it did)',
    argumentHint: '[on|off|activity]',
  },
];

/** Built-ins the app does not implement: they stay in the menu, visibly disabled. */
export const UNAVAILABLE: Readonly<Record<string, string>> = {
  share: 'Out of scope for pi-kit v1.',
  bug: 'Out of scope for pi-kit v1.',
};

/** Prefer literal matches in either palette, with subsequence matching as fallback. */
export function filterCommands<T>(items: readonly T[], query: string, name: (item: T) => string) {
  const q = query.replace(/^\//, '').trim().toLowerCase();
  const contains = items.filter((c) => name(c).toLowerCase().includes(q));
  return fuzzyFilter(contains.length ? contains : items, q, name);
}

// Only actions declared here can be selected as local commands in the terminal.
export const consoleCommands: readonly Action[] = [
  ...BUILTINS,
  { name: 'palette' },
  { name: 'packages', shortcut: true, localOnly: true, noCloud: true, description: 'Manage project and user packages' },
  { name: 'theme', shortcut: true, description: 'Select accent, code and muted colors' },
  { name: 'transfer', shortcut: true, noPeer: true, description: 'Preview and copy a thread' },
  { name: 'tabs', shortcut: true, description: 'Switch, close or reopen tabs' },
  { name: 'diff', shortcut: true, description: 'Open the last diff scope' },
  { name: 'browser' },
  { name: 'artifacts' },
  { name: 'terminal', localOnly: true, noCloud: true, description: 'Attach shell, open pane or kill shell' },
  { name: 'protection', piOnly: true, localOnly: true },
  { name: 'engine', localOnly: true },
  { name: 'options', localOnly: true },
  { name: 'back' },
  { name: 'files', shortcut: true },
  { name: 'pin' },
  { name: 'archive' },
  { name: 'unarchive' },
  { name: 'archived' },
  { name: 'delete', insert: true, noCloud: true },
  { name: 'inbox', shortcut: true },
  { name: 'search', shortcut: true },
  { name: 'edit' },
  { name: 'regenerate' },
  { name: 'feedback', insert: true },
  { name: 'label', insert: true, piOnly: true },
  { name: 'detach' },
  { name: 'machine', shortcut: true, description: 'Switch machine and project' },
  { name: 'attach', insert: true },
  { name: 'literal', insert: true },
  { name: 'clear', insert: true },
  { name: 'help' },
  { name: 'sync' },
  { name: 'stats' },
  { name: 'follow', insert: true, piOnly: true },
  { name: 'tools' },
  { name: 'stop', insert: true },
  { name: 'answer', insert: true },
  { name: 'cancel', insert: true },
  { name: 'switch' },
  { name: 'turns', shortcut: true },
  { name: 'queue', piOnly: true },
  { name: 'context' },
  { name: 'skills', shortcut: true, piOnly: true },
  { name: 'actions', shortcut: true, piOnly: true },
  { name: 'paste' },
  { name: 'editor' },
  { name: 'changes', shortcut: true, description: 'Review thread, worktree, outcome, last, base or combined changes' },
  { name: 'review', shortcut: true, description: 'Preview, edit or attach review comments' },
  { name: 'agents', shortcut: true, description: 'Manage or watch background agents' },
  { name: 'mcp', localOnly: true },
  { name: 'open' },
  { name: 'cloud' },
  { name: 'reasoning' },
  { name: 'preview' },
  { name: 'learn', localOnly: true },
  { name: 'learned', localOnly: true },
  { name: 'voice', shortcut: true, localOnly: true },
  { name: 'rooms', shortcut: true },
  { name: 'devices', shortcut: true, noCloud: true },
  { name: 'conflicts' },
  { name: 'keys', description: 'Bind a shortcut or key sequence' },
  { name: 'cards', shortcut: true },
  { name: 'debug' },
  { name: 'verbosity', shortcut: true, description: 'Group tool calls or show full output' },
];
const actions = new Map(consoleCommands.map((action) => [action.name, action]));
/** Presentation hints. The service authorizes every operation independently. */
export function commandBlock(name: string, at: { console?: 'local' | 'cloud' | 'paired'; acp?: boolean } = {}) {
  const action = actions.get(name);
  if (at.console === 'cloud' && action?.noCloud) return 'Unavailable through the Cloud workbench. Use /open.';
  if (at.acp && action?.piOnly) return 'This command requires the Pi engine.';
  if (at.console && at.console !== 'local' && (action?.localOnly || (at.console === 'paired' && action?.noPeer)))
    return 'Requires the local service. Use /open for the desktop workbench.';
  return Object.hasOwn(UNAVAILABLE, name) ? UNAVAILABLE[name] : undefined;
}
