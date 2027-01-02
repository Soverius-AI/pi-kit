import { Terminal as ShellScreen } from '@xterm/headless';
import { clean, viewDiff, promptLine } from './viewer.ts';
import { spawnSync } from 'node:child_process';
import { externalEdit, workbench } from './workbench.ts';
import { renameSync, writeFileSync, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, posix, win32, resolve, extname, isAbsolute, relative, sep } from 'node:path';
import { parseArgs, styleText } from 'node:util';
import { contentToText, type Message, type RunAgentParameters } from '@ag-ui/client';
import {
  TUI_KEYBINDINGS,
  getKeybindings,
  getNativeClipboard,
  wrapTextWithAnsi,
  truncateToWidth,
  CombinedAutocompleteProvider,
  Container,
  Editor,
  SelectList,
  type SelectItem,
  matchesKey,
  parseKey,
  isKeyRelease,
  decodePrintableKey,
  type KeyId,
  ProcessTerminal,
  type TUI,
  type Component,
  TuiMainScreen,
  Image,
  getCapabilities,
  Text,
  TuiAltScreen,
  Markdown,
} from '@earendil-works/pi-tui';
import {
  cardContent,
  toolGroup,
  buildTranscript,
  indexTurns,
  GENUI_ACTIVITY_TYPES,
} from '@pi-kit/agent-client/transcript';
import {
  packageActions,
  sessionActions,
  connectorActions,
  restoreChips,
  recoverStoppedQueue,
  editQueue,
  appendToDraft,
  workspaceActions,
  userContent,
  interruptAnswer,
  liveUpdate,
  matchModel,
  ReviewConflict,
  OrderedSends,
  promptMessage,
  promptProps,
  resolveSlash,
  type HarnessChoices,
  harnessPropsFor,
  observePrompt,
  sendQueued,
  PromptStash,
  sideConversation,
  retainReplays,
  type ThreadCheckpoint,
  threadAgent,
  reconnectingEvents,
  RunRejoin,
  STATUS_RETRY_MS,
} from '@pi-kit/agent-client';
import {
  type BgAgent,
  type TerminalEvent,
  acpProvidersList,
  peersList,
  workspacesGit,
  secretsRedactionConfig,
  type Command,
  type SessionStats,
  type ReviewComment,
  type ComposerRegistration,
  type ThreadDetail,
  sessionChangelog,
  sessionContext,
  composerComplete,
  treeGet,
  worktreeState,
  worktreeSync,
  worktreeAbort,
  worktreeMerge,
  worktreeBranch,
  worktreeHandoff,
  worktreeRemove,
  bgAgentsList,
  bgAgentsMessage,
  bgAgentsAnswer,
  bgAgentsStop,
  bgAgentsResume,
  bgAgentsRemove,
  settingsValues,
  settingsPatch,
  mcpOverview,
  mcpEnabled,
  mcpReconnect,
  mcpLogin,
  mcpLogout,
  attendantStatus,
  workspacesPatchWorkspace,
  workspacesWorkspaces,
  settingsOverview,
  settingsLogout,
  connectorsCatalog,
  connectorsConnect,
  attendantRun,
  localRuntimeStatus,
  settingsKeybindings,
  localRuntimeModels,
  localRuntimeRemoveModel,
  localRuntimeDownload,
  localRuntimeStart,
  localRuntimeStop,
  sessionStats,
  threadsCreate,
  threadsGet,
  threadsList,
  settingsDecide,
  settingsTrustState,
  threadsEvents,
  sessionBash,
  sessionAbortBash,
} from '@pi-kit/api/generated';
import {
  unwrap,
  readNdjson,
  availableMachines,
  selectMachine,
  checkOwner,
  peerBaseUrl,
  type Machine,
  machineProjects,
} from '@pi-kit/api/transport';
import {
  initialPlan,
  placementOf,
  approvedReview,
  buildReviewMessage,
  withChip,
  withoutChip,
  threadFolder,
  commentRef,
  commentCount,
  snippetOf,
  pinnedChips,
  chipKey,
  withPinToggled,
  readPinnedChips,
  sortThreads,
  latestBranchEntry,
  type BranchIntent,
  treeFilter,
  inboxPriority,
  consoleCommands,
  filterCommands,
  PiTurnUsageContentSchema,
  chipOfCommand,
  MAX_COMPOSER_CHIPS,
  queueItems,
  type ComposerChip,
  type ThreadHydrationView,
  compileUserPatterns,
  DEFAULT_REDACTION,
  fileRefsOf,
  parsePiCustomEvent,
  PiBashContentSchema,
  PiDialogRequestSchema,
  PiDiffContentSchema,
  PiWidgetContentSchema,
  PiSkillsContentSchema,
  PiReviewContentSchema,
  PiToolContentSchema,
  redact,
  REPLAY_RESET_EVENT,
  commandBlock,
  type ChangeSource,
  branchSource,
  commentSource,
  editableSource,
  ThinkingLevelSchema,
  THREAD_HYDRATION_EVENT,
  type ThreadHydration,
  ThreadsEventSchema,
  type ThreadsEvent,
} from '@pi-kit/protocol';
import { confirmTransfer, RemoteTransferPreviewSchema, RemoteTransferReceiptSchema } from '@pi-kit/remote-protocol';
import { callHost, type BackendEndpoint, type CliContext, type ConsoleMachine } from '@pi-kit/service-host';

const usage =
  'pi-kit console [--machine <name|id|cloud:name>] [folder | --resume <thread-id> | --continue | --list] [--tui-mode fullscreen|regular]';
const help = (names: string[]) =>
  [
    'Enter sends or steers · Shift+Enter newline · ↑ history · @file#10-20 context',
    'Drop images or project text files · PgUp/PgDn scroll · Ctrl+End follows · Ctrl+C stops or exits',
    'Alt+P palette · Alt+S stash · Alt+←/→ tabs · /hotkeys · /machine [name|id] · /resume [id]',
    '/changes [thread|worktree|outcome|last|base|combined] · /tree raw · /terminal pane · Ctrl+] detach',
    names.map((name) => '/' + name).join(' · '),
  ].join('\n');
const accents = ['cyan', 'green', 'magenta', 'yellow', 'blue', 'white', 'mono'] as const;
type Tone = (typeof accents)[number];
let theme = 'cyan',
  primary: Tone = 'cyan',
  codeTone: Tone = 'cyan',
  muted: Tone = 'mono';
function colors(setting: string) {
  const tones = setting.split(/\s+/).map((s) => accents.find((a) => a === s));
  if (!tones[0] || tones.length > 3 || tones.includes(undefined))
    throw new Error('Use /theme <accent> [code] [muted] · ' + accents.join(' '));
  theme = setting;
  primary = tones[0];
  codeTone = tones[1] ?? primary;
  muted = tones[2] ?? 'mono';
}
const paint = (tone: Tone, s: string) => styleText(tone === 'mono' ? 'bold' : tone, s);
const accent = (s: string) => paint(primary, s);
const dim = (s: string) => styleText('dim', muted === 'mono' ? s : paint(muted, s));
const wordmark = String.raw`           _           __    _ __
    ____  (_)         / /__ (_) /_
   / __ \/ /  ____   / //_// / __/
  / /_/ / /  /___/  / ,<  / / /_
 / .___/_/         /_/|_|/_/\__/
/_/`.split('\n');

function welcome(width: number, height: number, regular: boolean) {
  if (width < 12) return [];
  const pad = (size: number) => ' '.repeat(Math.floor((width - size) / 2));
  if (width < 38 || height < wordmark.length) return [pad(9) + accent('>_ pi-kit')];
  const hints = '/resume   /machine   /help';
  const lines = wordmark.map((line) => pad(34) + styleText('bold', line.slice(0, 19)) + accent(line.slice(19)));
  if (height >= lines.length + 2) lines.push('', pad(hints.length) + dim(hints));
  if (regular) return height >= lines.length + 2 ? ['', ...lines, ''] : lines;
  return [...Array<string>(Math.floor((height - lines.length) / 2)).fill(''), ...lines];
}

const markdown = {
  heading: accent,
  link: accent,
  linkUrl: dim,
  code: (s: string) => paint(codeTone, s),
  codeBlock: (text: string) => text,
  codeBlockBorder: dim,
  quote: dim,
  quoteBorder: dim,
  hr: dim,
  listBullet: accent,
  bold: (s: string) => styleText('bold', s),
  italic: (s: string) => styleText('italic', s),
  strikethrough: (s: string) => styleText('strikethrough', s),
  underline: (s: string) => styleText('underline', s),
};

// The nested PTY speaks ordinary terminal input, even when the outer TUI negotiated CSI-u.
function shellKey(key: string) {
  if (matchesKey(key, 'ctrl+]')) return '\x1d';
  if (!key.startsWith('\x1b[')) return key;
  if (!/^[\d:;]+u$/.test(key.slice(2))) return key.replace(/\[([\d;]+):[12]([A-Z~])$/, '[$1$2');
  const id = parseKey(key);
  if (!id) return decodePrintableKey(key);
  const name = id.split('+').at(-1) ?? '';
  const specials: Record<string, string> = { enter: '\r', escape: '\x1b', backspace: '\x7f', tab: '\t', space: ' ' };
  let text = specials[name] ?? decodePrintableKey(key) ?? (name.length === 1 ? name : '');
  if (id.includes('ctrl+') && /^[a-z@-_\x20]$/i.test(text))
    text = String.fromCharCode(text.toUpperCase().charCodeAt(0) & 31);
  else if (id.includes('shift+') && name === text) text = text.toUpperCase();
  return id.includes('alt+') && text ? '\x1b' + text : text;
}

const reason = (error: unknown) =>
  error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error);

function row(message: Message, expanded: boolean, reasoning: boolean, display: (s: string) => string): string {
  const clip = (raw: string) => {
    const s = display(raw);
    return expanded || s.length <= 480 ? s : s.slice(0, 480) + '…  /tools';
  };
  if (message.role === 'activity') {
    const { activityType, content } = message;
    if (activityType === 'pi.bash') {
      const bash = PiBashContentSchema.safeParse(content).data;
      if (!bash) return '';
      return `$ ${display(bash.command)}  ·  ${bash.running ? 'running' : bash.cancelled ? 'cancelled' : 'exit ' + bash.exitCode}\n${clip(bash.output)}`;
    }
    if (activityType === 'pi.diff') {
      const diff = PiDiffContentSchema.safeParse(content).data;
      if (!diff) return '';
      return `Δ ${display(diff.path)}\n${clip(diff.hunks.flatMap((h) => h.lines).join('\n'))}`;
    }
    if (activityType === 'pi.tool') {
      const tool = PiToolContentSchema.safeParse(content).data;
      if (!tool) return '';
      return display(
        `  ${tool.toolName} · ${tool.status} ${tool.durationMs === undefined ? '' : tool.durationMs + ' ms'} ${tool.progress ?? ''}`,
      );
    }
    if (GENUI_ACTIVITY_TYPES.includes(activityType)) {
      const card = cardContent(activityType, content);
      return (
        '◆ Interactive view · /cards · /open in desktop' + (card.lines.length ? '\n' + clip(card.lines.join('\n')) : '')
      );
    }
    if (activityType === 'pi.turn_usage') {
      const meter = PiTurnUsageContentSchema.safeParse(content).data;
      return meter
        ? dim(
            display(
              [meter.model, meter.input + ' in', meter.output + ' out', '$' + meter.cost.toFixed(4)]
                .filter(Boolean)
                .join(' · '),
            ),
          )
        : '';
    }
    if (activityType === 'pi.compaction') return '── Context compacted ──';
    if (activityType === 'pi.branch_summary') return '── Branch summary ──';
    if (activityType === 'pi.skills')
      return clip(
        'Skills · ' +
          (PiSkillsContentSchema.safeParse(content)
            .data?.chips.map((c) => c.name)
            .join(' · ') ?? ''),
      );
    if (activityType === 'pi.review')
      return clip(
        PiReviewContentSchema.safeParse(content)
          .data?.comments.map((c) => commentRef(c) + '\n' + c.snippet + '\n↳ ' + c.text)
          .join('\n') ?? '',
      );
    if (activityType === 'pi.widget')
      return clip(PiWidgetContentSchema.safeParse(content).data?.lines.join('\n') ?? '');
    return '';
  }
  if (message.role === 'tool') return clip(contentToText(message.content));
  if (message.role === 'user') {
    const images = Array.isArray(message.content) ? message.content.filter((part) => part.type === 'image').length : 0;
    return '\n› ' + display(contentToText(message.content)) + (images ? '  [images: ' + images + ']' : '');
  }
  if (message.role === 'reasoning') return reasoning ? display(contentToText(message.content)) : '';
  if (message.role !== 'assistant') return '';
  return [
    display(contentToText(message.content)),
    ...(message.toolCalls ?? []).map(({ function: fn }) => `↳ ${display(fn.name)} ${clip(fn.arguments)}`),
  ]
    .filter(Boolean)
    .join('\n');
}

// Search the displayed text so wrapping and Markdown formatting count towards the scroll offset.
function matchRow(lines: readonly string[], query: string) {
  const text = lines.map((line) => clean(line).trim().toLowerCase()).join('\n');
  const hit = text.replace(/\s/g, ' ').indexOf(query.toLowerCase());
  return hit < 0 ? 0 : text.slice(0, hit).split('\n').length - 1;
}

// Keep a bottom anchor in message coordinates. Only visible rows are formatted, including
// after a cold hydration. The AG-UI transcript remains the source of truth for scrolling.
class Transcript {
  private cache = new Map<string, { source: string; component: Text | Markdown }>();
  private media = new Map<string, { data: string; mimeType: string; image: Image }>();
  private formatted = new WeakMap<Message, string>();
  private flags = '';
  invalidate() {
    this.formatted = new WeakMap();
    this.cache.clear();
    this.media.clear();
  }
  private end?: number;
  private skip = 0;
  expanded = false;
  compact = false;
  reasoning = false;
  private search = '';
  jump(index: number, query = '') {
    this.search = query;
    this.end = index;
    this.skip = 0;
    this.cache.clear();
  }

  scroll(lines: number) {
    if (lines === Infinity) {
      this.end = undefined;
      this.skip = 0;
    } else this.skip -= lines;
  }

  render(messages: Message[], width: number, height: number, show: (s: string) => string) {
    const next = new Map<string, { source: string; component: Text | Markdown }>();
    const media: typeof this.media = new Map();
    const flags = String(this.expanded) + this.reasoning + this.compact;
    if (flags !== this.flags) {
      this.invalidate();
      this.flags = flags;
    }
    const settled = height === Infinity ? messages.findLastIndex((m) => m.role === 'user') : -1;
    const imageRows = new WeakMap<readonly string[], [number, number][]>();
    // A graphics escape reserves multiple cells. Never draw only part of it across a viewport edge.
    const windowOf = (block: readonly string[], from: number, to = block.length) => {
      const part = block.slice(from, to);
      for (const [a, b] of imageRows.get(block) ?? []) {
        if (b <= from || a >= to || (from <= a && b <= to)) continue;
        const i = Math.max(0, a - from);
        part.fill('', i, Math.min(part.length, b - from));
        part[i] = width >= 7 ? '[image]' : '…';
      }
      return part;
    };
    const render = (i: number) => {
      const m = messages[i];
      const raw =
        (this.compact ? toolGroup(messages, i) : undefined) ??
        (i < settled ? this.formatted.get(m) : undefined) ??
        row(m, this.expanded, this.reasoning, show);
      if (i < settled) this.formatted.set(m, raw);
      if (!raw) return [];
      const rich = m.role === 'assistant' && !m.toolCalls?.length;
      const source = rich ? raw : m.role === 'user' ? accent(raw) : dim(raw);
      let entry = this.cache.get(m.id);
      if (!entry || entry.component instanceof Markdown !== rich) {
        entry = { source, component: rich ? new Markdown(source, 1, 0, markdown) : new Text(source, 1, 0) };
      } else if (entry.source !== source) {
        entry.component.setText(source);
        entry.source = source;
      }
      next.set(m.id, entry);
      const lines = entry.component.render(width);
      if (!getCapabilities().images) return lines;
      const images =
        m.role === 'user'
          ? userContent(m).images
          : m.role === 'activity' && m.activityType === 'pi.tool'
            ? PiToolContentSchema.safeParse(m.content).data?.images
            : undefined;
      if (!images?.length) return lines;
      const block = [...lines];
      const ranges: [number, number][] = [];
      images.forEach(({ data, mimeType }, n) => {
        const key = m.id + ':' + n;
        let item = this.media.get(key);
        if (!item || item.data !== data || item.mimeType !== mimeType) {
          if (
            typeof data !== 'string' ||
            data.length > 14 * 1024 * 1024 ||
            !/^image\/(png|jpeg|gif|webp)$/.test(mimeType) ||
            !/^[a-zA-Z0-9+/]+=*$/.test(data)
          )
            return;
          item = {
            data,
            mimeType,
            image: new Image(data, mimeType, { fallbackColor: dim }, { maxWidthCells: 54, maxHeightCells: 10 }),
          };
        }
        media.set(key, item);
        const first = block.length;
        block.push(...item.image.render(width));
        ranges.push([first, block.length]);
      });
      imageRows.set(block, ranges);
      return block;
    };
    if (height === Infinity) {
      // Native scrollback needs the full sequence. Flatten in forward order, avoiding repeated front insertions.
      const lines = messages.flatMap((_, i) => render(i));
      this.cache = next;
      this.media = media;
      return lines;
    }
    const last = messages.length - 1;
    let end = Math.min(this.end ?? last, last);
    if (this.search && end >= 0) {
      const block = render(end);
      this.skip = Math.max(0, block.length - matchRow(block, this.search) - Math.ceil(height / 2));
      this.search = '';
    }
    while (this.skip < 0 && end < last) this.skip += render(++end).length;
    this.skip = Math.max(0, this.skip);
    const lines: string[] = [];
    const following = end === last && this.skip === 0;
    let i = end;
    while (i >= 0 && lines.length < height) {
      const block = render(i--);
      if (this.skip >= block.length) {
        this.skip -= block.length;
        end = i;
      } else {
        lines.unshift(
          ...windowOf(block, Math.max(0, block.length - this.skip - height + lines.length), block.length - this.skip),
        );
        break;
      }
    }
    while (i >= 0 && lines.length < height) {
      const block = render(i--);
      lines.unshift(...windowOf(block, Math.max(0, block.length + lines.length - height)));
    }
    // Clamp a page-up past the first row and fill the remainder below it.
    if (lines.length < height) {
      if (end < 0) this.skip = 0;
      if (end >= 0 && this.skip) {
        const block = render(end);
        const more = windowOf(block, block.length - this.skip, block.length - this.skip + height - lines.length);
        this.skip -= more.length;
        lines.push(...more);
      }
      while (end < last && lines.length < height) {
        const block = render(++end);
        this.skip = Math.max(0, block.length - (height - lines.length));
        lines.push(...windowOf(block, 0, height - lines.length));
      }
    }
    this.end = following || (end === last && !this.skip) ? undefined : end;
    this.cache = next;
    this.media = media;
    return lines;
  }
}

// Terminals deliver file drops as paths, often shell-quoted, or as a list of file: URIs.
// Never evaluate the paste as shell syntax. A drop only stages attachments for the next prompt.
function dropPaths(value: string) {
  const raw = value.trim();
  if (raw.includes('\0') || raw.length > 32768 || !/^(?:['"]?(?:file:\/\/|\/|[A-Za-z]:[\\/]))/.test(raw)) return [];
  if (isAbsolute(raw) && existsSync(raw)) return [raw];
  const tokens = raw.match(/(?:'[^']*'|"[^"]*"|\\.|[^\s'"\\])+/g) ?? [];
  const paths = tokens.map((token) => {
    const path = token.replace(/'([^']*)'|"([^"]*)"|\\([\s'"()\\$&;])/g, (_, a, b, c) => a ?? b ?? c);
    return path.startsWith('file://') ? fileURLToPath(path) : path;
  });
  return paths.length && paths.every((path) => isAbsolute(path) && existsSync(path)) ? paths : [];
}

const shortcuts = {
  'ctrl+r': '/resume',
  'alt+p': '/palette',
  'alt+right': '/tabs next',
  'alt+left': '/tabs prev',
  'ctrl+tab': '/tabs next',
  'alt+w': '/tabs close',
  'alt+r': '/tabs reopen',
  'alt+z': '/undo',
  'alt+shift+z': '/redo',
  'ctrl+shift+tab': '/tabs prev',
  'ctrl+l': '/model',
  'shift+tab': '/thinking next',
  'ctrl+p': '/model next',
  'ctrl+o': '/tools',
  'ctrl+t': '/reasoning',
  'ctrl+g': '/editor',
  'ctrl+v': '/paste',
  'ctrl+x': '/copy',
  'alt+up': '/queue edit',
} as const;

// OS helpers only see data on explicit clipboard actions. Never interpolate clipboard contents into a shell.
async function clipboard(text?: string) {
  const native = getNativeClipboard();
  if (text !== undefined && native?.setText) {
    await native.setText(text);
    return;
  }
  if (text === undefined) {
    const image = await native?.getImage();
    if (image) return Buffer.from(image);
  }
  const copy = text !== undefined;
  const commands =
    process.platform === 'darwin'
      ? copy
        ? [['pbcopy']]
        : [['osascript', '-e', 'set img to the clipboard as «class PNGf»', '-e', 'return img']]
      : process.platform === 'win32'
        ? [
            [
              'powershell.exe',
              '-NoProfile',
              '-STA',
              '-Command',
              copy
                ? 'Set-Clipboard -Value ([Console]::In.ReadToEnd())'
                : 'Add-Type -AssemblyName System.Windows.Forms; $i=[Windows.Forms.Clipboard]::GetImage(); if ($i) { $i.Save([Console]::OpenStandardOutput(),[Drawing.Imaging.ImageFormat]::Png) }',
            ],
          ]
        : copy
          ? [['wl-copy'], ['xclip', '-selection', 'clipboard']]
          : [
              ['wl-paste', '--no-newline', '--type', 'image/png'],
              ['xclip', '-selection', 'clipboard', '-t', 'image/png', '-o'],
            ];
  for (const [bin, ...args] of commands) {
    const out = spawnSync(bin, args, {
      input: text,
      maxBuffer: 22 * 1024 * 1024,
      timeout: 4000,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    if (out.status !== 0) continue;
    if (copy) return;
    if (process.platform !== 'darwin') return out.stdout;
    const hex = /PNGf([a-fA-F0-9]+)/.exec(out.stdout.toString());
    if (hex) return Buffer.from(hex[1], 'hex');
  }
  throw new Error(
    copy ? 'No system clipboard available.' : 'No clipboard image. Drop a PNG, JPEG, GIF or WebP file instead.',
  );
}

const imageTypes = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
]);
type Attachment = { path: string; mimeType?: string; data?: string };
function attachment(path: string, cwd: string, remote: boolean): Attachment {
  const real = realpathSync(path);
  const local = remote ? '' : relative(realpathSync(cwd), real);
  const mimeType = imageTypes.get(extname(real).toLowerCase());
  if (remote && !mimeType)
    throw new Error('Use @path for files on the selected machine. Local drops support images only.');
  if (!mimeType && (isAbsolute(local) || local === '..' || local.startsWith('..' + sep)))
    throw new Error('Text files must be inside the project.');
  const stat = statSync(real);
  if (!stat.isFile() || !stat.size || stat.size > (mimeType ? 10 * 1024 * 1024 : 256 * 1024))
    throw new Error('Attach a nonempty file up to 256 KiB for text or 10 MiB for images.');
  const bytes = readFileSync(real);
  if (!mimeType) {
    if (bytes.includes(0)) throw new Error('Unsupported binary file.');
    return { path: local };
  }
  const header = bytes.subarray(0, 12).toString('latin1');
  if (
    !(mimeType === 'image/png'
      ? header.startsWith('\x89PNG\r\n\x1a\n')
      : mimeType === 'image/jpeg'
        ? header.startsWith('\xff\xd8\xff')
        : mimeType === 'image/gif'
          ? /^GIF8[79]a/.test(header)
          : /^RIFF[\s\S]{4}WEBP/.test(header))
  )
    throw new Error('The image does not match its file extension.');
  return { path, mimeType, data: bytes.toString('base64') };
}

const listTheme = { selectedPrefix: accent, selectedText: accent, description: dim, scrollInfo: dim, noMatch: dim };
type Draft = {
  text: string;
  attachments: Map<string, Attachment>;
  skills: ComposerChip[];
  review: ReviewComment[];
  branch?: BranchIntent | string;
  options: HarnessChoices;
};
type ConsoleOwner = Machine & { cloud?: true };
type SessionTab = { key: string; machine?: ConsoleOwner; id: string; folder: string; owner?: string; label: string };
type LiveView = Pick<ThreadHydrationView, 'queue' | 'retry' | 'compacting' | 'statuses' | 'liveContextTokens'> & {
  liveTokens: number;
  liveCost: number;
};
type Tabs = {
  scopes: Map<string, { source: ChangeSource; base?: string }>;
  replay: Record<string, ThreadCheckpoint & { visitedAt: number; live: LiveView; preview: string; title: string }>;
  stash: PromptStash;
  open: SessionTab[];
  closed: SessionTab[];
  marks: Map<string, Map<string, string>>;
};
type Destination = { machine?: ConsoleOwner; folder?: string; resume?: string; opened?: ThreadDetail };

function scoped(entry: BackendEndpoint, machine?: ConsoleOwner) {
  return machine && !machine.cloud && !machine.local
    ? { ...entry, url: peerBaseUrl(entry.url, machine.instanceId) }
    : entry;
}

const apiFor = ({ url, token }: BackendEndpoint) => ({ baseUrl: url, auth: token, throwOnError: true as const });
const machinesAt = async (entry: BackendEndpoint, signal?: AbortSignal) =>
  availableMachines((await peersList({ ...apiFor(entry), signal })).data);

async function redactionAt(api: ReturnType<typeof apiFor> & { signal?: AbortSignal }, remote: boolean) {
  try {
    return (await secretsRedactionConfig(api)).data.config;
  } catch (error) {
    if (remote || api.signal?.aborted) throw error;
    return DEFAULT_REDACTION;
  }
}

type Choose = (
  title: string,
  items: SelectItem[],
  commands?: boolean,
  resume?: boolean,
  initial?: number,
) => Promise<string | undefined>;
// Keep focus and cancellation on the overlay until the last network call settles.
async function withMenu<T>(tui: TUI, run: (choose: Choose, signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
  const controller = new AbortController();
  const { signal } = controller;
  const menu = new Container();
  let active: SelectList | undefined;
  let filter: ((key: string) => boolean) | undefined;
  const cancel = () => {
    controller.abort();
    active?.onCancel?.();
  };
  const loading = () => {
    menu.clear();
    menu.addChild(new Text(dim('Loading… · Esc cancel'), 1, 1));
    tui.requestRender();
  };
  loading();
  const overlay = tui.showOverlay(
    Object.assign(menu, {
      handleInput: (key: string) => {
        if (matchesKey(key, 'escape') || matchesKey(key, 'ctrl+c') || matchesKey(key, 'ctrl+d')) cancel();
        else if (!filter?.(key)) active?.handleInput(key);
      },
    }),
    { width: '100%' },
  );
  const choose: Choose = async (title, items, commands, resume, initial) => {
    signal.throwIfAborted();
    if (!items.length) throw new Error('No entries available.');
    let query = '',
      sort = false,
      named = false;
    const { promise, resolve } = Promise.withResolvers<string | undefined>();
    const update = () => {
      const visible = resume && named ? items.filter((i) => i.value.startsWith('+')) : items;
      const rows = commands
        ? filterCommands(items, query, (c) => c.value.slice(1))
        : query
          ? visible.filter((i) => (i.label + ' ' + (i.description ?? '')).toLowerCase().includes(query.toLowerCase()))
          : [...visible];
      if (sort) rows.sort((a, b) => a.label.replace(/^[●★◆ ]+/, '').localeCompare(b.label.replace(/^[●★◆ ]+/, '')));
      const list = new SelectList(rows, Math.max(1, Math.min(18, process.stdout.rows - 8)), listTheme, {
        maxPrimaryColumnWidth: Math.max(
          16,
          Math.floor(process.stdout.columns * (rows.some((i) => i.description) ? 0.55 : 0.87)),
        ),
      });
      if (!query && initial) list.setSelectedIndex(initial);
      list.onCancel = () => resolve(undefined);
      list.onSelect = (item) => resolve(item.value);
      active = list;
      menu.clear();
      menu.addChild(new Text(accent(clean(title)) + (query ? '   / ' + clean(query) : ''), 1, 1));
      menu.addChild(list);
      menu.addChild(
        new Text(
          dim(
            resume
              ? 'Ctrl+S ' +
                  (sort ? 'recent' : 'A–Z') +
                  ' · Ctrl+N ' +
                  (named ? 'all' : 'named') +
                  ' · Ctrl+E rename · Ctrl+X delete · Enter open'
              : 'Type to filter · ↑ ↓ select · Enter open · Esc cancel',
          ),
          1,
          1,
        ),
      );
      tui.requestRender();
    };
    filter = (key) => {
      if (resume && (matchesKey(key, 'ctrl+e') || matchesKey(key, 'ctrl+x'))) {
        const id = active?.getSelectedItem()?.value;
        if (id) resolve((matchesKey(key, 'ctrl+e') ? 'rename:' : 'delete:') + id.replace(/^\+/, ''));
        return true;
      }
      if (resume && matchesKey(key, 'ctrl+s')) sort = !sort;
      else if (resume && matchesKey(key, 'ctrl+n')) named = !named;
      else if (matchesKey(key, 'backspace')) query = query.slice(0, -1);
      else if (key.length === 1 && key >= ' ' && key !== '\x7f') query += key;
      else return false;
      update();
      return true;
    };
    update();
    try {
      return await promise;
    } finally {
      active = undefined;
      filter = undefined;
      loading();
    }
  };
  process.on('SIGTERM', cancel);
  process.on('SIGHUP', cancel);
  try {
    return await run(choose, signal);
  } catch (error) {
    if (!signal.aborted) throw error;
    return undefined;
  } finally {
    process.off('SIGTERM', cancel);
    process.off('SIGHUP', cancel);
    controller.abort();
    overlay.hide();
  }
}

async function cloudTarget(ctx: CliContext, query?: string, signal?: AbortSignal, choose?: Choose) {
  const cloud = await callHost<ConsoleMachine[]>(ctx, 'console.directory', undefined, signal);
  if (!cloud.length) throw new Error('No other machines in the signed-in Cloud team.');
  const owners = cloud.map((m) => ({ instanceId: m.host, name: m.name, local: false, cloud: true as const }));
  const host = query
    ? selectMachine(owners, query).instanceId
    : await choose?.(
        'Cloud · select computer',
        cloud.map((m) => ({
          value: m.host,
          label: clean(m.name),
          description: (m.connected ? 'Online' : 'Offline') + ' · ' + m.host,
        })),
      );
  if (!host) return;
  const item = cloud.find((m) => m.host === host);
  const machine = owners.find((m) => m.instanceId === host);
  if (!machine || !item?.connected) throw new Error('Cloud machine is offline.');
  return { machine, item };
}

async function newCloudThread(ctx: CliContext, host: string, choose: Choose, signal: AbortSignal) {
  const projects = await callHost<string[]>(ctx, 'console.projects', { host }, signal);
  if (!projects.length) throw new Error('No approved Cloud projects. Configure one in desktop.');
  const project = await choose(
    'New Cloud thread · select project',
    projects.map((p) => ({ label: clean(p), value: p })),
  );
  if (!project) return;
  const ok = await choose('Create a thread in ' + clean(project) + '?', [
    { label: 'Cancel', value: '' },
    { label: 'Create', value: 'yes' },
  ]);
  if (!ok) return;
  const id = await callHost<string>(ctx, 'console.create', { host, project, title: 'New thread' }, signal);
  if (!id) throw new Error('Cloud thread creation failed.');
  return id;
}

async function cloudPicker(ctx: CliContext, choose: Choose, signal: AbortSignal, query?: string) {
  const selected = await cloudTarget(ctx, query, signal, choose);
  if (!selected) return;
  const { machine, item } = selected;
  const { host } = item;
  let threadId = await choose('Cloud · ' + clean(item.name), [
    ...item.threads.map((t) => ({ value: t.id, label: redact(clean(t.title || t.id)), description: t.id })),
    { value: ':new', label: 'New Cloud thread' },
    { value: '', label: 'Open machine in desktop' },
  ]);
  if (threadId === ':new') threadId = await newCloudThread(ctx, host, choose, signal);
  if (threadId === undefined) return;
  if (!threadId) {
    await callHost(ctx, 'console.open', { host }, signal);
    return;
  }
  const entry = await callHost<BackendEndpoint>(ctx, 'console.connect', { host }, signal);
  return openSession(entry, { machine, resume: threadId }, false, signal);
}

async function pickSession(tui: TUI, ctx: CliContext, query?: string): Promise<Session | undefined> {
  return withMenu(tui, async (choose, signal) => {
    if (query?.startsWith('cloud:')) return cloudPicker(ctx, choose, signal, query.slice(6));
    const entry = await callHost<BackendEndpoint>(ctx, 'backend', undefined, signal);
    signal.throwIfAborted();
    const api = { baseUrl: entry.url, auth: entry.token, signal };
    const available = await machinesAt(entry, signal);
    const machines = query ? [selectMachine(available, query)] : available;
    const items = machines.map((m) => ({
      value: m.instanceId,
      label: clean(m.name),
      description: (m.local ? 'Local' : 'Checking…') + ' · ' + m.instanceId,
    }));
    // Probe through the local entry only. Slow or offline peers never block the machine list.
    const loads = machines.map(async (m, i) => {
      try {
        const projects = await machineProjects(m, api);
        items[i].description = (m.local ? 'Local' : 'Online') + ' · ' + m.instanceId;
        return projects;
      } catch {
        items[i].description = 'Unavailable · ' + m.instanceId;
        return undefined;
      } finally {
        if (!signal.aborted) tui.requestRender();
      }
    });
    const id = query
      ? machines[0].instanceId
      : await choose('Select machine', [
          ...items,
          { value: 'cloud', label: 'Cloud directory', description: 'Resume on a team computer' },
        ]);
    if (id === 'cloud') {
      return cloudPicker(ctx, choose, signal);
    }
    if (!id) return;
    const index = machines.findIndex((m) => m.instanceId === id);
    const machine = machines[index];
    const projects = await loads[index];
    const label = clean(machine.name);
    if (!projects) throw new Error(label + ' is offline or unavailable. Check pi-kit peers.');
    signal.throwIfAborted();
    if (!projects.length)
      throw new Error(
        'No projects on ' +
          label +
          '. Start a thread with pi-kit console ' +
          (machine.local ? '[folder]' : '--machine ' + machine.instanceId + ' <absolute-folder>') +
          '.',
      );
    const target = { ...apiFor(scoped(entry, machine)), signal };
    const config = await redactionAt(target, !machine.local);
    const patterns = compileUserPatterns(config.patterns).compiled;
    const show = (s: string) => redact(clean(s).replaceAll('\n', ' '), patterns);
    const folder = await choose(
      'Select project · ' + label,
      projects.map((p) => ({ value: p.cwd, label: show(p.name), description: show(p.cwd) })),
    );
    if (!folder) return;
    const { data: threads } = await threadsList({ ...target, query: { workspace: folder } });
    checkOwner(id, threads);
    const resume = await choose('Select thread · ' + label + ' · ' + show(folder), [
      { value: '', label: '+ New thread' },
      ...threads.map((t) => ({
        value: t.id,
        label: show(t.title || t.preview || t.id),
        description: t.state.activity + ' · ' + t.id.slice(0, 8),
      })),
    ]);
    if (resume === undefined) return;
    return await openSession(entry, { machine, folder, resume: resume || undefined }, false, signal);
  });
}

async function openSession(entry: BackendEndpoint, destination: Destination, list = false, signal?: AbortSignal) {
  const { machine, folder, resume } = destination;
  const remote = machine && !machine.local;
  const endpoint = scoped(entry, machine);
  const { url, token } = endpoint;
  const api = apiFor(endpoint);
  const call = { ...api, signal };
  const config = machine?.cloud ? DEFAULT_REDACTION : await redactionAt(call, !!remote);
  if (list) {
    const patterns = compileUserPatterns(config.patterns).compiled;
    const { data: threads } = await threadsList(call);
    if (machine && !machine.cloud) checkOwner(machine.instanceId, threads);
    for (const t of threads) {
      const row = clean(`${t.id}  ${t.state.activity}  ${t.title ?? t.preview ?? ''}  ${t.cwd}`);
      console.log(config.offFor.includes(t.cwd) ? row : redact(row, patterns));
    }
    return;
  }
  if (remote && !resume && (!folder || !(posix.isAbsolute(folder) || win32.isAbsolute(folder))))
    throw new Error('Specify an absolute folder on the selected machine or choose a project.');
  const { data: thread } = destination.opened
    ? { data: destination.opened }
    : resume
      ? await threadsGet({ ...call, path: { id: resume } })
      : await threadsCreate({ ...call, body: { cwd: remote && folder ? folder : resolve(folder ?? '.') } });
  if (machine && !machine.cloud) checkOwner(machine.instanceId, [thread]);
  if (resume && thread.id !== resume) throw new Error('Unexpected thread.');
  const trust = machine?.cloud ? undefined : (await settingsTrustState({ ...call, path: { id: thread.cwd } })).data;
  signal?.throwIfAborted();
  return { entry, machine, thread, api, url, token, config, trust };
}

type Session = NonNullable<Awaited<ReturnType<typeof openSession>>>;

export async function runConsole(args: string[], ctx: CliContext): Promise<number> {
  try {
    return await startConsole(args, ctx);
  } catch (error) {
    throw new Error(redact(clean(reason(error))), { cause: error });
  }
}

async function startConsole(args: string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      machine: { type: 'string' },
      resume: { type: 'string' },
      continue: { type: 'boolean', short: 'c' },
      'tui-mode': { type: 'string', default: 'fullscreen' },
      list: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || args[0] === 'help') {
    console.log(usage + '\n' + help(consoleCommands.filter((c) => !commandBlock(c.name)).map((c) => c.name)));
    return 0;
  }
  if (
    !['regular', 'fullscreen'].includes(values['tui-mode']) ||
    positionals.length + Number(!!values.continue) + Number(!!values.list) + Number(values.resume !== undefined) > 1 ||
    values.resume === '' ||
    values.machine === ''
  )
    throw new Error(usage);
  if (!values.list && (!process.stdin.isTTY || !process.stdout.isTTY))
    throw new Error('console needs an interactive terminal.');
  const latest = async (entry: BackendEndpoint, machine?: ConsoleOwner) => {
    if (!values.continue) return values.resume;
    const { data: threads } = await threadsList(apiFor(scoped(entry, machine)));
    if (machine && !machine.cloud) checkOwner(machine.instanceId, threads);
    const canonical = (path: string) => {
      try {
        return realpathSync(path);
      } catch {
        return resolve(path);
      }
    };
    const here = canonical('.');
    const latest = threads
      .filter(
        (t) =>
          !t.archived &&
          ((machine && !machine.local) || canonical(t.cwd) === here || canonical(threadFolder(t)) === here),
      )
      .sort((a, b) => (b.lastOpenedAt ?? b.updatedAt) - (a.lastOpenedAt ?? a.updatedAt))[0];
    if (!latest) throw new Error('No recent thread. Use --list or start a new session.');
    return latest.id;
  };
  let session: Session | undefined;
  if (values.machine && !values.continue && !values.list && !values.resume && !positionals.length) {
    const picker = new TuiAltScreen(new ProcessTerminal());
    try {
      picker.start();
      session = await pickSession(picker, ctx, values.machine);
    } finally {
      picker.stop();
    }
  } else if (values.machine?.startsWith('cloud:')) {
    if (positionals.length || !values.machine.slice(6))
      throw new Error('Use --machine cloud:<name|id> with --list or --resume <id>.');
    const chosen = await cloudTarget(ctx, values.machine.slice(6));
    if (!chosen) throw new Error('Cloud computer unavailable.');
    const endpoint = await callHost<BackendEndpoint>(ctx, 'console.connect', { host: chosen.item.host });
    session = await openSession(
      endpoint,
      { machine: chosen.machine, resume: await latest(endpoint, chosen.machine) },
      values.list,
    );
  } else {
    const entry = await callHost<BackendEndpoint>(ctx, 'backend');
    const machine = values.machine ? selectMachine(await machinesAt(entry), values.machine) : undefined;
    session = await openSession(
      entry,
      { machine, folder: positionals[0], resume: await latest(entry, machine) },
      values.list,
    );
  }
  const drafts = new Map<string, Draft>();
  const tabs: Tabs = {
    scopes: new Map(),
    replay: {},
    stash: new PromptStash(),
    open: [],
    closed: [],
    marks: new Map(),
  };
  while (session) session = await interact(session, ctx, drafts, tabs, values['tui-mode'] === 'regular');
  return 0;
}

// Like the desktop workbench, a switch creates a fresh session. No live request changes owner.
async function interact(
  session: Session,
  ctx: CliContext,
  drafts: Map<string, Draft>,
  tabs: Tabs,
  regular: boolean,
): Promise<Session | undefined> {
  const { machine, thread, trust } = session;
  let api = session.api;
  const remote = !!machine && !machine.local;
  let { entry, url, token, config } = session;
  let patterns = compileUserPatterns(config.patterns).compiled;
  const display = (s: string, cwd: string) => (config.offFor.includes(cwd) ? clean(s) : redact(clean(s), patterns));
  const { id, cwd } = thread;
  const folder = threadFolder(thread);
  const cloudHost = machine?.cloud ? machine.instanceId : undefined;
  const ownerId = cloudHost ? thread.instanceId : (machine?.instanceId ?? thread.instanceId);
  let request = { ...api, path: { id } };
  const show = (s: string) => display(s, cwd);
  let headers = { Authorization: 'Bearer ' + token };
  const cacheKey = JSON.stringify([cloudHost, ownerId, folder, id, thread.harness, entry.url]);
  tabs.replay = retainReplays(tabs.replay, undefined, Date.now(), false, 8);
  const resumed = tabs.replay[cacheKey];
  delete tabs.replay[cacheKey];
  let checkpoint: ThreadCheckpoint | undefined = resumed;
  const connectAgent = () => {
    const instance = threadAgent(url, headers);
    instance.threadId = id;
    instance.cache = {
      get: (key) => (key === id ? checkpoint : undefined),
      record: (key, value) => {
        if (key === id && instance === agent) checkpoint = value;
      },
      forget: () => {
        if (instance === agent) checkpoint = undefined;
      },
    };
    return instance;
  };
  let agent: ReturnType<typeof threadAgent> = connectAgent();
  const terminal = new ProcessTerminal();
  const tui = regular ? new TuiMainScreen(terminal) : new TuiAltScreen(terminal);
  class Composer extends Editor {
    override get capturesViewportInput() {
      return true;
    }
    get choosing() {
      return super.capturesViewportInput;
    }
  }
  const editor = new Composer(
    tui,
    {
      borderColor: accent,
      selectList: listTheme,
    },
    { paddingX: 1 },
  );
  const folded = new Set<string>();
  const acp = thread.harness?.kind === 'acp' ? thread.harness.agentId : undefined;
  let background = '',
    watching: typeof agent | undefined;
  const leaveAgent = () => {
    const active = watching;
    watching = undefined;
    void active?.detachActiveRun().catch(() => undefined);
    scroll(Infinity);
  };
  const transcript = new Transcript();
  const draftKey = JSON.stringify([cloudHost, ownerId ?? 'local', folder, id, thread.harness ?? null]);
  const tabKey = (threadId: string) => JSON.stringify([cloudHost, ownerId, threadId]);
  const tab = {
    key: tabKey(id),
    machine,
    id,
    folder,
    owner: ownerId,
    label: show(thread.title || id.slice(0, 8)),
  };
  const index = tabs.open.findIndex((t) => t.key === tab.key);
  let tabIndex = index < 0 ? tabs.open.push(tab) - 1 : index;
  tabs.open[tabIndex] = tab;
  tabs.closed = tabs.closed.filter((t) => t.key !== tab.key);

  const pinFile = join(ctx.dataDir, 'console-pins.json');
  function pins() {
    try {
      return readPinnedChips(readFileSync(pinFile, 'utf8'));
    } catch {
      return {};
    }
  }
  const saved = drafts.get(draftKey);
  let restoredPrompt: string | undefined;
  let attachments = saved?.attachments ?? new Map<string, Attachment>();
  let skills = saved?.skills ?? pins()[draftKey] ?? [];
  let review = saved?.review ?? [];
  let listedReview: ReviewComment[] | undefined;
  let branch = saved?.branch;
  let harnessOptions = saved?.options ?? {};
  function savePins() {
    const data = pins();
    delete data[draftKey];
    const current = pinnedChips(skills);
    if (current.length) data[draftKey] = [...current];
    const temp = pinFile + '.' + crypto.randomUUID();
    writeFileSync(temp, JSON.stringify(Object.fromEntries(Object.entries(data).slice(-200))), {
      mode: 0o600,
      flag: 'wx',
    });
    renameSync(temp, pinFile);
  }
  function stash() {
    const text = editor.getExpandedText();
    if (
      !removed &&
      (text || attachments.size || skills.length || review.length || branch || Object.keys(harnessOptions).length)
    )
      drafts.set(draftKey, { text, attachments, skills, review, branch, options: harnessOptions });
    else drafts.delete(draftKey);
  }
  const keysFile = join(ctx.dataDir, 'console-keys.json');
  const stored: Record<string, string> = {};
  const bindings: Record<string, string> = { ...shortcuts };
  const blocked = (name: string) =>
    commandBlock(name, { console: cloudHost ? 'cloud' : remote ? 'paired' : 'local', acp: !!acp });
  const allowed = [
    ...new Set([
      ...consoleCommands.filter((c) => c.shortcut).map((c) => '/' + c.name),
      ...Object.values(shortcuts),
      '/copy select',
    ]),
  ];
  const editorKeys = Object.keys(TUI_KEYBINDINGS).filter((id) => !id.startsWith('tui.altScreen.'));
  const bind = (key: string, cmd: string) => {
    if (
      !/^(?:(?:ctrl|alt|shift)\+){1,3}([a-z0-9]|up|down|left|right|tab|home|end)(?:,[a-z0-9])?$/.test(key) ||
      (key.includes(',') && (Object.hasOwn(TUI_KEYBINDINGS, cmd) || bindings[key.split(',')[0]] !== undefined)) ||
      Object.keys(bindings).some((b) => b.startsWith(key + ',')) ||
      ['ctrl+c', 'ctrl+d', 'ctrl+end', 'ctrl+m', 'ctrl+j', 'ctrl+i', 'ctrl+h', 'alt+s'].includes(key.split(',')[0]) ||
      (!allowed.includes(cmd) && !editorKeys.includes(cmd))
    )
      throw new Error('Invalid or reserved console shortcut. Use /keys to choose an action.');
    if (Object.hasOwn(TUI_KEYBINDINGS, cmd)) {
      if (bindings[key]) throw new Error('Already used by ' + bindings[key]);
      const manager = getKeybindings();
      const conflict = editorKeys.find(
        (id) => id !== cmd && manager.getKeys(id as keyof typeof TUI_KEYBINDINGS).includes(key as KeyId),
      );
      if (conflict) throw new Error('Already used by ' + conflict);
      manager.setUserBindings({ ...manager.getUserBindings(), [cmd]: key as KeyId });
    } else bindings[key] = cmd;
  };
  getKeybindings().setUserBindings({});
  const sharedKeys: Record<string, string> = {
    'app.model.select': '/model',
    'app.model.cycleForward': '/model next',
    'app.editor.external': '/editor',
    'app.thinking.cycle': '/thinking next',
    'app.thinking.toggle': '/reasoning',
    'app.tools.expand': '/tools',
    'app.clipboard.pasteImage': '/paste',
    'app.message.copy': '/copy',
    'app.message.dequeue': '/queue edit',
    'app.session.resume': '/resume',
    'app.session.tree': '/tree',
    'app.session.new': '/new',
    'app.session.fork': '/fork',
  };
  if (!remote) {
    const prefs = await unwrap(settingsKeybindings({ ...api, signal: AbortSignal.timeout(1500) })).catch(() => []);
    for (const pref of prefs) {
      const cmd = sharedKeys[pref.id];
      if (!pref.custom || !cmd) continue;
      let accepted = !pref.keys.length;
      for (const key of pref.keys)
        try {
          bind(key, cmd);
          accepted = true;
        } catch {
          /* terminal reserves some keys */
        }
      if (accepted)
        for (const [key, action] of Object.entries(bindings))
          if (action === cmd && !pref.keys.includes(key)) delete bindings[key];
    }
  }
  const defaults = { ...bindings };
  try {
    const savedKeys = JSON.parse(readFileSync(keysFile, 'utf8')) as Record<string, string>;
    for (const [key, cmd] of Object.entries(savedKeys)) {
      try {
        if (key === '$theme') colors(cmd);
        else bind(key, cmd);
        stored[key] = cmd;
      } catch {
        /* Ignore obsolete actions so /keys reset remains available. */
      }
    }
  } catch {
    /* Missing or truncated shortcut preferences leave defaults intact. */
  }
  const custom = process.env['PI_KIT_CONSOLE_KEYS'];
  if (custom) for (const [key, cmd] of Object.entries(JSON.parse(custom) as Record<string, string>)) bind(key, cmd);
  const appendDraft = (text: string) => {
    const draft = editor.getExpandedText();
    editor.setText(appendToDraft(draft, clean(text)));
    tui.requestRender();
  };
  // Generated content and dictation are always draft text. Never interpret them as commands or file drops.
  const stageText = (value: string) => {
    const text = clean(value);
    const literal = /^(?:!|['"]?(?:\/|file:)|[a-z]:[\\/])/i.test(text.trim());
    appendDraft(!editor.getExpandedText().trim() && literal ? '/literal ' + text : text);
  };
  const chips = new Text('', 1, 0);
  function stage(paths: string[], pasted?: Buffer) {
    const next = paths.length || pasted ? new Map(attachments) : new Map<string, Attachment>();
    if (pasted) {
      if (pasted.length > 10 * 1024 * 1024 || pasted.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
        throw new Error('Paste a PNG image up to 10 MiB.');
      const path = 'clipboard-' + crypto.randomUUID().slice(0, 8) + '.png';
      next.set(path, { path, mimeType: 'image/png', data: pasted.toString('base64') });
    }
    for (const path of paths) next.set(path, attachment(path, folder, remote));
    {
      if (next.size > 20 || [...next.values()].reduce((n, a) => n + (a.data?.length ?? 0), 0) > 20 * 1024 * 1024)
        throw new Error('Too many files or images for one message.');
    }
    attachments = next;
    renderAttachments();
  }
  function renderAttachments() {
    const labels = [
      ...[...attachments.values()].map((a) => a.path),
      ...(branch ? ['Editing a previous turn'] : []),
      ...Object.entries(harnessOptions).map(([k, v]) => k + '=' + v.value),
      ...skills.map((s) => (s.pinned ? '★ ' : '') + s.name),
      ...(review.length ? [commentCount(review.length)] : []),
    ];
    chips.setText(
      labels.length ? show('Attached · ' + labels.join(' · ') + (branch ? '  Esc to cancel' : '  /clear')) : '',
    );
    tui.requestRender();
  }
  if (saved?.text) editor.setText(saved.text);
  const notice = new Text('', 1, 0);
  const status = new Text('', 1, 0);
  const question = new Text('', 1, 0);
  const header = new Container();
  const footer = new Container();
  if (tabs.open.length > 1)
    header.addChild({
      invalidate: () => undefined,
      render(width) {
        const labels = tabs.open.map(
          (t, i) => (i === tabIndex ? '● ' : '') + (i + 1) + ' ' + clean(t.label).replaceAll('\n', ' ').slice(0, 18),
        );
        const first = Math.max(0, tabIndex - Math.floor(width / 52));
        return [truncateToWidth(' ' + labels.slice(first).join('   │   '), width)];
      },
    });
  header.addChild(
    new Text(
      accent(
        'pi-kit · ' +
          (machine
            ? clean(machine.name) + (remote ? ' [remote ' + machine.instanceId.slice(0, 8) + ']' : ' [local]')
            : 'local'),
      ) + show(`   ${folder}   ·   ${id}`),
      1,
      0,
    ),
  );
  for (const part of [notice, question, chips, editor, status]) footer.addChild(part);
  let page = 1;
  function scroll(lines: number) {
    transcript.scroll(lines);
    tui.requestRender();
  }
  let pane: { screen: ShellScreen; input: (key: string) => void } | undefined;
  const layout: Component = {
    render(width) {
      const top = header.render(width);
      const bottom = [...footer.render(width)];
      if (pane) {
        const { screen } = pane,
          buffer = screen.buffer.active;
        bottom.push(accent(truncateToWidth('─ Project terminal · Ctrl+] to detach', width)));
        for (let i = 0; i < screen.rows; i++) {
          const line = clean(buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? '');
          bottom.push(truncateToWidth((i === buffer.cursorY ? '› ' : '  ') + line, width));
        }
      }
      page = Math.max(1, terminal.rows - top.length - bottom.length);
      const messages = (watching ?? agent).messages;
      const body =
        !messages.length && !watching && !pane && phase === 'ready'
          ? welcome(width, page, regular)
          : transcript.render(messages, width, regular ? Infinity : page, show);
      if (regular) return [...top, ...body, ...bottom];
      return [...top, ...body, ...Array<string>(page - body.length).fill(''), ...bottom].slice(-terminal.rows);
    },
    invalidate() {
      header.invalidate();
      footer.invalidate();
    },
    handleMouse(event) {
      if (!regular && event.type === 'wheel' && event.wheelDelta) {
        scroll(event.wheelDelta * 3);
        return { handled: true };
      }
      return undefined;
    },
  };
  if (tui.mode === 'regular') tui.addChild(layout);
  else tui.setLayoutRoot(layout);
  tui.setFocus(editor);
  const builtins = consoleCommands.map((c) => c.name);
  let catalog: Command[] = [];
  let registrations: ComposerRegistration[] = [];
  const registration = (r: ComposerRegistration) => {
    registrations = registrations.filter((x) => x.id !== r.id);
    if (r.op !== 'remove') registrations.push(r);
  };
  function palette(extra: Command[]) {
    const commands = new Map(extra.filter((c) => !c.disabled).map((c) => [c.name, c]));
    const all = [
      ...new Set([...builtins, ...extra.filter((c) => !c.disabled && c.kind === 'prompt').map((c) => c.name)]),
    ];
    return all
      .filter((name) => !blocked(name))
      .map((name) => ({
        name: clean(name),
        description: show(
          commands.get(name)?.description ?? consoleCommands.find((c) => c.name === name)?.description ?? '',
        ),
      }));
  }
  function completion(extra: Command[]) {
    catalog = extra;
    const provider = new CombinedAutocompleteProvider(palette(extra), remote ? '' : folder);
    editor.setAutocompleteProvider({
      triggerCharacters: ['@', '/'],
      ...(!remote ? { shouldTriggerFileCompletion: provider.shouldTriggerFileCompletion.bind(provider) } : {}),
      applyCompletion(lines, line, col, item, prefix) {
        if ('insert' in item) {
          const insert = item.insert as { text: string; cursor: number };
          const before = insert.text.slice(0, insert.cursor).split('\n');
          return {
            lines: insert.text.split('\n'),
            cursorLine: before.length - 1,
            cursorCol: before.at(-1)?.length ?? 0,
          };
        }
        return provider.applyCompletion(lines, line, col, item, prefix);
      },
      async getSuggestions(lines, line, col, options) {
        const before = lines[line].slice(0, col);
        const match = line === 0 && /^\/(\S+)\s/.exec(before);
        if (match && catalog.some((c) => c.kind === 'prompt' && !c.disabled && c.name === match[1])) {
          const response = await composerComplete({
            ...request,
            signal: options.signal,
            body: { text: lines.join('\n'), cursor: col },
          }).catch(() => undefined);
          if (response?.data.items.length)
            return {
              prefix: response.data.prefix,
              items: response.data.items.map((item) => ({
                ...item,
                label: show(item.label),
                description: show(item.description ?? ''),
                insert: { ...item.insert, text: clean(item.insert.text) },
              })),
            };
        }
        if (!remote) return provider.getSuggestions(lines, line, col, options);
        if (/^\/[\w:.-]*$/.test(before)) return provider.getSuggestions(lines, line, col, { ...options, force: false });
        const prefix = before.match(/(?:^|\s)(@\S*)$/)?.[1];
        if (!prefix) return null;
        const result = await workspaceActions({ ...api, signal: options.signal }, folder)
          .files(prefix.slice(1), 30)
          .catch(() => undefined);
        if (!result?.length) return null;
        return { prefix, items: result.map((f) => ({ label: show(f.path), value: '@' + clean(f.path) })) };
      },
    });
  }
  completion([]);
  let catalogEnabled = false;
  let catalogEpoch = 0;
  async function loadCommands() {
    if (!catalogEnabled) return;
    const epoch = ++catalogEpoch;
    if (acp) {
      const activity = await sessionActions({ ...api, signal: lifetime.signal }, id)
        .activity()
        .catch(() => undefined);
      if (!activity || epoch !== catalogEpoch || lifetime.signal.aborted) return;
      background = activity.tasks.filter((t) => t.canCancel || t.permissions.length).length + ' active tasks';
      completion(
        activity.commands.map((c) => ({
          name: c.name.replace(/^\//, ''),
          kind: 'prompt',
          source: 'extension',
          description: c.description,
          argumentHint: c.hint,
        })),
      );
      return state(phase);
    }
    const before = registrations;
    const result = await sessionActions({ ...api, signal: lifetime.signal }, id)
      .catalog()
      .catch(() => undefined);
    if (!result || epoch !== catalogEpoch || lifetime.signal.aborted) return;
    completion(result.commands);
    if (result.registrations && before === registrations) registrations = result.registrations;
  }

  let trustRequest = { ...api, path: { id: cwd } };
  function bindEndpoint(host: BackendEndpoint, endpoint: BackendEndpoint) {
    entry = host;
    url = endpoint.url;
    token = endpoint.token;
    api = apiFor(endpoint);
    request = { ...api, path: { id } };
    trustRequest = { ...api, path: { id: cwd } };
    headers = { Authorization: 'Bearer ' + token };
    checkpoint = undefined;
    tabs.replay = {};
  }
  const trustNotice = new Text('', 1, 0);
  function showTrust(data: typeof trust) {
    header.removeChild(trustNotice);
    catalogEnabled = data?.status !== 'ask';
    if (!catalogEnabled && data) {
      catalogEpoch++;
      registrations = [];
      completion([]);
      header.addChild(trustNotice);
      trustNotice.setText(
        show(
          'Project code is disabled. To trust it until the service restarts, type /trust once.\n' +
            data.resources.map((r) => r.path).join('\n'),
        ),
      );
    } else return loadCommands();
    return Promise.resolve();
  }
  const draw = () => tui.requestRender();
  function say(s: string) {
    notice.setText(show(s));
    tui.requestRender();
  }
  type Phase = 'removed' | 'reconnecting' | 'connecting' | 'running' | 'waiting' | 'ready' | 'shell' | 'updating';
  let phase: Phase = 'connecting';
  let currentRun = thread.state.run ?? thread.state.lastRunId;
  const rejoin = new RunRejoin();
  rejoin.reset(thread.state.lastRunId);
  const lifetime = new AbortController();
  let removed = false;
  let connected = false;
  let refresh = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let turnActive = false;
  let awaitingEnd = false;
  let liveRun = !!thread.state.run;
  function unavailable(message = 'Thread was removed.') {
    removed = true;
    connected = liveRun = false;
    clearTimeout(deadline);
    clearTimeout(retry);
    checkpoint = undefined;
    if (watching) leaveAgent();
    subscription?.unsubscribe();
    void agent.detachActiveRun().catch(() => undefined);
    sending?.abort();
    state('removed');
    say(message + ' Use /resume or /machine to choose another thread.');
  }
  async function verifyThread(signal: AbortSignal, target = api) {
    const detail = await threadsGet({ ...target, signal, throwOnError: false, path: { id } });
    signal.throwIfAborted();
    if (!detail.data) {
      if (detail.response?.status === 404) return unavailable();
      throw new Error('Unable to verify thread owner.');
    }
    try {
      if (ownerId) checkOwner(ownerId, [detail.data]);
      if (detail.data.id !== id || detail.data.cwd !== cwd || threadFolder(detail.data) !== folder)
        throw new Error('Thread workspace changed.');
      return detail.data.state;
    } catch (error) {
      return unavailable(reason(error));
    }
  }
  let first = true;
  async function watch(signal: AbortSignal, emit: (e: ThreadsEvent) => void) {
    const host = first
      ? entry
      : cloudHost
        ? await callHost<BackendEndpoint>(ctx, 'console.connect', { host: cloudHost }, signal)
        : await callHost<BackendEndpoint>(ctx, 'backend', undefined, signal);
    const endpoint = scoped(host, machine);
    first = false;
    if (signal.aborted) return;
    if (endpoint.url !== url || endpoint.token !== token) {
      const next = { baseUrl: endpoint.url, auth: endpoint.token, throwOnError: true as const };
      const call = { ...next, signal };
      if (!(await verifyThread(signal, next))) {
        // Keep the new endpoint available to the picker after a deletion during downtime.
        bindEndpoint(host, endpoint);
        return;
      }
      const data = cloudHost ? { config: DEFAULT_REDACTION } : (await secretsRedactionConfig(call)).data;
      const trust = cloudHost ? undefined : await settingsTrustState({ ...call, path: { id: cwd } });
      if (signal.aborted) return;
      bindEndpoint(host, endpoint);
      transcript.invalidate();
      config = data.config;
      patterns = compileUserPatterns(config.patterns).compiled;
      if (watching) leaveAgent();
      const previous = agent;
      agent = connectAgent();
      subscribe();
      void previous.detachActiveRun().catch(() => undefined);
      sending?.abort();
      void showTrust(trust?.data);
    }
    for await (const line of readNdjson(threadsEvents({ ...api, parseAs: 'stream', signal }))) {
      const event = ThreadsEventSchema.safeParse(line);
      if (!event.success) continue;
      const data = event.data;
      if ((data.type === 'snapshot' && !data.states[id]) || (data.type === 'gone' && data.id === id)) {
        // The stream only covers visible rows. A hidden thread can still be resumed by its owner.
        const current = await verifyThread(signal);
        if (!current) return;
        if (data.type === 'snapshot') data.states[id] = current;
        else {
          emit({ type: 'state', id, state: current });
          continue;
        }
      }
      emit(data);
    }
  }
  function reconcile() {
    if (removed || lifetime.signal.aborted || turnActive || phase === 'shell' || phase === 'updating') return;
    if (!connected || retry) return state('reconnecting');
    if (rejoin.take() || refresh) {
      refresh = false;
      void turn();
      return;
    }
    state('ready');
    ask();
  }
  let stats: SessionStats | undefined;
  let live: LiveView = resumed?.live ?? {
    queue: { steering: [], followUp: [] },
    compacting: false,
    statuses: {},
    liveTokens: 0,
    liveCost: 0,
  };
  let title = thread.title ?? resumed?.title ?? '';
  let preview = resumed?.preview ?? '';
  let statsEpoch = 0;
  async function updateStats() {
    const epoch = ++statsEpoch;
    const result = await sessionStats({ ...request, signal: lifetime.signal }).catch(() => undefined);
    if (!result || epoch !== statsEpoch || lifetime.signal.aborted) return;
    stats = result.data;
    live.liveCost = live.liveTokens = 0;
    live.liveContextTokens = stats.contextTokens ?? undefined;
    state(phase);
  }
  function state(next: Phase) {
    tab.label = show(title || id.slice(0, 8)).replaceAll('\n', ' ');
    phase = next;
    const { queue, retry, compacting } = live;
    const tokens = live.liveContextTokens ?? stats?.contextTokens;
    const percent =
      tokens != null && stats?.contextWindow ? Math.round((tokens * 100) / stats.contextWindow) + '% context' : '';
    const line = [
      phase,
      watching ? 'agent ' + watching.threadId + ' · Esc to return' : background,
      acp,
      compacting ? 'compacting' : '',
      retry ? 'retry ' + retry.attempt + '/' + retry.maxAttempts : '',
      queue.steering.length + queue.followUp.length
        ? queue.steering.length + ' steering / ' + queue.followUp.length + ' follow-up'
        : '',
      stats?.model?.name,
      stats?.thinkingLevel,
      percent,
      stats ? '$' + (stats.cost + live.liveCost).toFixed(4) : '',
      ...Object.values(live.statuses),
      title,
      '/help',
    ]
      .filter(Boolean)
      .join(' · ');
    status.setText(dim(show(line).replaceAll('\n', ' ').slice(0, 260)));
    tui.requestRender();
  }
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const answers: NonNullable<RunAgentParameters['resume']> = [];
  const expired = new Set<string>();
  function ask() {
    clearTimeout(deadline);
    const pending = agent.pendingInterrupts[answers.length];
    if (!pending) {
      expired.clear();
      return;
    }
    const dialog = PiDialogRequestSchema.safeParse(pending.metadata).data;
    if (!dialog) {
      state('waiting');
      return say('Open this question in the desktop app or use /stop.');
    }
    const hint = dialog.method === 'confirm' ? 'yes or no' : dialog.method === 'select' ? 'number' : 'text';
    question.setText(
      styleText(
        'yellow',
        show(
          [
            dialog.title,
            dialog.message,
            dialog.prefill,
            dialog.placeholder,
            dialog.method === 'editor' ? '/editor to edit the prefilled response' : undefined,
            ...(dialog.options ?? []).map((s, i) => `${i + 1}. ${s}`),
            `/answer <${hint}>  ·  /cancel`,
          ]
            .filter(Boolean)
            .join('\n'),
        ),
      ),
    );
    state('waiting');
    if (dialog.expiresAt !== undefined && !expired.has(pending.id))
      deadline = setTimeout(
        () => {
          if (connected && phase === 'waiting' && pending.id === agent.pendingInterrupts[answers.length]?.id) {
            expired.add(pending.id);
            submit('/cancel');
          }
        },
        Math.max(0, dialog.expiresAt - Date.now()),
      );
  }

  function subscribe() {
    const subscribed = agent;
    subscribed.subscribe({
      onMessagesChanged: draw,
      onRunStartedEvent: ({ event }) => {
        if (subscribed !== agent || removed || lifetime.signal.aborted) return;
        liveRun = awaitingEnd = true;
        currentRun = event.runId;
        rejoin.started(event.runId);
      },
      onRunFinishedEvent: () => {
        if (subscribed !== agent || removed || lifetime.signal.aborted) return;
        liveRun = awaitingEnd = false;
      },
      onRunErrorEvent: ({ event }) => {
        if (subscribed !== agent || removed || lifetime.signal.aborted) return;
        liveRun = awaitingEnd = false;
        say(event.message);
      },
      onCustomEvent: ({ event }) => {
        if (subscribed !== agent || removed || lifetime.signal.aborted) return;
        if (event.name === REPLAY_RESET_EVENT) {
          // A valid cursor with no changes only emits this acknowledgement.
          const ack = event.value as { reset?: boolean; running?: boolean };
          liveRun = ack.running === true;
          if (ack.reset === false && ack.running === false) awaitingEnd = false;
          if (ack.running === true) {
            awaitingEnd = true;
            state('running');
          }
          return;
        }
        if (event.name === THREAD_HYDRATION_EVENT) {
          const snapshot = event.value as ThreadHydration;
          liveRun = snapshot.running === true;
          live = { ...snapshot.view, liveCost: 0, liveTokens: 0 };
          title = snapshot.title ?? thread.title ?? '';
          if (catalogEnabled) registrations = snapshot.composers;
          preview = snapshot.preview?.op === 'set' ? (snapshot.preview.previewUrl ?? snapshot.preview.sourceUrl) : '';
          state(snapshot.running ? 'running' : phase);
          if (snapshot.view.runError) say(snapshot.view.runError.message);
          else if (snapshot.view.lastAborted) say('Previous turn aborted.');
          return;
        }
        const eventData = parsePiCustomEvent(event);
        if (!eventData) return;
        Object.assign(live, liveUpdate(eventData, live, 'Queued message'));
        switch (eventData.name) {
          case 'pi.notify':
            if (typeof event.timestamp !== 'number' || Date.now() - event.timestamp < 15000) say(eventData.value.text);
            break;
          case 'pi.retry':
            say(eventData.value.reason);
            break;
          case 'pi.model':
            void updateStats();
            break;
          case 'pi.compaction':
            if (eventData.value.phase === 'end') void updateStats();
            break;
          case 'pi.title':
            title = eventData.value.title;
            break;
          case 'pi.session_info':
            title = eventData.value.name ?? title;
            break;
          case 'pi.composer':
            if (catalogEnabled) registration(eventData.value);
            break;
          case 'pi.preview':
            preview = eventData.value.op === 'set' ? (eventData.value.previewUrl ?? eventData.value.sourceUrl) : '';
            if (preview) say('Preview available · /preview');
            break;
        }
        state(phase);
      },
    });
  }
  subscribe();
  async function turn(input?: RunAgentParameters) {
    const active = agent;
    turnActive = true;
    awaitingEnd = true;
    clearTimeout(deadline);
    answers.length = 0;
    question.setText('');
    say('');
    state(input ? 'running' : 'connecting');
    try {
      if (input) {
        liveRun = true;
        currentRun = crypto.randomUUID();
        await active.runAgent({ ...input, runId: currentRun });
      } else await active.connectAgent();
      if (awaitingEnd) throw new Error('Run stream closed before completion. Reconnecting…');
      failures = 0;
    } catch (error) {
      // Only retry reads. A failed POST may already have reached the service.
      if (active === agent && !removed && !lifetime.signal.aborted) {
        liveRun = false;
        checkpoint = undefined;
        say(reason(error));
        refresh = true;
        retry = setTimeout(
          () => {
            retry = undefined;
            reconcile();
          },
          STATUS_RETRY_MS[Math.min(failures++, STATUS_RETRY_MS.length - 1)],
        );
      }
    } finally {
      turnActive = false;
      live.retry = undefined;
      if (!lifetime.signal.aborted && active === agent) void updateStats();
      draw();
      reconcile();
    }
  }

  let successor: Session | undefined;
  let picking = false;
  const writes = new OrderedSends();
  let sending: AbortController | undefined;
  async function handoff(signal: AbortSignal, panel?: 'artifacts') {
    const instanceId = machine?.instanceId ?? thread.instanceId ?? (await machinesAt(entry, signal))[0].instanceId;
    await callHost(
      ctx,
      'console.open',
      cloudHost ? { host: cloudHost, threadId: id } : { instanceId, threadId: id, cwd, panel },
      signal,
    );
    say('Opened in desktop');
  }

  function terminalCommand(command: string, arg: string) {
    if (command !== '/editor' && remote)
      throw new Error('Manage providers on the selected machine. Use /open for its desktop workbench.');
    if (arg && !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(arg))
      throw new Error('Use a provider name only. Never enter credentials in the composer.');
    if (command === '/editor') {
      editor.setText(clean(externalEdit(tui, editor.getExpandedText())));
    } else {
      child(process.execPath, [process.argv[1], 'login', ...(arg ? [arg] : [])]);
      void updateStats();
    }
    function child(exe: string, args: string[]) {
      tui.stop();
      try {
        const result = spawnSync(exe, args, { stdio: 'inherit' });
        if (result.error) throw result.error;
        if (result.status !== 0) throw new Error('Command exited without success.');
      } finally {
        tui.start();
        tui.requestRender(true);
      }
    }
  }
  async function terminalSession(split = false) {
    if (split && regular) throw new Error('Use /terminal or start in fullscreen mode for a split pane.');
    if (remote || phase !== 'ready') throw new Error('Use /terminal in an idle local session.');
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, lifetime.signal]);
    const shell = workspaceActions({ ...api, signal }, folder);
    const size = () =>
      split
        ? { cols: Math.max(10, terminal.columns - 2), rows: Math.max(3, Math.floor(terminal.rows * 0.4)) }
        : { cols: process.stdout.columns, rows: process.stdout.rows };
    const detach = () => controller.abort();
    const resize = () => {
      const dims = size();
      pane?.screen.resize(dims.cols, dims.rows);
      void shell.resize(dims).catch(detach);
    };
    const input = (data: Buffer | string) => {
      const text = data.toString();
      if (text.includes('\x1d')) return detach();
      void writes
        .send('pty', async () => {
          if (!signal.aborted) await shell.input(text);
        })
        .catch(detach);
    };
    state('shell');
    try {
      await shell.start(size());
      signal.throwIfAborted();
      if (split) {
        pane = { screen: new ShellScreen({ ...size(), allowProposedApi: true, scrollback: 0 }), input };
        pane.screen.onData(input);
        tui.requestRender();
      } else {
        tui.stop();
        process.stdout.write('\r\nProject terminal · Ctrl+] to detach\r\n');
        process.stdin.setRawMode(true).on('data', input).resume();
      }
      try {
        process.stdout.on('resize', resize);
        for await (const event of readNdjson<TerminalEvent>(shell.stream())) {
          if (event.type === 'exit') break;
          if (pane) pane.screen.write(event.data, () => tui.requestRender());
          else process.stdout.write(event.data);
        }
      } finally {
        if (pane) {
          pane.screen.dispose();
          pane = undefined;
        } else process.stdin.off('data', input).setRawMode(false).pause();
        process.stdout.off('resize', resize);
        if (!lifetime.signal.aborted) {
          if (!split) tui.start();
          tui.requestRender(true);
        }
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      detach();
      state('ready');
      reconcile();
    }
  }
  async function action(command: string, arg: string, choose: Choose, signal: AbortSignal) {
    const disabled = blocked(command.slice(1));
    if (disabled) throw new Error(disabled);
    const target = { ...api, signal };
    const req = { ...target, path: { id } };
    const actions = sessionActions(target, id);
    const select = (title: string, items: SelectItem[]) =>
      choose(
        show(title),
        items.map((i) => ({
          ...i,
          label: show(i.label),
          description: i.description ? show(i.description) : undefined,
        })),
      );
    const options = (title: string, labels: string[]) =>
      select(
        title,
        labels.map((label) => ({ label, value: label })),
      );
    const confirm = async (name: string) => (await options(name, ['Cancel', 'Confirm'])) === 'Confirm';
    const view = async (name: string, lines: string[], query = '') => {
      const rows = lines.flatMap((line) =>
        wrapTextWithAnsi(show(line), Math.max(8, Math.floor(terminal.columns * 0.8))),
      );
      await choose(
        show(name),
        (rows.length ? rows : ['No entries.']).map((label, i) => ({ label: label || ' ', value: String(i) })),
        false,
        false,
        query ? matchRow(rows, query) : 0,
      );
    };
    const idle = () => {
      signal.throwIfAborted();
      if (phase !== 'ready' || !connected || api.baseUrl !== target.baseUrl || api.auth !== target.auth)
        throw new Error('Wait for the current operation to finish.');
    };
    const switching = () => {
      idle();
      if (attachments.size || skills.some((s) => !s.pinned) || review.length || editor.getExpandedText() || branch)
        throw new Error('Send or clear the current draft before switching.');
    };
    const open = async (opened: ThreadDetail) => {
      signal.throwIfAborted();
      if (ownerId) checkOwner(ownerId, [opened]);
      successor = await openSession(entry, { opened, machine, resume: opened.id }, false, signal);
      if (successor) exit();
    };
    const localOnly = () => {
      if (remote) throw new Error('Unavailable through a paired machine. Use /open for the desktop workbench.');
    };
    const rename = async (key: string, name: string) => {
      const updated = await sessionActions(target, key).rename(name);
      const renamed = updated.title ?? '';
      if (key === id) {
        thread.title = title = renamed;
        state(phase);
      } else {
        const other = tabs.open.find((t) => t.key === tabKey(key));
        if (other) other.label = display(renamed || key.slice(0, 8), updated.cwd).replaceAll('\n', ' ');
      }
    };
    const refreshThread = () => {
      checkpoint = undefined;
      refresh = true;
      reconcile();
    };
    const showMcp = (result: { url?: string; message?: string }) => {
      if (result.url && /^https:\/\//.test(result.url) && !ctx.openUrl?.(result.url))
        return say('Sign in using /open on the desktop or /mcp in a graphical terminal.');
      return say(result.message || 'MCP updated');
    };
    const [op, ...rest] = arg.split(/\s+/);
    const value = rest.join(' ');
    switch (command) {
      case '/transfer': {
        idle();
        if (remote && !cloudHost) throw new Error('Use /machine to open a Cloud or local thread first.');
        const linked = await callHost<{ id: string } | null>(ctx, 'remote.cloud.status', undefined, signal);
        const source = cloudHost ?? linked?.id;
        if (!source) throw new Error('Link this computer to Cloud first.');
        const hosts = (await callHost<ConsoleMachine[]>(ctx, 'console.directory', undefined, signal))
          .filter((h) => h.connected && h.host !== source)
          .map((h) => ({ instanceId: h.host, name: h.name, local: false }));
        if (cloudHost && linked?.id) hosts.unshift({ instanceId: linked.id, name: 'local', local: true });
        const chosen = arg
          ? selectMachine(hosts, arg).instanceId
          : await select(
              'Copy session to',
              hosts.map((h) => ({
                value: h.instanceId,
                label: h.local ? 'This computer' : h.name,
                description: h.instanceId,
              })),
            );
        const dest = hosts.find((h) => h.instanceId === chosen);
        if (!dest) return;
        const address = { source, thread: id, destination: dest.instanceId };
        const transfer = (input: unknown) => callHost(ctx, 'console.transfer', input, signal);
        const preview = RemoteTransferPreviewSchema.parse(await transfer(address));
        const { messages, omitted, shortened, commit } = preview.source;
        if (
          !(await confirm(
            'Copy ' +
              messages +
              ' messages (' +
              omitted +
              ' omitted, ' +
              shortened +
              ' shortened) to ' +
              dest.name +
              ' / ' +
              preview.checkout.project +
              ' at ' +
              commit.slice(0, 10) +
              '? Source stays here.',
          ))
        )
          return;
        idle();
        const receipt = RemoteTransferReceiptSchema.parse(await transfer(confirmTransfer(address, preview)));
        return say(
          'Copied to ' +
            dest.name +
            ' · ' +
            receipt.thread +
            ' · /machine ' +
            (dest.local ? 'local' : 'cloud:' + dest.instanceId),
        );
      }
      case '/stash': {
        if (!op || op === 'list') {
          const items = tabs.stash.list(draftKey);
          if (!items.length) return say('Empty stash · Alt+S saves your draft');
          const pick = await select(
            'Restore prompt',
            items.map((text, i) => ({ label: show(text), value: String(i + 1) })),
          );
          if (!pick) return;
          arg = 'pop ' + pick;
        }
        const text = tabs.stash.act(draftKey, arg);
        if (text) appendDraft(text);
        else say('Stash updated');
        return;
      }
      case '/tabs': {
        const closing = arg === 'close';
        const reopen = arg === 'reopen';
        if (closing && tabs.open.length === 1) return say('Only one tab. Use /quit to detach.');
        const pick =
          arg ||
          (await choose(
            'Session tabs',
            tabs.open.map((t, i) => ({
              value: String(i + 1),
              label: (i === tabIndex ? '● ' : '') + (i + 1) + ' ' + t.label,
              description: clean(t.machine?.name ?? 'Local') + ' · ' + t.id.slice(0, 8),
            })),
          ));
        if (!pick) return;
        const ix = ['next', 'prev', 'close'].includes(pick)
          ? (tabIndex + (pick === 'prev' ? -1 : 1) + tabs.open.length) % tabs.open.length
          : Number(pick) - 1;
        const targetTab = reopen ? tabs.closed.at(-1) : tabs.open[ix];
        if (!targetTab) throw new Error(reopen ? 'No closed tabs.' : 'Use /tabs [number|next|prev|close|reopen]');
        if (targetTab === tab) return;
        const dest = targetTab.machine;
        const host = dest?.cloud
          ? await callHost<BackendEndpoint>(ctx, 'console.connect', { host: dest.instanceId }, signal)
          : await callHost<BackendEndpoint>(ctx, 'backend', undefined, signal);
        const detail = await threadsGet({
          ...apiFor(scoped(host, dest)),
          signal,
          throwOnError: false,
          path: { id: targetTab.id },
        });
        signal.throwIfAborted();
        const opened = detail.data;
        if (!opened && detail.response?.status !== 404)
          throw new Error('Tab unavailable. Try again when the machine is online.');
        if (
          !opened ||
          opened.id !== targetTab.id ||
          threadFolder(opened) !== targetTab.folder ||
          (targetTab.owner && opened.instanceId !== targetTab.owner)
        ) {
          if (reopen) tabs.closed.pop();
          else {
            tabs.open.splice(ix, 1);
            if (ix < tabIndex) tabIndex--;
          }
          throw new Error('Thread removed or moved. Stale tab closed. Use /resume.');
        }
        const next = await openSession(host, { machine: dest, resume: targetTab.id, opened }, false, signal);
        if (closing) {
          tabs.open.splice(tabIndex, 1);
          if (!removed) tabs.closed.push(tab);
        }
        successor = next;
        return exit();
      }
      case '/side': {
        if (remote && /^tools(?:\s|$)/.test(arg)) throw new Error('Side tools require a local session.');
        const result = await sideConversation(actions, arg, {
          pick: (list) =>
            select('Saved side conversations', [
              { value: 'new', label: 'New side conversation' },
              ...list.map((s) => ({ value: s.id, label: s.id.slice(0, 8) + ' ' + show(s.turns[0].question) })),
            ]),
          ask: () => promptLine(tui, signal, 'Saved side question · @file for context'),
          approve: confirm,
          refs: fileRefsOf,
        });
        if (result?.draft) stageText(result.draft);
        if (result?.text) return view('Side thread', result.text.split('\n'));
        return;
      }
      case '/btw': {
        const q = arg || (await promptLine(tui, signal, 'Side question · uses recent context · no tools · not saved'));
        if (!q) return;
        const { answer } = await actions.sideQuestion(q);
        const lines = wrapTextWithAnsi(show(answer), Math.max(8, Math.floor(terminal.columns * 0.8)));
        const picked = await choose(
          'Side answer · Enter copies · Esc dismisses',
          lines.map((label, i) => ({ label: label || ' ', value: String(i) })),
        );
        if (picked !== undefined) {
          await clipboard(show(answer));
          say('Copied side answer');
        }
        return;
      }
      case '/undo':
      case '/redo': {
        idle();
        const direction = command === '/undo' ? 'undo' : 'redo';
        const result = await actions.history(direction, async (plan, label, scope) => {
          const choice = await select(label + ' turn? ' + scope, [
            { label: 'Cancel', value: 'no' },
            ...plan.files.map((label) => ({ label: label.replaceAll('\n', ' '), value: 'file' })),
            {
              label: 'Confirm ' + label,
              value: 'yes',
              description: show(plan.prompt).replaceAll('\n', ' ').slice(0, 90),
            },
          ]);
          if (choice !== 'yes') return false;
          idle();
          return true;
        });
        if (result) {
          if (restoredPrompt && editor.getExpandedText() === restoredPrompt) editor.setText('');
          restoredPrompt = undefined;
          if (
            direction === 'undo' &&
            result.prompt &&
            !editor.getExpandedText() &&
            !branch &&
            !attachments.size &&
            !review.length
          ) {
            stageText(show(result.prompt));
            restoredPrompt = editor.getExpandedText();
          }
          refreshThread();
          say(result.label + ' complete · ' + result.scope);
        }
        return;
      }
      case '/new': {
        idle();
        if (arg && !['local', 'worktree', 'branch', 'checkout'].includes(op))
          throw new Error('Use /new [local|worktree [base]|branch <new>|checkout <branch>]');
        if (cloudHost) {
          if (arg && arg !== 'local') throw new Error('Choose a configured Cloud project with /new.');
          const created = await newCloudThread(ctx, cloudHost, select, signal);
          if (!created) return;
          successor = await openSession(entry, { machine, resume: created }, false, signal);
          if (successor) exit();
          return;
        }
        const project = cwd;
        const settings = (await workspacesWorkspaces(target)).data.find((w) => w.cwd === project)?.worktree;
        const git =
          settings?.git || (op && op !== 'local')
            ? (await workspacesGit({ ...target, path: { id: project } })).data
            : undefined;
        const plan = initialPlan(settings, git);
        if (op) plan.mode = op === 'worktree' ? 'worktree' : 'local';
        if (plan.mode === 'ask') {
          const where = await options('Start new thread', ['local', 'worktree']);
          if (!where) return;
          plan.mode = where === 'worktree' ? 'worktree' : 'local';
        }
        if (plan.mode === 'worktree' || op === 'branch' || op === 'checkout') {
          if (!git?.git) throw new Error('This project has no Git repository.');
          localOnly();
          if (plan.mode === 'worktree') {
            plan.from = value || plan.from;
            if (git.dirty && settings?.carryChanges !== 'never') {
              const pick = await options('Uncommitted changes', ['leave in place', 'carry into new worktree']);
              if (!pick) return;
              plan.carry = pick.startsWith('carry');
            }
            if (settings?.setupScripts.length) {
              const script = await select('Worktree setup', [
                { label: 'No setup', value: '' },
                ...settings.setupScripts.map((x) => ({ label: x.name, value: x.id, description: x.command })),
              ]);
              if (script === undefined) return;
              plan.setup = script || null;
            }
          } else {
            if (!value) return appendDraft('/new ' + op + ' ');
            if (op === 'checkout') plan.localBranch = value;
            else plan.newBranch = value;
          }
          if (
            !(await confirm(
              plan.mode === 'worktree'
                ? 'Create worktree from ' + (plan.from ?? 'HEAD') + '?'
                : op + ' ' + value + ' in ' + project + '?',
            ))
          )
            return;
        }
        idle();
        return open(
          (
            await threadsCreate({
              ...target,
              body: { cwd: project, ...placementOf(plan, git, ''), harness: thread.harness },
            })
          ).data,
        );
      }
      case '/pin': {
        const pinned = arg === 'on' || (!arg && !thread.pinned);
        if (arg && !['on', 'off'].includes(arg)) throw new Error('Use /pin on|off.');
        thread.pinned = (await actions.patch({ pinned })).pinned;
        return say(thread.pinned ? 'Thread pinned' : 'Thread unpinned');
      }
      case '/delete':
      case '/archive':
      case '/unarchive': {
        idle();
        if (command === '/delete') {
          if (!(await confirm('Permanently delete ' + (title || id) + '? The worktree will be kept.'))) return;
          idle();
          await actions.removeThread();
          drafts.delete(draftKey);
          if (!removed) unavailable();
          return;
        }
        const archived = command === '/archive';
        if (archived && !(await confirm('Archive ' + (title || id) + ' and keep its worktree?'))) return;
        idle();
        thread.archived = (await actions.patch({ archived })).archived;
        return say(archived ? 'Archived · /unarchive to restore' : 'Thread restored');
      }
      case '/inbox': {
        const local = await callHost<BackendEndpoint>(ctx, 'backend', undefined, signal);
        const owners = await machinesAt(local, signal);
        const lists = await Promise.all(
          owners.map(async (owner) => {
            try {
              const threads = (
                await threadsList({
                  ...apiFor(scoped(local, owner)),
                  signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
                })
              ).data;
              checkOwner(owner.instanceId, threads);
              return sortThreads(threads)
                .filter((t) => inboxPriority(t).kind !== 'idle' || t.state.unseen)
                .map((t) => ({ owner, t }));
            } catch {
              return undefined;
            }
          }),
        );
        const rows = lists
          .flatMap((list) => list ?? [])
          .sort((a, b) => inboxPriority(a.t).rank - inboxPriority(b.t).rank || b.t.updatedAt - a.t.updatedAt);
        const offline = lists.filter((l) => !l).length;
        const caption = offline ? ' · ' + offline + ' unavailable' : '';
        if (!rows.length) return say('Inbox empty' + caption);
        const key = await choose(
          'Inbox · local and paired' + caption,
          rows.map(({ owner, t }, i) => ({
            value: String(i),
            label: clean(owner.name) + ' · ' + redact(clean(t.title || t.id).replaceAll('\n', ' ')),
            description: t.state.activity + ' · ' + t.id.slice(0, 8),
          })),
        );
        if (key === undefined) return;
        const { owner, t } = rows[Number(key)];
        successor = await openSession(local, { machine: owner, resume: t.id }, false, signal);
        if (successor) exit();
        return;
      }
      case '/project': {
        const projects = (await workspacesWorkspaces(target)).data;
        const project = await select(
          'Projects',
          projects.map((w) => ({ label: w.name + (w.hidden ? ' · hidden' : ''), description: w.cwd, value: w.cwd })),
        );
        if (!project) return;
        const choice = await options(project, [
          'threads',
          ...(cloudHost ? [] : ['new']),
          ...(remote ? [] : ['hide', 'show', 'collapse', 'expand', 'agents on', 'agents off']),
        ]);
        if (!choice) return;
        if (choice === 'new') {
          idle();
          return open((await threadsCreate({ ...target, body: { cwd: project } })).data);
        }
        if (choice === 'threads') {
          const rows = sortThreads((await threadsList({ ...target, query: { workspace: project } })).data);
          if (!rows.length) return say('No threads in this project');
          const selected = await select(
            project,
            rows.map((t) => ({ label: t.title || t.preview || t.id, description: t.state.activity, value: t.id })),
          );
          if (selected && selected !== id) return open((await threadsGet({ ...target, path: { id: selected } })).data);
          return;
        }
        if (!(await confirm(choice + ' · ' + project + '?'))) return;
        await workspacesPatchWorkspace({
          ...target,
          body: {
            cwd: project,
            ...(choice.startsWith('agents')
              ? { agents: choice.endsWith('on') }
              : ['hide', 'show'].includes(choice)
                ? { hidden: choice === 'hide' }
                : { collapsed: choice === 'collapse' }),
          },
        });
        return say('Project updated');
      }
      case '/archived':
      case '/switch':
      case '/resume': {
        const archived = command === '/archived';
        const threads = sortThreads(
          (await threadsList({ ...target, query: archived || arg ? { archived: '1' } : {} })).data,
        ).filter((t) => !archived || t.archived);
        if (!threads.length) return say(archived ? 'No archived threads' : 'No threads on this machine');
        if (ownerId) checkOwner(ownerId, threads);
        const label = (s: string) => redact(clean(s).replaceAll('\n', ' '), patterns);
        const selected =
          arg ||
          (
            await choose(
              (archived ? 'Archived threads · ' : 'Resume thread · ') + clean(machine?.name ?? 'Local'),
              threads.map((t) => ({
                value: (t.title ? '+' : '') + t.id,
                label:
                  (t.id === id ? '● ' : '') +
                  (t.pinned ? '★ ' : '') +
                  (t.state.unread || t.state.unseen ? '◆ ' : '') +
                  label(t.title || t.preview || t.id),
                description: t.state.activity + ' · ' + t.id.slice(0, 8) + ' · ' + label(t.cwd),
              })),
              false,
              true,
            )
          )?.replace(/^\+/, '');
        if (!selected) return;
        if (!arg && selected.includes(':')) {
          const [verb, key] = selected.split(':');
          const item = threads.find((t) => t.id === key);
          if (!item) return;
          const unavailableAction = blocked(verb);
          if (unavailableAction) throw new Error(unavailableAction);
          if (verb === 'rename') {
            const text = await promptLine(tui, signal, 'Rename thread', label(item.title ?? ''));
            if (text?.trim()) await rename(key, text.trim());
          } else if (
            verb === 'delete' &&
            (await confirm('Permanently delete ' + label(item.title || key) + '? Worktree stays on disk.'))
          ) {
            await sessionActions(target, key).removeThread();
            if (key === id) {
              unavailable();
              return;
            }
          }
          return action(command, '', choose, signal);
        }
        const matches = threads.filter((t) => t.id.startsWith(selected));
        const found = threads.find((t) => t.id === selected) ?? (matches.length === 1 ? matches[0] : undefined);
        if (!found)
          throw new Error(
            matches.length ? 'Ambiguous thread ID. Enter a longer prefix.' : 'Unknown thread on this machine.',
          );
        if (found.id === id && !removed) return say('Already on this thread.');
        const detail = (await threadsGet({ ...target, path: { id: found.id } })).data;
        if (api.baseUrl !== target.baseUrl || api.auth !== target.auth)
          throw new Error('Connection changed. Select again.');
        return open(detail);
      }
      case '/name':
        if (!arg) return say(title || 'Untitled · /name <title>');
        await rename(id, arg);
        return say('Renamed · ' + title);
      case '/detach': {
        const key =
          arg ||
          (await select(
            'Remove attachment',
            [...attachments.keys()].map((path, i) => ({ label: path, value: String(i + 1) })),
          ));
        if (!key) return;
        const path = [...attachments.keys()][Number(key) - 1];
        if (!path) throw new Error('Unknown attachment.');
        attachments.delete(path);
        return renderAttachments();
      }
      case '/feedback':
      case '/search': {
        const candidates = agent.messages.flatMap((m) => {
          if (command === '/feedback' && (m.role !== 'assistant' || !contentToText(m.content).trim())) return [];
          const text = row(m, true, true, show).trim().replace(/\s+/g, ' ');
          const hit = command === '/search' ? text.toLowerCase().indexOf(arg.toLowerCase()) : 0;
          if (hit < 0) return [];
          return [
            {
              value: m.id,
              label: text.slice(Math.max(0, hit - 50), Math.max(0, hit - 50) + 240) || m.role,
              description: m.role,
            },
          ];
        });
        const selected = await select(command === '/feedback' ? 'Rate response' : 'Find in transcript', candidates);
        if (!selected) return;
        if (command === '/search') {
          const i = agent.messages.findIndex((m) => m.id === selected);
          if (i < 0) return;
          const message = agent.messages[i];
          if (
            regular ||
            !row(message, transcript.expanded, transcript.reasoning, show).toLowerCase().includes(arg.toLowerCase())
          )
            return view(
              regular ? 'Search match · use terminal scrollback for context' : 'Search match',
              row(message, true, true, show).trimStart().split('\n'),
              arg,
            );
          transcript.jump(i, arg);
          return draw();
        }
        const rating = await options('Feedback', ['up', 'down', 'clear']);
        if (!rating) return;
        await actions.rate({ messageId: selected, rating: rating === 'up' || rating === 'down' ? rating : null });
        return say('Feedback saved');
      }
      case '/edit':
      case '/regenerate':
      case '/turns': {
        const blocks = buildTranscript(() => 'Branch summary', agent.messages);
        const { turns } = indexTurns(blocks);
        const users = blocks.filter((b) => b.kind === 'user');
        const found =
          arg === 'last'
            ? users.at(-1)?.id
            : await select(
                command === '/turns' ? 'Jump to turn' : command === '/edit' ? 'Edit and branch' : 'Regenerate turn',
                blocks.flatMap((b) =>
                  b.kind === 'user'
                    ? [
                        {
                          value: b.id,
                          label: turns.get(b.id) + ' · ' + b.text,
                          description: b.images.length ? b.images.length + ' images' : '',
                        },
                      ]
                    : [],
                ),
              );
        if (found && command !== '/turns') {
          switching();
          const msg = agent.messages.find((m) => m.id === found && m.role === 'user');
          if (!msg) throw new Error('Turn no longer available.');
          const block = users.find((b) => b.id === found);
          const content = userContent(msg);
          if (command === '/regenerate' && !(await confirm('Run this turn again as a new branch?'))) return;
          switching();
          const merged = [...pinnedChips(skills)];
          for (const chip of block?.skills ?? []) {
            if (!merged.some((c) => chipKey(c) === chipKey(chip))) merged.push({ ...chip, pinned: false });
          }
          if (merged.length > MAX_COMPOSER_CHIPS) throw new Error('Unpin a skill before restoring this turn.');
          const tree = await unwrap(treeGet(req));
          switching();
          if (!('rows' in tree) || tree.readOnly || (acp && !tree.revision))
            throw new Error('This session history is read-only.');
          branch = tree.revision ? { turnId: found, cut: 'before', expectedRevision: tree.revision } : found;
          skills = merged;
          attachments = new Map(
            content.images.map((image, i) => {
              const path = 'image-' + (i + 1);
              return [path, { ...image, path }];
            }),
          );
          editor.setText('');
          stageText(content.text);
          renderAttachments();
          if (command === '/regenerate') {
            editor.setText('');
            void sendPrompt(content.text, false).catch((error) => {
              if (!editor.getExpandedText()) stageText(content.text);
              say(reason(error));
            });
          } else say('Edit the draft and send to branch · Esc cancels');
          return;
        }
        if (found) {
          const index = agent.messages.findIndex((m) => m.id === found);
          if (regular && index >= 0)
            return view(
              'Turn · use terminal scrollback for context',
              row(agent.messages[index], true, true, show).trimStart().split('\n'),
            );
          if (index >= 0) transcript.jump(index);
          draw();
        }
        return;
      }
      case '/label': {
        idle();
        if (!op) throw new Error('Use /label <entry-id> [name] or choose Label in /tree.');
        await actions.label({ targetId: op, label: value || null });
        return say(value ? 'Label saved' : 'Label removed');
      }
      case '/fork':
      case '/clone':
      case '/tree': {
        switching();
        let entryId: string | undefined;
        if (command === '/tree' || (command === '/fork' && arg !== 'current')) {
          if (arg === 'raw' && command === '/tree') {
            if (acp) throw new Error('Raw session entries require the Pi engine.');
            const { data } = await treeGet({ ...req, query: { raw: '1' } });
            if ('entries' in data)
              return view(
                'Raw session entries',
                data.entries.map((row) => JSON.stringify(row)),
              );
          }
          const tree = await unwrap(treeGet(req));
          if (!('rows' in tree)) throw new Error('No session tree.');
          const portable = tree.branchMode === 'portable';
          const hidden = new Set<string>();
          for (const r of tree.rows)
            if (r.parentId && (hidden.has(r.parentId) || folded.has(r.parentId))) hidden.add(r.id);
          const rows = tree.rows
            .filter((r) => command !== '/tree' || arg || !hidden.has(r.id))
            .filter((r) => command !== '/tree' || treeFilter(r, arg))
            .filter(
              (r) =>
                (r.endId || (tree.readOnly && r.kind === 'turn')) &&
                r.kind !== 'ghost' &&
                (command === '/tree' || r.kind !== 'root'),
            );
          const chosen = await select(
            'Session tree · ' + tree.forks + ' forks',
            rows.map((r) => ({
              value: r.id,
              label:
                (folded.has(r.id) ? '▸ ' : r.isLeaf ? '● ' : r.onActivePath ? '│ ' : '└ ') +
                r.number +
                ' ' +
                (r.label || r.preview || r.kind),
              description: [r.model, r.label && r.timestamp, ...r.sub.map((s) => s.name + ' ' + (s.target ?? ''))]
                .filter(Boolean)
                .join(' · '),
            })),
          );
          const row = rows.find((r) => r.id === chosen);
          if (!row) return;
          if (tree.readOnly) return view('Read-only history', [show(row.preview)]);
          if (!row.endId) return;
          entryId = row.endId;
          if (command === '/tree') {
            const mode = await options('Turn ' + row.number, [
              ...(!portable || !row.onActivePath ? ['Navigate'] : []),
              ...(portable ? (row.isLeaf ? [] : ['Continue after']) : ['Fork', 'Clone', 'Summarize and navigate']),
              ...(row.childCount ? [folded.has(row.id) ? 'Unfold' : 'Fold'] : []),
              'Copy preview',
              ...(portable ? [] : ['Label', 'Remove label']),
            ]);
            if (!mode) return;
            switching();
            if (mode === 'Fold' || mode === 'Unfold') {
              if (mode === 'Fold') folded.add(row.id);
              else folded.delete(row.id);
              return action('/tree', '', choose, signal);
            }
            if (mode === 'Copy preview') {
              await clipboard(show(row.preview));
              return say('Copied preview');
            }
            const labelId = row.kind === 'root' ? entryId : row.id;
            if (mode === 'Label') return appendDraft('/label ' + labelId + ' ');
            if (mode === 'Remove label') return action('/label', labelId, choose, signal);
            if (mode === 'Continue after') {
              if (!tree.revision) throw new Error('Refresh the session tree before branching.');
              branch = { turnId: row.id, cut: 'after', expectedRevision: tree.revision };
              return renderAttachments();
            }
            if (mode === 'Navigate' || mode === 'Summarize and navigate') {
              const targetId = portable ? latestBranchEntry(tree.rows, row).endId : entryId;
              if (!targetId) throw new Error('This branch is unavailable. Refresh the tree.');
              const result = await actions.navigate({
                targetId,
                expectedRevision: tree.revision,
                summarize: mode !== 'Navigate',
              });
              if (!result.cancelled) {
                if (result.editorText) editor.setText(clean(result.editorText));
                refreshThread();
              }
              return;
            }
            command = mode === 'Fork' ? '/fork' : '/clone';
          }
        }
        switching();
        return open(await actions.branch(command === '/fork' ? 'fork' : 'clone', entryId));
      }
      case '/import':
        switching();
        if (!arg) throw new Error('Use /import <session.jsonl>');
        return open(await actions.import(resolve(cwd, arg), cwd));
      case '/export': {
        if (arg && !(await confirm('Export session to ' + arg + '?'))) return;
        const result = await actions.export(arg);
        return say('Exported ' + result.format + ' · ' + result.path);
      }
      case '/reload': {
        idle();
        const result = await actions.reload();
        await loadCommands();
        void updateStats();
        return say('Reloaded · ' + result.commands + ' commands');
      }
      case '/copy': {
        if (arg) {
          const messages = agent.messages
            .flatMap((m) =>
              m.role === 'assistant' || m.role === 'user' || m.role === 'tool'
                ? [{ role: m.role, text: contentToText(m.content) }]
                : [],
            )
            .filter((m) => m.text.trim());
          const index = await select(
            'Copy message',
            messages
              .map((m, i) => ({ label: m.role + ' · ' + m.text.slice(0, 200).replaceAll('\n', ' '), value: String(i) }))
              .reverse(),
          );
          if (index === undefined) return;
          await clipboard(show(messages[Number(index)].text));
          return say('Copied message');
        }
        const last = agent.messages.findLast((m) => m.role === 'assistant' && contentToText(m.content).trim());
        if (!last || last.role !== 'assistant') throw new Error('No assistant response to copy.');
        await clipboard(show(contentToText(last.content)));
        return say('Copied response');
      }
      case '/paste': {
        const bytes = await clipboard();
        signal.throwIfAborted();
        if (!bytes) throw new Error('No clipboard image.');
        return stage([], bytes);
      }
      case '/session':
      case '/stats': {
        const data = await actions.stats();
        const line =
          (data.model?.name ?? 'No model') +
          ' · ' +
          data.thinkingLevel +
          ' · ' +
          data.tokens.total +
          ' tokens · $' +
          data.cost.toFixed(4);
        if (command === '/stats') return say(line);
        return view('Session', [
          line,
          id,
          cwd,
          data.sessionFile ?? '',
          data.totalMessages + ' messages · ' + data.toolCalls + ' tool calls',
          data.contextTokens + ' / ' + data.contextWindow + ' context tokens',
          ...data.diagnostics.map((d) => d.message),
        ]);
      }
      case '/cost': {
        const data = await actions.cost();
        return view('Cost · $' + data.totals.cost.toFixed(4), [
          ...data.byModel.map((m) => m.provider + '/' + m.model + ' · ' + m.total + ' tokens · $' + m.cost.toFixed(4)),
          ...data.byTurn.map((t) => 'Turn ' + t.turn + ' · $' + t.cost.toFixed(4) + ' · ' + t.preview),
        ]);
      }
      case '/context': {
        const data = (await sessionContext(req)).data;
        return view(
          'Context · ' + data.estimatedTokens + ' tokens',
          data.groups.map((g) => g.kind + ' · ' + g.count + ' · ' + g.tokens + ' tokens'),
        );
      }
      case '/model':
      case '/scoped-models':
      case '/thinking': {
        const mutable = () => {
          if (phase !== 'running') return idle();
          signal.throwIfAborted();
          if (!connected || api.auth !== target.auth || api.baseUrl !== target.baseUrl)
            throw new Error('Connection changed.');
        };
        mutable();
        const thinking = command === '/thinking';
        if (arg === 'next' && command !== '/scoped-models') {
          stats = await actions.setModel({ cycle: { target: thinking ? 'thinking' : 'model' } });
        } else {
          const list = await actions.models();
          if (thinking) {
            const level = arg || (await options('Thinking · ' + list.thinkingLevel, list.thinkingLevels));
            if (!level) return;
            const thinkingLevel = ThinkingLevelSchema.parse(level);
            if (!list.thinkingLevels.includes(thinkingLevel)) throw new Error('Unsupported thinking level.');
            mutable();
            stats = await actions.setModel({ thinkingLevel });
          } else {
            const selected =
              arg ||
              (await select(
                command === '/model' ? 'Select model' : 'Toggle pinned model',
                list.models.map((m) => ({
                  value: m.provider + '/' + m.id,
                  label: (m.pinned ? '★ ' : '') + m.name,
                  description: m.provider + '/' + m.id,
                })),
              ));
            if (!selected) return;
            const model = matchModel(list.models, selected);
            if (!model) throw new Error('Unknown model. Use /model to see available models.');
            mutable();
            if (command === '/scoped-models') {
              await actions.pin(list.pinned, model);
              return say('Updated pinned models.');
            }
            stats = await actions.setModel({ provider: model.provider, modelId: model.id });
          }
        }
        state(phase);
        return say(
          (phase === 'running' ? 'Next request · ' : '') +
            (stats.model?.name ?? 'No model') +
            ' · ' +
            stats.thinkingLevel,
        );
      }
      case '/compact':
        idle();
        state('updating');
        try {
          await actions.compact(arg);
        } finally {
          state('ready');
          refreshThread();
        }
        return;
      case '/queue': {
        const queue = await actions.queue();
        live.queue = queue;
        state(phase);
        const items = queueItems(queue);
        if (!items.length) return say('Queue empty');
        const index =
          (op === 'clear' || op === 'merge' ? '1' : rest[0]) ??
          (await select(
            'Queued messages',
            items.map((item, i) => ({
              value: String(i + 1),
              label: i + 1 + ' · ' + item.text.replace(/\s+/g, ' '),
              description: item.kind,
            })),
          ));
        if (!index) return;
        const item = items[Number(index) - 1];
        if (!item) throw new Error('Unknown queue item.');
        const edit = op || (await options('Queue action', ['edit', 'remove', 'promote', 'merge', 'clear']));
        if (!edit) return;
        if (edit === 'clear' && !(await confirm('Clear the entire queue?'))) return;
        try {
          await editQueue(actions, edit, item, (snapshot) => {
            live.queue = snapshot;
          });
          if (edit === 'edit') stageText(item.text);
        } finally {
          state(phase);
        }
        return;
      }
      case '/skills': {
        const list = catalog.filter((c) => !c.disabled && (c.source === 'skill' || c.source === 'prompt'));
        const pin = op === 'pin';
        const name =
          (pin ? value : arg) ||
          (await select(
            pin ? 'Pin or unpin skill' : 'Skills and templates',
            list.map((c) => ({ value: c.name, label: c.name, description: c.description })),
          ));
        if (!name) return;
        const chosen = list.find((c) => c.name === name);
        const chip = chosen && chipOfCommand(chosen);
        if (!chip) throw new Error('Unknown skill or template.');
        const exists = skills.some((s) => chipKey(s) === chipKey(chip));
        if (!exists && skills.length >= MAX_COMPOSER_CHIPS) throw new Error('Too many skills.');
        skills = [
          ...(exists
            ? pin
              ? withPinToggled(skills, chip)
              : withoutChip(skills, chip)
            : withChip(skills, { ...chip, pinned: pin })),
        ];
        savePins();
        return renderAttachments();
      }
      case '/actions': {
        const selected = await select(
          'Composer actions',
          registrations.flatMap((r) =>
            r.op === 'remove'
              ? []
              : [{ value: r.id, label: r.op === 'action' ? r.label : r.title, description: r.text }],
          ),
        );
        const item = registrations.find((r) => r.id === selected);
        if (item && item.op !== 'remove') {
          if (item.id === 'pi-kit.extension-draft') stageText(item.text);
          else appendDraft(item.text);
        }
        return;
      }
      case '/conflicts': {
        const { leases, others } = await actions.coordination();
        return view('Shared workspace · ' + leases.length + ' file leases', [
          ...leases.map((l) => l.path + ' · ' + l.title + ' · ' + l.threadId.slice(0, 8)),
          ...others.map((t) => t.title + ' · ' + t.state + ' · ' + t.relation),
        ]);
      }
      case '/files': {
        const writable = !cloudHost && phase !== 'waiting';
        const workspace = workspaceActions(target, folder);
        const name = async (label: string, parent: string, initial = '') => {
          const input = await promptLine(tui, signal, show(label), initial);
          if (!input) return;
          if (input === '.' || input === '..' || input.toLowerCase() === '.git' || /[\\/\p{Cc}]/u.test(input))
            throw new Error('Enter a single file or folder name.');
          return parent ? parent + '/' + input : input;
        };
        const updatePaths = (path: string, to?: string) => {
          for (const [key, file] of [...attachments]) {
            if (file.mimeType || !(file.path === path || file.path.startsWith(path + '/'))) continue;
            attachments.delete(key);
            if (to) {
              const next = to + file.path.slice(path.length);
              attachments.set(next, { path: next });
            }
          }
          renderAttachments();
          say(to ? 'Renamed ' + path + ' to ' + to : 'Deleted ' + path);
        };
        let dir = '',
          q = arg,
          ignored = false;
        for (;;) {
          const files = q ? await workspace.files(q) : await unwrap(workspace.tree(dir, ignored));
          const selected = await select(q ? 'Files · ' + q : dir || folder, [
            ...files.map((f, i) => ({ label: (f.dir ? '▸ ' : '') + f.path, value: String(i) })),
            ...(writable && !q
              ? [
                  { value: 'file', label: '+ New file' },
                  { value: 'folder', label: '+ New folder' },
                  ...(!remote && !dir ? [{ value: 'git', label: 'Initialize Git repository' }] : []),
                ]
              : []),
            ...(dir || q ? [{ label: '..', value: 'up' }] : []),
            ...(q ? [] : [{ label: ignored ? 'Hide ignored files' : 'Show ignored files', value: 'ignored' }]),
          ]);
          if (!selected) return;
          if (selected === 'file' || selected === 'folder') {
            const path = await name('Create ' + selected + ' in ' + (dir || folder), dir);
            if (path) {
              idle();
              await workspace.create(path, selected === 'folder');
              say('Created ' + path);
            }
            continue;
          }
          if (selected === 'git') {
            if (await confirm('Initialize Git in ' + folder + '?')) {
              idle();
              await workspace.initGit();
              say('Git initialized');
            }
            continue;
          }
          if (selected === 'ignored') {
            ignored = !ignored;
            continue;
          }
          if (selected === 'up') {
            dir = dir.split('/').slice(0, -1).join('/');
            q = '';
            continue;
          }
          const f = files[Number(selected)];
          const pick = await options(f.path, [
            ...(f.dir ? ['Browse'] : ['Preview', ...(phase === 'waiting' ? [] : ['Reference']), 'Diff']),
            ...(!remote ? ['Open in editor', 'Reveal'] : []),
            ...(writable ? ['Rename', 'Delete'] : []),
          ]);
          if (pick === 'Delete') {
            if (await confirm('Delete ' + f.path + (f.dir ? ' and all its contents' : '') + '?')) {
              idle();
              await workspace.remove(f.path);
              updatePaths(f.path);
            }
            continue;
          }
          if (pick === 'Rename') {
            const cut = f.path.lastIndexOf('/');
            const to = await name('Rename ' + f.path, cut < 0 ? '' : f.path.slice(0, cut), f.path.slice(cut + 1));
            if (to && to !== f.path) {
              idle();
              await workspace.rename(f.path, to);
              updatePaths(f.path, to);
            }
            continue;
          }
          if (pick === 'Open in editor' || pick === 'Reveal') {
            const result = await (pick === 'Reveal' ? workspace.reveal(f.path) : workspace.open(f.path));
            if (!result.opened) throw new Error(result.reason || 'Could not open path.');
            return;
          }
          if (pick === 'Browse') {
            dir = f.path;
            q = '';
            continue;
          }
          if (pick === 'Preview') await view(f.path, (await unwrap(workspace.preview(f.path))).text.split('\n'));
          if (pick === 'Reference') {
            if (attachments.size >= 20) throw new Error('Too many files for one message.');
            attachments.set(f.path, { path: f.path });
            say('');
            return renderAttachments();
          }
          if (pick === 'Diff') return action('/changes', 'worktree ' + f.path, choose, signal);
        }
      }
      case '/diff':
      case '/changes': {
        const projectKey = JSON.stringify([ownerId, cloudHost, folder]);
        const remembered = tabs.scopes.get(projectKey);
        const specified = ['thread', 'worktree', 'outcome', 'base', 'combined', 'last'].includes(op);
        const source: ChangeSource = specified
          ? (op as ChangeSource)
          : command === '/diff'
            ? (remembered?.source ?? 'worktree')
            : 'thread';
        const base = !branchSource(source)
          ? undefined
          : !specified
            ? remembered?.base
            : rest[0] || (await promptLine(tui, signal, 'Compare with local branch', remembered?.base ?? 'main'));
        if (branchSource(source) && !base) return;
        const list = await actions.changes(source, base);
        if (!list.files.length) return say(list.note || 'No changed files');
        const requested = !specified
          ? arg
          : branchSource(source)
            ? rest.slice(1).join(' ')
            : arg.slice(op.length).trimStart();
        if (requested && !list.files.some((f) => f.path === requested)) return say('No changes for ' + requested);
        let file =
          requested ||
          (await select(
            'Changes · ' + source,
            list.files.map((f) => ({
              value: f.path,
              label: f.path,
              description: f.status + ' +' + f.added + ' −' + f.removed,
            })),
          ));
        if (!file) return;
        const commentable = commentSource(source) ? source : false;
        const editable = !cloudHost && phase !== 'waiting' && commentable;
        const readReview = async (signal: AbortSignal) => {
          const owner = sessionActions({ ...target, signal }, id);
          const [comments, coordination, score] = await Promise.all([
            commentable ? owner.comments() : [],
            owner.coordination().catch(() => undefined),
            source === 'outcome' ? owner.score().catch(() => undefined) : undefined,
          ]);
          return { comments, leases: coordination?.leases ?? [], labels: score && !score.stale ? score.hunks : [] };
        };
        const [diff, context] = await Promise.all([actions.diff(file, source, base), readReview(signal)]);
        if (command === '/diff' || specified) tabs.scopes.set(projectKey, { source, base });
        const markKey = JSON.stringify([draftKey, source, base]);
        const marks = tabs.marks.get(markKey) ?? new Map<string, string>();
        tabs.marks.set(markKey, marks);
        const result = await viewDiff(
          tui,
          signal,
          diff,
          list.files,
          (path, signal) => sessionActions({ ...target, signal }, id).diff(path, source, base),
          (text) => externalEdit(tui, text),
          cloudHost ? undefined : actions.mark,
          marks,
          context,
          show,
          editable,
          readReview,
          async (comment, comments) => {
            const next = comments.filter((c) => c.id !== comment.id);
            try {
              const merged = await actions.saveComments(comments, [...next, comment]);
              comments.splice(0, comments.length, ...merged);
            } catch (e) {
              if (e instanceof ReviewConflict && e.latest) comments.splice(0, comments.length, ...e.latest);
              throw e;
            }
            listedReview = undefined;
            // Already attached review text remains the exact batch the user approved.
          },
        );
        if (!result) return;
        file = result.file;
        const pick = result.action;
        if (pick === 'source') {
          const scope = await options('Diff source', ['thread', 'worktree', 'outcome', 'last', 'base', 'combined']);
          if (scope) return action('/changes', scope, choose, signal);
          return;
        }
        if (pick === 'attach' && editable) {
          listedReview = undefined;
          return action('/review', 'send', choose, signal);
        }
        if (!editableSource(source) || cloudHost) return;
        if (pick === 'revert') {
          idle();
          if (!(await confirm('Discard changes to ' + file + ' and remove its review comments?'))) return;
          idle();
          await actions.revert({ source, file, confirm: true });
          marks.delete(file);
          review = review.filter((c) => c.file !== file);
          renderAttachments();
          say('Reverted ' + file);
        } else if (pick === 'stage' || pick === 'all') {
          if (await confirm('Stage ' + (pick === 'all' ? 'all ' + source + ' changes' : file) + '?')) {
            const result = await actions.stage({
              source,
              files: pick === 'stage' ? [file] : source === 'thread' ? list.files.map((f) => f.path) : undefined,
            });
            say('Staged ' + result.staged + ' files');
          }
        }
        return;
      }
      case '/review': {
        // Numbers refer to the displayed snapshot even if a different client removes a row.
        const base =
          (op === 'edit' || op === 'remove' || op === 'clear') && listedReview
            ? listedReview
            : await actions.comments();
        if (!op || op === 'send') {
          if (op === 'send' && !base.length) throw new Error('No review comments.');
          const approved = approvedReview(listedReview, base);
          if (!op || !approved) {
            const changed = listedReview && !approved;
            await view(
              (changed ? 'Review changed · ' : 'Review · ') + '/review send attaches these comments',
              base.map((c, i) => i + 1 + ' · ' + commentRef(c) + '\n' + c.snippet + '\n↳ ' + c.text),
            );
            listedReview = base;
            if (!op || !(await confirm('Attach these ' + commentCount(base.length) + '?'))) return;
          }
          idle();
          review = approved ?? structuredClone(base);
          renderAttachments();
          return say('Comments attached to next message · /clear detaches');
        }
        if (cloudHost) throw new Error('Cloud review comments are read-only.');
        const comments = structuredClone(base);
        if (op === 'add') {
          const match = /^add (thread|worktree) (old|new):(\d+)(?:-(\d+))? ("(?:[^"\\]|\\.)*")\s+([\s\S]+)$/.exec(arg);
          if (!match) throw new Error('Select a diff line in /changes, then enter your comment.');
          const [, scope, side, num, last, raw, text] = match;
          const file = JSON.parse(raw) as string;
          const diff = await actions.diff(file, scope === 'thread' ? 'thread' : 'worktree');
          const line = Number(num),
            endLine = Number(last ?? num);
          comments.push({
            id: crypto.randomUUID(),
            file,
            side: side === 'old' ? 'old' : 'new',
            line,
            endLine: last ? endLine : undefined,
            snippet: snippetOf(diff, side === 'old' ? 'old' : 'new', line, endLine, true),
            text,
          });
        } else if (op === 'edit' && comments[Number(rest[0]) - 1] && rest.length > 1) {
          comments[Number(rest[0]) - 1].text = rest.slice(1).join(' ');
        } else if (op === 'remove' && comments[Number(value) - 1]) {
          comments.splice(Number(value) - 1, 1);
        } else if (op === 'clear') {
          if (!(await confirm('Clear shared review comments?'))) return;
          comments.length = 0;
        } else throw new Error('Use /review [send|edit <number> <text>|remove <number>|clear]');
        listedReview = undefined;
        const merged = await actions.saveComments(base, comments);
        if (op === 'remove' || op === 'clear') {
          const deleted = new Set(base.filter((c) => !comments.some((after) => after.id === c.id)).map((c) => c.id));
          review = review.filter((c) => !deleted.has(c.id));
          renderAttachments();
        }
        return say(op === 'edit' ? 'Updated review comment ' + rest[0] : 'Saved ' + merged.length + ' review comments');
      }
      case '/terminal':
        if (arg !== 'kill') throw new Error('Use /terminal or /terminal kill');
        if (await confirm('Terminate the shared project shell and its processes?')) {
          await workspaceActions(target, folder).kill();
          say('Project shell stopped');
        }
        return;
      case '/engine': {
        switching();
        const providers = (await acpProvidersList(target)).data.filter((p) => p.installed);
        const selected =
          arg || (await options('Engine · ' + (acp ?? 'pi'), ['pi', ...providers.map((p) => p.id), 'restart']));
        if (!selected) return;
        if (selected === 'restart') {
          if (!(await confirm('Start a fresh thread with the current engine?'))) return;
          switching();
          return open((await threadsCreate({ ...target, body: { cwd, harness: thread.harness } })).data);
        }
        if (selected === (acp ?? 'pi')) return say('Already using ' + selected);
        if (selected !== 'pi' && !providers.some((p) => p.id === selected))
          throw new Error('Choose an installed engine in /engine.');
        if (
          !(await confirm(
            'Switch this thread and its history to ' +
              selected +
              (selected === 'pi' ? '?' : '? External agents run outside the Pi sandbox.'),
          ))
        )
          return;
        switching();
        const updated = await actions.switchHarness(
          selected === 'pi' ? { kind: 'pi' } : { kind: 'acp', agentId: selected },
          () =>
            confirm(
              'The original Pi file is missing. Rebuild from saved messages and branches? Some Pi-specific details may be lost.',
            ),
        );
        if (updated) return open(updated);
        return;
      }
      case '/options': {
        if (!acp) return say('Use /model and /thinking for Pi.');
        const entries = await actions.options().catch(() => thread.harnessOptions ?? []);
        if (!entries.length) return say('No engine options available.');
        const key = await select(
          acp,
          entries.map((o) => ({ label: o.name, value: o.id, description: harnessOptions[o.id]?.value ?? o.current })),
        );
        const item = entries.find((o) => o.id === key);
        if (!item) return;
        const val = await select(
          item.name,
          item.choices.map((o) => ({ label: o.name, value: o.id })),
        );
        if (val !== undefined) {
          harnessOptions = { ...harnessOptions, [item.id]: { value: val, category: item.category } };
          renderAttachments();
          say('Engine setting attached to next message');
        }
        return;
      }
      case '/protection': {
        const info = await actions.protection();
        if (!arg)
          return say(
            info.mode + ' · ' + info.state + ' · ' + (info.reason ?? info.platform) + ' · /protection sandboxed|bypass',
          );
        localOnly();
        if (arg !== 'sandboxed' && arg !== 'bypass') throw new Error('Choose sandboxed or bypass');
        idle();
        const recover = info.state === 'recovery-required';
        const windows = info.platform === 'win32' && arg === 'sandboxed' && !info.experimentalWindowsAccepted;
        if (recover && !(await confirm('Recover while prior sandbox processes may still run?'))) return;
        if (
          !(await confirm(
            arg === 'bypass'
              ? 'Allow tools to run directly on the host without sandboxing?'
              : windows
                ? 'Accept experimental Windows sandboxing?'
                : 'Enable sandboxing?',
          ))
        )
          return;
        idle();
        const result = await actions.protect({
          mode: arg,
          confirmBypass: arg === 'bypass',
          confirmRecovery: recover,
          experimentalWindowsAccepted: windows || undefined,
        });
        return say(result.mode + ' · ' + result.state + ' ' + (result.reason ?? ''));
      }
      case '/agents': {
        if (acp) {
          const { tasks } = await actions.activity();
          if (!tasks.length) return say('No engine tasks.');
          const key = await select(
            'Engine tasks',
            tasks.map((t) => ({ label: t.title || t.id, description: t.state, value: t.id })),
          );
          const task = tasks.find((t) => t.id === key);
          if (!task) return;
          const act = await select(task.title ?? key ?? acp, [
            { label: 'Details', value: 'details' },
            ...task.permissions.map((p, i) => ({ label: p.title, description: p.detail, value: String(i) })),
            ...(task.canCancel ? [{ label: 'Cancel task', value: 'cancel' }] : []),
          ]);
          if (!act) return;
          if (act === 'details')
            return view(task.title ?? acp, [
              task.description ?? '',
              ...task.entries.map((e) => e.text + ' ' + (e.detail ?? '')),
              task.error ?? '',
            ]);
          if (act === 'cancel') {
            if (await confirm('Stop this task?')) await actions.task(task.id, { type: 'cancel' });
            return;
          }
          const permission = task.permissions[Number(act)];
          const choice = await options(permission.title, permission.choices);
          if (choice && (await confirm(permission.title + ' · ' + choice + '?')))
            await actions.task(task.id, { type: 'answer', request: permission.id, choice });
          return;
        }
        const agents = (await bgAgentsList(req)).data;
        if (op === 'next' || op === 'prev') {
          if (!agents.length) return say('No background agents');
          return action('/agents', agents[op === 'next' ? 0 : agents.length - 1].id + ' watch', choose, signal);
        }
        const key =
          op ||
          (await select(
            'Background agents',
            agents.map((a) => ({
              value: a.id,
              label: a.name,
              description: a.activity + ' · ' + a.status + ' · ' + a.id,
            })),
          ));
        if (!key) return;
        const a = agents.find((a) => a.id === key);
        if (!a) throw new Error('Unknown agent ID.');
        const cmd =
          rest[0] ||
          (await options(a.name, [
            'details',
            'watch',
            'follow',
            'message',
            ...(a.question ? ['answer'] : []),
            'stop',
            'resume',
            'remove',
          ]));
        const call = { ...target, path: { id, agent: a.id } };
        const text = rest.slice(cmd === 'answer' ? 2 : 1).join(' ');
        switch (cmd) {
          case undefined:
            return;
          case 'watch': {
            const active = threadAgent(url, headers, 'pi-bg');
            active.threadId = a.id;
            watching = active;
            active.subscribe({
              onMessagesChanged: () => {
                if (watching === active && !lifetime.signal.aborted) draw();
              },
            });
            void active.connectAgent().catch((error) => {
              if (watching === active) {
                leaveAgent();
                say(reason(error));
              }
            });
            scroll(Infinity);
            state(phase);
            return;
          }
          case 'details':
            return view(a.name, [
              a.id,
              a.model ?? '',
              a.brief,
              a.report ?? '',
              a.question?.text ?? '',
              ...(a.question?.choices ?? []),
              a.status + ' · $' + a.cost.toFixed(4),
            ]);
          case 'stop':
            if (await confirm('Stop ' + a.name + '?')) await bgAgentsStop(call);
            else return;
            break;
          case 'resume':
            await bgAgentsResume(call);
            break;
          case 'remove':
            if (await confirm('Remove ' + a.name + '?')) await bgAgentsRemove(call);
            else return;
            break;
          case 'follow':
          case 'message':
          case 'answer':
            if (cmd === 'answer' && (!a.question || (rest[1] && rest[1] !== a.question.id)))
              throw new Error('Question changed. Select the agent again.');
            if (!text) {
              if (a.question) say(a.question.text);
              return appendDraft('/agents ' + a.id + ' ' + cmd + ' ' + (cmd === 'answer' ? a.question?.id + ' ' : ''));
            }
            if (cmd !== 'answer')
              await bgAgentsMessage({ ...call, body: { text, mode: cmd === 'follow' ? 'followUp' : 'steer' } });
            else if (a.question) await bgAgentsAnswer({ ...call, body: { question: a.question.id, text } });
            else throw new Error('No pending agent question.');
            break;
          default:
            throw new Error('Use /agents to select an action.');
        }
        return say('Updated ' + a.name);
      }
      case '/worktree': {
        if (arg === 'new') return action('/new', 'worktree', choose, signal);
        if (!thread.worktree && op !== 'handoff') return say('Local thread · /new worktree or /worktree handoff');
        const cmd =
          op ||
          (await options(
            'Worktree',
            remote ? ['status'] : ['status', 'sync', 'merge', 'abort', 'branch', 'handoff', 'remove'],
          ));
        if (!cmd) return;
        if (cmd === 'status') {
          const w = (await worktreeState(req)).data;
          return view('Worktree', [
            w.path,
            w.branch ?? 'Detached',
            w.ahead + ' ahead · ' + w.behind + ' behind · ' + w.dirty + ' changed',
            ...w.conflicts,
          ]);
        }
        localOnly();
        switching();
        if (
          (cmd === 'sync' && value && !['merge', 'rebase'].includes(value)) ||
          (cmd === 'merge' && value && !['merge', 'pr'].includes(rest[0])) ||
          (cmd === 'handoff' && value && value !== 'carry')
        )
          throw new Error('Use sync merge|rebase, merge merge|pr [message], or handoff [carry].');
        if (cmd === 'branch' && !value) return appendDraft('/worktree branch ');
        if (!(await confirm(cmd + ' worktree ' + (thread.worktree?.path ?? cwd) + ' ' + value + '?'))) return;
        switching();
        switch (cmd) {
          case 'sync':
            return say(
              (await worktreeSync({ ...req, body: { strategy: value === 'rebase' ? 'rebase' : 'merge' } })).data
                .message,
            );
          case 'merge':
            return say(
              (
                await worktreeMerge({
                  ...req,
                  body: {
                    mode: rest[0] === 'pr' ? 'pr' : 'merge',
                    message: rest.slice(1).join(' ') || undefined,
                    remove: false,
                  },
                })
              ).data.message,
            );
          case 'branch':
            return say('Branch · ' + (await worktreeBranch({ ...req, body: { name: value } })).data.branch);
          case 'abort':
            await worktreeAbort(req);
            return say('Worktree operation stopped');
          case 'remove':
            await worktreeRemove({ ...req, body: { force: false } });
            return exit();
          case 'handoff':
            await worktreeHandoff({
              ...req,
              body: { carryChanges: value === 'carry', to: thread.worktree ? 'local' : 'worktree' },
            });
            return open((await threadsGet(req)).data);
          default:
            throw new Error('Use /worktree to select an action.');
        }
      }
      case '/attendant': {
        if (arg === 'run') {
          await attendantRun({ ...target, body: { threadId: id } });
          return say('Requested attendant check');
        }
        if (arg === 'on' || arg === 'off')
          await workspacesPatchWorkspace({ ...target, body: { cwd, attendant: arg === 'on' } });
        const data = (await attendantStatus(target)).data;
        if (arg === 'activity')
          return view(
            'Attendant activity',
            data.actions.filter((a) => a.threadId === id).map((a) => a.kind + ' · ' + a.status + ' · ' + a.text),
          );
        const enabled = (await workspacesWorkspaces(target)).data.find((w) => w.cwd === cwd)?.attendant;
        return say(
          'Project attendant ' +
            (enabled ? 'allowed' : 'off') +
            ' · Service ' +
            (data.settings.enabled ? 'on' : 'off') +
            ' · ' +
            data.queued +
            ' queued · ' +
            data.calls +
            ' calls',
        );
      }
      case '/logout': {
        const stored = (await settingsOverview(target)).data.providers.filter((p) => p.stored);
        const provider =
          arg ||
          (await select(
            'Sign out',
            stored.map((p) => ({ value: p.id, label: p.name, description: p.id })),
          ));
        if (!provider) return;
        if (!stored.some((p) => p.id === provider)) throw new Error('No stored sign-in for that provider.');
        if (await confirm('Remove the saved sign-in for ' + provider + '?')) {
          await settingsLogout({ ...target, body: { provider } });
          return say('Signed out of ' + provider);
        }
        return;
      }
      case '/setup': {
        const op = await options('Setup', ['/login', '/model', '/connect', '/settings', '/llama', '/logout']);
        if (op === '/login') return terminalCommand(op, '');
        if (op) return action(op, '', choose, signal);
        return;
      }
      case '/connect': {
        const { connectors } = (await connectorsCatalog(target)).data;
        const key =
          arg ||
          (await select(
            'Connect a service',
            connectors.map((c) => ({ value: c.id, label: c.name, description: c.summary })),
          ));
        if (!key) return;
        const item = connectors.find((c) => c.id === key);
        if (!item) throw new Error('Unknown connector.');
        if (!item.endpoint || !['oauth', 'cimd'].includes(item.auth.type)) {
          if (await confirm('Open desktop for local setup or private credentials?')) return handoff(signal);
          return;
        }
        const variants = item.endpoint.variants;
        const variant = variants?.length
          ? await select(
              'Access',
              variants.map((v) => ({ label: v.label, description: v.note, value: v.id })),
            )
          : undefined;
        if (variants?.length && !variant) return;
        const scope = await options('Save connector for', ['project', 'user']);
        if (scope !== 'project' && scope !== 'user') return;
        if (
          !(await confirm(
            'Connect ' +
              item.name +
              ' · ' +
              (variants?.find((v) => v.id === variant)?.url ?? item.endpoint.url) +
              ' · ' +
              scope +
              '?',
          ))
        )
          return;
        const { data: result } = await connectorsConnect({
          ...target,
          query: { thread: id },
          body: { id: key, scope, variant },
        });
        return showMcp(result);
      }
      case '/mcp': {
        const query = { thread: id };
        const { data } = await mcpOverview({ ...target, query });
        const name = await select(
          'MCP servers',
          data.servers.map((m) => ({ value: m.name, label: m.name, description: m.scope + ' · ' + m.state })),
        );
        const server = data.servers.find((m) => m.name === name);
        if (!server) return;
        const call = { ...target, query, path: { name: server.name } };
        const cmd = await options(server.name, [
          'Details',
          server.enabled ? 'Disable' : 'Enable',
          'Reconnect',
          ...(server.scope !== 'extension' ? ['Tool exposure', 'Disconnect'] : []),
          ...(server.oauth ? [server.signedIn ? 'Sign out' : 'Sign in'] : []),
        ]);
        if (!cmd) return;
        if (cmd === 'Details')
          return view(server.name, [
            server.state,
            server.description ?? '',
            server.error ?? '',
            ...(server.toolList?.map((t) => t.name) ?? []),
          ]);
        const connector = connectorActions(target, server.name, id);
        if (cmd === 'Tool exposure') {
          const exposure = await options('Tool exposure · ' + server.exposure, ['deferred', 'codemode', 'direct']);
          if (exposure !== 'direct' && exposure !== 'deferred' && exposure !== 'codemode') return;
          if (await confirm('Change ' + server.name + ' exposure to ' + exposure + '?'))
            return showMcp(await connector.exposure(exposure));
          return;
        }
        if (cmd === 'Disconnect') {
          if (await confirm('Remove connector ' + server.name + ' from ' + server.scope + '?'))
            return showMcp(await connector.disconnect());
          return;
        }
        if (!(await confirm(cmd + ' ' + server.name + '?'))) return;
        const { data: result } = await (cmd === 'Reconnect'
          ? mcpReconnect(call)
          : cmd === 'Sign in'
            ? mcpLogin(call)
            : cmd === 'Sign out'
              ? mcpLogout(call)
              : mcpEnabled({ ...call, body: { enabled: cmd === 'Enable' } }));
        return showMcp(result);
      }
      case '/settings': {
        const settings = (await settingsValues({ ...target, query: { cwd } })).data;
        const keys = ['autoCompaction', 'retryEnabled', 'enableSkillCommands', 'steeringMode', 'followUpMode'] as const;
        const key = await select('Settings · ' + (remote ? 'read only' : 'select to toggle'), [
          { value: 'defaultModel', label: 'Default model', description: settings.defaultModel ?? 'auto' },
          {
            value: 'defaultThinkingLevel',
            label: 'Default thinking',
            description: settings.defaultThinkingLevel ?? 'auto',
          },
          { value: 'defaultProjectTrust', label: 'Default project trust', description: settings.defaultProjectTrust },
          { value: 'scoped', label: 'Pinned models', description: settings.enabledModels?.join(', ') ?? 'all' },
          ...keys.map((k) => ({ value: k, label: k, description: String(settings[k]) })),
          {
            value: 'threshold',
            label: 'Compaction threshold',
            description: String(stats?.compactionPercent ?? 'default'),
          },
        ]);
        if (!key || remote) return;
        if (key === 'scoped') return action('/scoped-models', '', choose, signal);
        if (key === 'defaultModel') {
          const { models } = await actions.models();
          const selected = await options(
            'Default model',
            models.map((m) => m.provider + '/' + m.id),
          );
          const model = selected && matchModel(models, selected);
          if (!model || !(await confirm('Use ' + selected + ' by default?'))) return;
          await settingsPatch({ ...target, body: { defaultModel: { provider: model.provider, modelId: model.id } } });
        } else if (key === 'defaultProjectTrust' || key === 'defaultThinkingLevel') {
          const selected = await options(
            key,
            key === 'defaultProjectTrust' ? ['ask', 'always', 'never'] : (await actions.models()).thinkingLevels,
          );
          if (
            !selected ||
            !(await confirm(
              'Set ' + key + ' to ' + selected + (selected === 'always' ? ' and trust code in all projects?' : '?'),
            ))
          )
            return;
          await settingsPatch({ ...target, body: { [key]: selected } });
        } else if (key === 'threshold') {
          const percent = await options('Auto-compact at', ['default', '60', '70', '80', '90']);
          if (!percent) return;
          stats = await actions.setCompaction(percent === 'default' ? null : Number(percent));
        } else {
          const field = keys.find((k) => k === key);
          if (!field) return;
          const current = settings[field];
          const next = typeof current === 'boolean' ? !current : current === 'all' ? 'one-at-a-time' : 'all';
          if (!(await confirm('Set ' + key + ' to ' + next + ' for this service?'))) return;
          await settingsPatch({ ...target, body: { [field]: next } });
        }
        return say('Settings updated');
      }
      case '/packages': {
        const packages = packageActions(target, cwd);
        const source = op === 'install' ? value : undefined;
        if (source !== undefined) {
          if (!source) throw new Error('Use /packages install <source>');
          const scope = await options('Install for', ['project', 'user']);
          if (scope !== 'project' && scope !== 'user') return;
          if (await confirm('Install trusted package ' + source + ' for ' + scope + '? Extensions can execute code.')) {
            idle();
            say((await packages.install({ scope, source })).message);
          }
          return;
        }
        const items = (await (op === 'check' ? packages.outdated() : packages.list())).packages;
        const key = await select(
          'Packages · /packages install <source>',
          items.map((p) => ({
            value: p.id,
            label: p.name + ' · ' + p.scope,
            description: [
              p.version,
              p.enabled ? 'enabled' : 'disabled',
              p.outdated ? 'update available' : '',
              p.source,
            ].join(' '),
          })),
        );
        const item = items.find((p) => p.id === key);
        if (!item) return;
        const verb = await options(item.name, [
          item.enabled ? 'Disable' : 'Enable',
          ...(item.origin === 'bundled' ? [] : ['Update', 'Remove']),
        ]);
        if (!verb || !(await confirm(verb + ' ' + item.source + ' (' + item.scope + ')?'))) return;
        idle();
        if (verb === 'Update' || verb === 'Remove')
          return say((await (verb === 'Update' ? packages.update(item.id) : packages.remove(item.id))).message);
        await packages.enable(item.id, !item.enabled);
        return say('Package updated · /reload');
      }
      case '/llama': {
        if (arg === 'download') {
          const { models } = await unwrap(localRuntimeModels(target));
          const selection = await select(
            'Download local model',
            models.map((m) => ({ value: m.id, label: m.id, description: m.license + ' · ' + m.estimate.explanation })),
          );
          const model = models.find((m) => m.id === selection);
          if (
            !model ||
            !(await confirm(
              'Download ' + model.file + ' · ' + (model.bytes / 1e9).toFixed(2) + ' GB · accept ' + model.license + '?',
            ))
          )
            return;
          await localRuntimeDownload({ ...target, body: { selection: model.id, accept: true } });
        } else if (op === 'remove' && value) {
          if (!(await confirm('Remove local model ' + value + '?'))) return;
          await localRuntimeRemoveModel({ ...target, body: { modelId: value, accept: true } });
        } else if (arg === 'start') await localRuntimeStart({ ...target, body: {} });
        else if (arg === 'stop' && (await confirm('Stop the local model server?'))) await localRuntimeStop(target);
        const { data } = await localRuntimeStatus(target);
        return view('Local runtime · /llama start or stop', [
          data.server?.name ?? 'Stopped',
          data.error ?? '',
          ...(data.server?.models ?? data.engine?.modelIds ?? []),
        ]);
      }
      case '/changelog': {
        const { data } = await sessionChangelog(target);
        return view('Changelog · ' + data.version, data.text.split('\n'));
      }
      case '/theme':
      case '/keys': {
        if (command === '/theme') {
          const pick = arg || (await options('Terminal accent', [...accents]));
          if (!pick) return;
          colors(pick);
          stored['$theme'] = theme;
          transcript.invalidate();
        } else if (arg === 'editor') {
          const cmd = await options('Editor and list bindings', editorKeys);
          if (!cmd) return;
          const key = await promptLine(tui, signal, 'Shortcut for ' + cmd);
          if (!key) return;
          return action('/keys', key + ' ' + cmd, choose, signal);
        } else {
          if (!arg) {
            const cmd = await options('Choose a shortcut action', [
              ...allowed.filter((cmd) => !blocked(cmd.split(' ')[0].slice(1))),
              'Restore defaults',
            ]);
            if (!cmd) return;
            if (cmd === 'Restore defaults') return action('/keys', 'reset', choose, signal);
            const key = await promptLine(tui, signal, 'Shortcut for ' + cmd + ' · e.g. ctrl+y');
            if (!key) return;
            if (bindings[key] && !(await confirm('Replace ' + key + ' · ' + bindings[key] + '?'))) return;
            return action('/keys', key + ' ' + cmd, choose, signal);
          }
          if (op === 'reset') {
            if (!(await confirm('Restore default console shortcuts?'))) return;
            for (const key of Object.keys(stored)) {
              delete stored[key];
              delete bindings[key];
            }
            getKeybindings().setUserBindings({});
            colors('cyan');
            transcript.invalidate();
            Object.assign(bindings, defaults);
          } else {
            bind(op, value);
            stored[op] = value;
          }
        }
        const temp = keysFile + '.' + crypto.randomUUID();
        writeFileSync(temp, JSON.stringify(stored), { mode: 0o600, flag: 'wx' });
        renameSync(temp, keysFile);
        if (custom)
          for (const [key, cmd] of Object.entries(JSON.parse(custom) as Record<string, string>)) bind(key, cmd);
        return say(command === '/theme' ? 'Theme · ' + theme : 'Updated shortcuts · /hotkeys');
      }
      case '/hotkeys':
        return view(
          'Keyboard shortcuts',
          Object.entries({
            ...bindings,
            ...Object.fromEntries(Object.entries(stored).filter(([, cmd]) => cmd.startsWith('tui.'))),
          })
            .map(([key, cmd]) => key + '   ' + cmd)
            .concat(
              'Alt+S   stash text · /stash',
              '/keys editor · /theme',
              'Alt+Enter   follow-up',
              'Esc   stop or cancel',
              'Ctrl+End   follow output',
              '/keys ctrl+y,d /diff · /keys reset',
            ),
        );
      case '/cards': {
        const cards = agent.messages
          .flatMap((m) =>
            m.role === 'activity' && GENUI_ACTIVITY_TYPES.includes(m.activityType)
              ? [{ type: m.activityType, ...cardContent(m.activityType, m.content) }]
              : [],
          )
          .reverse();
        if (!cards.length) return say('No interactive cards in this thread.');
        const key = await select(
          'Interactive cards',
          cards.map((c, i) => ({ label: c.lines[0] || c.type, value: String(i), description: c.type })),
        );
        if (!key) return;
        const card = cards[Number(key)];
        const pick = await select('Card actions', [
          { value: 'read', label: 'Read content' },
          ...card.buttons.map((b, i) => ({ value: String(i), label: b.label, description: b.message })),
          { value: 'open', label: 'Open interactive view in desktop' },
        ]);
        if (!pick) return;
        if (pick === 'read') return view('Card', card.lines);
        if (pick === 'open') return handoff(signal);
        const parts = [card.buttons[Number(pick)].message];
        for (const label of card.fields) {
          const text = await promptLine(tui, signal, show(label));
          if (!text) return;
          parts.push(label + ' = ' + text);
        }
        stageText(parts.join('\n'));
        return say('Card response staged · review before sending');
      }
      case '/debug':
        return view('Console diagnostics', [
          'Node ' +
            process.version +
            ' · ' +
            process.platform +
            ' · ' +
            tui.mode +
            ' · ' +
            terminal.columns +
            '×' +
            terminal.rows,
          'Images ' +
            (getCapabilities().images || 'text fallback') +
            ' · ' +
            phase +
            ' · ' +
            (connected ? 'online' : 'offline'),
          'Thread ' + id + ' · ' + agent.messages.length + ' messages · ' + (acp || 'Pi'),
          'Run ' + (currentRun ?? 'none') + ' · ' + (liveRun ? 'active' : 'idle'),
          catalog.length + ' commands · ' + registrations.length + ' composer actions',
        ]);
      case '/artifacts':
        if (remote) return handoff(signal, 'artifacts');
        {
          const choice = await options('Artifacts', ['Browser', 'Cards', 'Changes', 'Desktop']);
          if (!choice) return;
          if (choice === 'Desktop') return handoff(signal, 'artifacts');
          return action('/' + choice.toLowerCase(), '', choose, signal);
        }
      case '/browser':
      case '/preview':
      case '/devices':
      case '/voice':
      case '/learn':
      case '/learned':
      case '/rooms':
        if (command === '/preview' && !preview) return say('No active preview.');
        if (remote && ['/browser', '/preview'].includes(command)) return handoff(signal, 'artifacts');
        return workbench(command, arg, {
          tui,
          target,
          id,
          folder,
          remote,
          preview,
          select,
          options,
          confirm,
          view,
          show,
          say,
          open,
          stageText,
          desktop: () => handoff(signal, 'artifacts'),
        });
      case '/open':
        return handoff(signal);
      case '/cloud':
        if (phase === 'shell' || phase === 'updating') throw new Error('Finish this operation first.');
        successor = await cloudPicker(ctx, select, signal, arg);
        if (successor) exit();
        return;
      default:
        throw new Error(command + ' is unavailable in this client. Use /literal to send it as text.');
    }
  }

  async function menuAction(command: string, arg: string) {
    picking = true;
    try {
      return await withMenu(tui, (choose, signal) => action(command, arg, choose, signal));
    } finally {
      picking = false;
    }
  }

  async function handle(text: string) {
    const [command] = text.split(/\s/, 1);
    const arg = text.slice(command.length).trim();
    const block =
      /^[!/]/.test(text) && blocked(text.startsWith('!') ? (cloudHost ? 'terminal' : 'shell') : command.slice(1));
    if (block) throw new Error(block);
    if (command === '/palette') {
      picking = true;
      let pick;
      try {
        pick = await withMenu(tui, async (choose) =>
          choose(
            'Command palette',
            palette(catalog)
              .filter((c) => c.name !== 'palette')
              .map((c) => {
                const value = '/' + c.name;
                const hot = Object.entries(bindings).find(([, cmd]) => cmd === value)?.[0];
                return { label: value, value, description: [hot, c.description].filter(Boolean).join(' · ') };
              }),
            true,
          ),
        );
      } finally {
        picking = false;
      }
      if (!pick) return;
      if (consoleCommands.find((c) => c.name === pick.slice(1))?.insert || !builtins.includes(pick.slice(1))) {
        if (editor.getExpandedText()) return say('Clear the draft before inserting a command.');
        return appendDraft(pick + ' ');
      }
      return handle(pick);
    }
    if (text === '/quit') return exit();
    if (text === '/help') return say(help(palette(catalog).map((c) => c.name)));
    if (command === '/back') {
      leaveAgent();
      return state(phase);
    }
    if (watching && command === '/agents' && (arg === 'next' || arg === 'prev')) {
      const agents = (await bgAgentsList({ ...request, signal: lifetime.signal })).data;
      if (!agents.length || !watching) return;
      const at = agents.findIndex((a) => a.id === watching?.threadId);
      const next = agents[(agents.length + (arg === 'next' ? at + 1 : Math.max(0, at) - 1)) % agents.length];
      leaveAgent();
      return handle('/agents ' + next.id + ' watch');
    }
    if (watching && !['/tools', '/reasoning', '/verbosity'].includes(command))
      throw new Error('Read-only agent transcript. Esc or /back returns to the thread.');
    if (acp && ['/model', '/thinking', '/scoped-models'].includes(command)) return handle('/options');
    if (text === '/terminal' || text === '/terminal pane') return terminalSession(arg === 'pane');
    if (['/tabs', '/machine', '/resume', '/switch', '/project', '/inbox', '/archived'].includes(command)) {
      if (phase === 'shell' || phase === 'updating') throw new Error('Finish the current operation before switching.');
      if (command !== '/machine') return menuAction(command, arg);
      picking = true;
      try {
        successor = await pickSession(tui, ctx, arg);
        if (successor) exit();
      } finally {
        picking = false;
      }
      return;
    }
    if (removed && text !== '/clear') throw new Error('Thread was removed. Use /resume.');
    if (command === '/verbosity') {
      const mode = arg || (transcript.compact ? 'normal' : transcript.expanded ? 'compact' : 'full');
      if (!['compact', 'normal', 'full'].includes(mode)) throw new Error('Use /verbosity compact, normal or full');
      transcript.compact = mode === 'compact';
      transcript.expanded = mode === 'full';
      draw();
      return say('Transcript · ' + mode);
    }
    if (text === '/tools') {
      transcript.compact = false;
      transcript.expanded = !transcript.expanded;
      return draw();
    }
    if (text === '/reasoning') {
      transcript.reasoning = !transcript.reasoning;
      return draw();
    }
    if (text === '/clear') {
      branch = undefined;
      harnessOptions = {};
      editor.setText('');
      skills = [...pinnedChips(skills)];
      review = [];
      return stage([]);
    }
    if (['/open', '/browser', '/artifacts', '/preview', '/cloud', '/hotkeys'].includes(command)) {
      return menuAction(command, arg);
    }
    if (text === '/stop') {
      if (phase === 'shell') {
        await sessionAbortBash(request);
        return;
      }
      if (!currentRun || (phase !== 'running' && phase !== 'waiting' && !liveRun)) return;
      const stopping = currentRun;
      const before = live.queue;
      const stoppedActions = sessionActions({ ...api, signal: lifetime.signal }, id);
      const response = await fetch(`${agent.runtimeUrl}/agent/pi/stop/${encodeURIComponent(id)}`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId: stopping }),
      });
      if (!response.ok) throw new Error('Could not stop the run.');
      if ((await response.json()).stopped !== true) {
        if (currentRun === stopping) liveRun = false;
        say('The selected run is no longer active.');
        if (phase === 'waiting' && currentRun === stopping) await turn();
        return;
      }
      if (!acp && before)
        await recoverStoppedQueue(
          stoppedActions,
          before,
          () => !lifetime.signal.aborted && (!currentRun || currentRun === stopping),
          (text) => {
            if (lifetime.signal.aborted) {
              const stored = drafts.get(draftKey);
              if (stored) stored.text = appendToDraft(stored.text, text);
              else if (successor && !removed)
                drafts.set(draftKey, { text, attachments: new Map(), skills, review: [], options: {} });
              return;
            }
            stageText(text);
            say('Queued text restored to draft · check attachments before resending');
          },
          (queue) => {
            live.queue = queue;
            state(phase);
          },
        ).catch((e) => say('Stopped · queue recovery failed · ' + reason(e)));
      if (phase === 'waiting' && currentRun === stopping) return turn();
      return;
    }
    if (!connected || phase === 'reconnecting') throw new Error('Reconnecting. Send again when ready.');
    if (phase === 'connecting' || phase === 'shell' || phase === 'updating')
      throw new Error('Busy. Try again when ready.');
    if (text === '/sync' && phase !== 'running') {
      checkpoint = undefined;
      return turn();
    }
    if (phase === 'waiting') {
      // Inspect a pending operation without changing the model or answering the question.
      if (
        ['/changes', '/diff', '/files', '/stats', '/session', '/context', '/cost', '/conflicts'].includes(command) ||
        text === '/review'
      )
        return menuAction(command, arg);
      if (text === '/model' || text === '/thinking') return menuAction('/stats', '');
      const pending = agent.pendingInterrupts[answers.length];
      const dialog = PiDialogRequestSchema.safeParse(pending?.metadata).data;
      if (!pending || !dialog) throw new Error('Open this question in the desktop app or use /stop.');
      const interruptId = pending.id;
      if (text === '/editor' && dialog.method === 'editor') {
        const prefill = dialog.prefill ?? '';
        if (show(prefill) !== prefill) throw new Error('Redacted prefill. Use /answer with your own response.');
        const value = externalEdit(tui, prefill);
        editor.setText('/answer ' + clean(value));
        tui.requestRender();
        return;
      }
      if (text === '/cancel') answers.push(interruptAnswer(interruptId, 'cancelled'));
      else {
        if (command !== '/answer' || !arg) throw new Error('Use /answer or /cancel.');
        const value = dialog.method === 'select' ? dialog.options?.[Number(arg) - 1] : arg;
        if (value === undefined || (dialog.method === 'confirm' && !['yes', 'no'].includes(arg)))
          throw new Error('Choose one of the listed answers.');
        answers.push(
          interruptAnswer(interruptId, dialog.method === 'confirm' ? { confirmed: arg === 'yes' } : { value }),
        );
      }
      if (answers.length < agent.pendingInterrupts.length) return ask();
      agent.messageFilter = () => [];
      return turn({ resume: [...answers] });
    }
    if (command === '/answer' || command === '/cancel') throw new Error('No pending question.');
    if (command === '/trust') {
      if (phase !== 'ready') throw new Error('Wait for the current turn.');
      if (arg !== 'once' && arg !== 'remember' && arg !== 'skip' && arg !== 'never')
        return say(
          'Project ' + (await settingsTrustState(trustRequest)).data.status + ' · /trust once|remember|skip|never',
        );
      if (arg === 'remember' || arg === 'never') {
        picking = true;
        try {
          if (
            !(await withMenu(
              tui,
              async (choose) =>
                await choose(show('Save trust decision ' + arg + ' for ' + cwd + '?'), [
                  { label: 'Cancel', value: '' },
                  { label: 'Confirm', value: 'yes' },
                ]),
            ))
          )
            return;
        } finally {
          picking = false;
        }
      }
      state('updating');
      try {
        const { data } = await settingsDecide({ ...trustRequest, body: { decision: arg } });
        await showTrust(data);
        return say('Project ' + data.status);
      } finally {
        state('ready');
        reconcile();
      }
    }
    if (['/login', '/editor'].includes(command)) return terminalCommand(command, arg);
    if (!command.startsWith('/')) {
      const paths = dropPaths(text);
      if (paths.length) return stage(paths);
    }
    if (command.startsWith('/') && !['/follow', '/literal', '/attach', '/sync'].includes(command)) {
      if (!builtins.includes(command.slice(1)) && !resolveSlash(text, catalog)?.command) {
        const owner = agent;
        await loadCommands();
        if (
          owner !== agent ||
          lifetime.signal.aborted ||
          !connected ||
          removed ||
          (phase !== 'ready' && phase !== 'running')
        )
          throw new Error('Session changed. Try again.');
      }
      const resolved = resolveSlash(text, catalog);
      if (resolved?.kind === 'disabled' && resolved.command)
        throw new Error(resolved.command.disabledReason ?? 'Command disabled.');
      if (builtins.includes(command.slice(1)) || resolved?.kind !== 'prompt') {
        if (!builtins.includes(command.slice(1))) {
          if (!resolved?.command) {
            const paths = dropPaths(text);
            if (paths.length) return stage(paths);
          }
          throw new Error(command + ' is unavailable. Use /literal to send it as text.');
        }
        return menuAction(command, arg);
      }
    }
    if (command === '/sync') throw new Error('Wait for the current turn or use /stop.');
    if (text.startsWith('!')) {
      if (phase !== 'ready') throw new Error('Wait for the current turn to run a shell command.');
      const excludeFromContext = text.startsWith('!!');
      const command = text.slice(excludeFromContext ? 2 : 1).trim();
      if (!command) throw new Error('Use !command.');
      state('shell');
      const bashId = 'bash:user:' + crypto.randomUUID();
      try {
        for await (const content of readNdjson(
          sessionBash({
            ...request,
            body: { command, excludeFromContext },
            parseAs: 'stream',
            signal: lifetime.signal,
          }),
        )) {
          const message: Message = {
            role: 'activity',
            activityType: 'pi.bash',
            id: bashId,
            content: PiBashContentSchema.parse(content),
          };
          agent.setMessages([...agent.messages.filter((m) => m.id !== bashId), message]);
        }
      } finally {
        state('ready');
        reconcile();
      }
      return;
    }
    if (command === '/attach') return stage([resolve(remote ? process.cwd() : folder, arg)]);
    const prompt = command === '/follow' || command === '/literal' ? arg : text;
    return sendPrompt(prompt, command === '/follow');
  }
  async function sendPrompt(prompt: string, follow: boolean) {
    restoredPrompt = undefined;
    if (branch && phase !== 'ready') throw new Error('Wait for the current turn before branching.');
    if (!prompt && !attachments.size && !review.length && !skills.length)
      throw new Error('Provide text or attach a file.');
    if (acp && phase === 'running') throw new Error('Wait for the external engine to finish.');
    const staged = attachments;
    const items = [...staged.values()];
    const files = items.filter((a) => !a.mimeType).map((a) => a.path);
    const images = items.flatMap((a) => (a.data && a.mimeType ? [{ data: a.data, mimeType: a.mimeType }] : []));
    const body = [...files.map((path) => '@' + path), review.length ? buildReviewMessage(review) + '\n' : '', prompt]
      .filter(Boolean)
      .join('\n');
    const message = promptMessage(body, images);
    const input = { fileRefs: [...files, ...fileRefsOf(prompt)], skills, review };
    if (review.length && phase === 'running')
      throw new Error('Wait for the turn to finish before sending review comments.');
    const branchFrom = branch;
    branch = undefined;
    skills = [...pinnedChips(skills)];
    review = [];
    stage([]);
    scroll(Infinity);
    if (phase === 'running') {
      const session = agent;
      const write = async () => {
        if (!connected || agent !== session || lifetime.signal.aborted)
          throw new Error('Connection changed. Send again.');
        const controller = (sending = new AbortController());
        try {
          const delivery = await sendQueued(
            (path, init) =>
              fetch(url + path, { ...init, headers: { ...init.headers, ...headers }, signal: controller.signal }),
            'pi',
            id,
            message,
            promptProps({ ...input, behavior: follow ? 'followUp' : 'steer' }),
            (run) => {
              if (agent !== session) return;
              rejoin.announce(run);
              if (phase === 'ready' || phase === 'waiting') reconcile();
            },
          );
          if (delivery.outcome === 'unknown')
            throw new Error(
              'Delivery unknown. Check the conversation before trying again.' +
                (delivery.reason ? ' ' + delivery.reason : ''),
            );
          if (delivery.outcome === 'refused') throw new Error(delivery.reason || 'Message refused.');
        } finally {
          controller.abort();
          sending = undefined;
        }
      };
      try {
        return await writes.send(id, write);
      } catch (error) {
        if (!lifetime.signal.aborted) {
          attachments = new Map([...staged, ...attachments]);
          skills = [...restoreChips(skills, input.skills)];
          if (follow && !editor.getExpandedText().trim()) appendDraft('/follow ' + prompt);
          else stageText(prompt);
          renderAttachments();
        }
        throw error;
      }
    }
    agent.addMessage(message);
    agent.messageFilter = (messages) => messages.slice(-1);
    const options = harnessOptions;
    harnessOptions = {};
    renderAttachments();
    const session = agent;
    const current = () => agent === session && !removed && !lifetime.signal.aborted;
    const receipt = observePrompt(session, message.id, current);
    try {
      await turn({
        forwardedProps: {
          ...promptProps({ ...input, branch: typeof branchFrom === 'object' ? branchFrom : undefined }),
          ...(acp ? harnessPropsFor(Object.entries(options)) : {}),
          ...(typeof branchFrom === 'string' ? { piKitBranchFrom: branchFrom } : {}),
        },
      });
    } finally {
      receipt.unsubscribe();
    }
    if (!current() || receipt.delivery.outcome === 'accepted') return;
    checkpoint = undefined;
    session.setMessages(session.messages.filter((m) => m.id !== message.id));
    if (receipt.delivery.outcome === 'unknown') say('Delivery unknown. Check the conversation before trying again.');
    // Never mix an older branch or review into a new draft.
    if (
      !editor.getExpandedText() &&
      !branch &&
      !attachments.size &&
      !review.length &&
      !Object.keys(harnessOptions).length
    ) {
      branch = branchFrom;
      attachments = staged;
      skills = [...restoreChips(skills, input.skills)];
      review = input.review;
      harnessOptions = options;
      stageText(prompt);
      renderAttachments();
    }
  }

  const { promise, resolve: exit } = Promise.withResolvers<void>();
  function submit(text: string) {
    if (!text && ((!attachments.size && !review.length) || phase === 'waiting')) return;
    void handle(text).catch((error) => say(reason(error)));
  }
  editor.onSubmit = (text) => {
    if (picking) return;
    if (text && phase !== 'waiting' && !text.startsWith('/answer ')) editor.addToHistory(text);
    submit(text);
  };
  let leader = '',
    leaderUntil = 0;
  tui.addInputListener((key) => {
    if (isKeyRelease(key)) return { consume: true };
    if (pane) {
      const data = shellKey(key);
      if (data) pane.input(data);
      return { consume: true };
    }
    if (picking) {
      const printable = decodePrintableKey(key);
      if (!printable) return;
      return {
        data: /^[a-z]$/.test(printable) && parseKey(key)?.startsWith('shift+') ? printable.toUpperCase() : printable,
      };
    }
    if (watching && matchesKey(key, 'escape')) {
      submit('/back');
      return { consume: true };
    }
    if (!editor.choosing && matchesKey(key, 'escape') && ['running', 'waiting', 'shell'].includes(phase)) {
      submit('/stop');
      return { consume: true };
    }
    if (!editor.choosing) {
      if (branch && matchesKey(key, 'escape')) {
        submit('/clear');
        say('Edit cancelled');
        return { consume: true };
      }
      if (phase !== 'waiting' && matchesKey(key, 'alt+s')) {
        const text = editor.getExpandedText();
        if (text.trim())
          try {
            tabs.stash.act(draftKey, 'save ' + text);
            editor.setText('');
            say('Prompt stashed · /stash');
          } catch (e) {
            say(reason(e));
          }
        else submit('/stash');
        return { consume: true };
      }
      if (phase !== 'waiting' && matchesKey(key, 'alt+enter')) {
        const text = editor.getExpandedText();
        if (text && !text.startsWith('/')) {
          editor.addToHistory(text);
          editor.setText('');
          void handle('/follow ' + text).catch((error) => {
            if (lifetime.signal.aborted) return;
            if (!editor.getExpandedText()) editor.setText(text);
            say(reason(error));
          });
        }
        return { consume: true };
      }
      if (phase !== 'waiting') {
        const pending = leader;
        leader = '';
        if (pending && Date.now() < leaderUntil) {
          const action = bindings[pending + ',' + (parseKey(key) ?? key)];
          if (action) submit(action);
          else say('Shortcut cancelled');
          return { consume: true };
        }
        const prefix = Object.keys(bindings).find((k) => k.includes(',') && matchesKey(key, k.split(',')[0] as KeyId));
        if (prefix) {
          leader = prefix.split(',')[0];
          leaderUntil = Date.now() + 1500;
          say(
            leader +
              ' … ' +
              Object.keys(bindings)
                .filter((k) => k.startsWith(leader + ','))
                .map((k) => k.slice(-1))
                .join(' '),
          );
          return { consume: true };
        }
      }
      const shortcut = Object.entries(bindings).find(([name]) => !name.includes(',') && matchesKey(key, name as KeyId));
      if (shortcut && ['alt+left', 'alt+right'].includes(shortcut[0]) && editor.getExpandedText()) return undefined;
      if (
        shortcut &&
        (phase !== 'waiting' ||
          shortcut[1] === '/editor' ||
          shortcut[1] === '/resume' ||
          shortcut[1].startsWith('/tabs'))
      ) {
        submit(shortcut[1]);
        return { consume: true };
      }
    }
    if (editor.choosing && (matchesKey(key, 'pageUp') || matchesKey(key, 'pageDown'))) return undefined;
    if (matchesKey(key, 'pageUp') || matchesKey(key, 'pageDown') || matchesKey(key, 'ctrl+end')) {
      if (regular) return undefined;
      scroll(matchesKey(key, 'pageUp') ? -page : matchesKey(key, 'pageDown') ? page : Infinity);
      return { consume: true };
    }
    if (key.startsWith('\x1b[200~') && key.endsWith('\x1b[201~') && phase !== 'waiting') {
      try {
        const paths = dropPaths(key.slice(6, -6));
        if (paths.length) {
          stage(paths);
          return { consume: true };
        }
      } catch (error) {
        say(reason(error));
        return { consume: true };
      }
    }
    if (matchesKey(key, 'ctrl+c') || matchesKey(key, 'ctrl+d')) {
      if (matchesKey(key, 'ctrl+c') && !removed && (liveRun || phase === 'waiting' || phase === 'shell'))
        void handle('/stop').catch(() => exit());
      else exit();
      return { consume: true };
    }
    return undefined;
  });
  process.once('SIGTERM', exit);
  process.once('SIGHUP', exit);
  const statusStream = reconnectingEvents(watch, STATUS_RETRY_MS, true);
  let subscription: ReturnType<typeof statusStream.subscribe> | undefined;
  try {
    tui.start();
    renderAttachments();
    state('connecting');
    void showTrust(trust);
    void updateStats();
    let bgEpoch = 0;
    const summarize = (agents: BgAgent[]) => {
      bgEpoch++;
      const running = agents.filter((a) => a.status === 'active').length,
        waiting = agents.filter((a) => a.question).length;
      background = running || waiting ? running + ' active agents · ' + waiting + ' questions' : '';
      state(phase);
    };
    subscription = statusStream.subscribe((event) => {
      if (removed) return;
      if (event.type === 'dropped') {
        connected = false;
        clearTimeout(deadline);
        // The independent AG-UI stream may still be healthy. Keep its stop target and phase.
        if (!turnActive && phase !== 'shell' && phase !== 'updating') state('reconnecting');
        say('Status stream disconnected. Reconnecting…');
        return;
      }
      if (event.type === 'agents' && event.id === id && !acp) return summarize(event.agents);
      if (event.type === 'acp-activity' && event.id === id && acp) return void loadCommands();
      if (event.type === 'snapshot') {
        const epoch = ++bgEpoch;
        if (!acp)
          void bgAgentsList({ ...request, signal: lifetime.signal })
            .then((r) => {
              if (epoch === bgEpoch) summarize(r.data);
            })
            .catch(() => undefined);
        connected = true;
        const initial = event.states[id];
        if (initial?.activity === 'idle' && (initial.unseen || initial.unread || initial.cli))
          void sessionActions(api, id)
            .seen()
            .catch(() => undefined);
        rejoin.reset(event.states[id]?.lastRunId);
        if (turnActive && phase === 'running') say('');
        refresh = true;
        clearTimeout(retry);
        retry = undefined;
      } else if (event.type === 'state' && event.id === id) {
        if (!rejoin.observe(event.state)) return;
        if (!['ready', 'waiting'].includes(phase)) return;
        if (!rejoin.take()) return;
        refresh = true;
      } else return;
      reconcile();
    });
    await promise;
  } finally {
    subscription?.unsubscribe();
    clearTimeout(deadline);
    clearTimeout(retry);
    process.off('SIGHUP', exit);
    process.off('SIGTERM', exit);
    if (successor) {
      stash();
      if (checkpoint && !removed && !turnActive && !sending && session.entry.url === entry.url) {
        tabs.replay[cacheKey] = structuredClone({ ...checkpoint, live, preview, title, visitedAt: Date.now() });
        tabs.replay = retainReplays(tabs.replay, undefined, Date.now(), false, 8);
      }
    }
    const observed = watching;
    watching = undefined;
    lifetime.abort();
    tui.stop();
    sending?.abort();
    await Promise.allSettled([agent.detachActiveRun(), observed?.detachActiveRun()]);
  }
  return successor;
}
