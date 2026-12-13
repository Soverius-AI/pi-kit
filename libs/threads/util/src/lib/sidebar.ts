import {
  PkProjectTile,
  type PkSessionStatus,
  type PkSessionStatusKind,
  type PkSessionStatusTone,
} from '@pi-kit/design-system';
import type { Translate } from '@pi-kit/i18n';
import type { PiDialogAnswer, ThreadSuggestion, ThreadSummary, Workspace } from '@pi-kit/protocol';
import { DEFAULT_CONTEXT_THRESHOLDS, type ContextThresholds } from '@pi-kit/ui';
import { forkMeta } from './fork-meta';
import { contextLevel, stateKinds, type ProjectCounts, type StateKind } from './thread-state';

/**
 * What the thread sidebar says in words and colours: the project tile, the three lines of a row (title, summary line, status line), the
 * "Needs you" strip and its answer chips, and the tags of a folded project. All pure, so the rules are tested without a component; the template only draws them.
 */

// ---- the project tile

/** Tile letters that tell projects apart: a name keeps its own letters when no other name shares them; of the names that do, the one with the fewest words (then the first by name) keeps them, and each other takes its first letter with the initial of a later word, else a later consonant, else any later letter, whichever is still free. */
export class TileLetters {
  static distinct(names: readonly string[]): ReadonlyMap<string, string> {
    const unique = [...new Set(names)].sort(
      (a, b) => TileLetters.words(a).length - TileLetters.words(b).length || a.localeCompare(b),
    );
    const own = new Map(unique.map((name) => [name, PkProjectTile.letterOf(name)]));
    const shared = new Map<string, number>();
    for (const letters of own.values()) shared.set(letters.toUpperCase(), (shared.get(letters.toUpperCase()) ?? 0) + 1);
    const result = new Map<string, string>();
    const taken = new Set<string>();
    for (const name of unique) {
      const letters = own.get(name) ?? '•';
      if (shared.get(letters.toUpperCase()) === 1) {
        result.set(name, letters);
        taken.add(letters.toUpperCase());
      }
    }
    for (const name of unique) {
      if (result.has(name)) continue;
      const letters = own.get(name) ?? '•';
      const pick = [letters, ...TileLetters.alternatives(name)].find((option) => !taken.has(option.toUpperCase()));
      result.set(name, pick ?? letters);
      taken.add((pick ?? letters).toUpperCase());
    }
    return result;
  }

  private static words(name: string): string[][] {
    return (name.match(/[\p{L}\p{N}]+/gu) ?? []).map((word) => [...word]);
  }

  private static alternatives(name: string): string[] {
    const words = TileLetters.words(name);
    const lead = (words[0]?.[0] ?? '').toUpperCase();
    if (!lead) return [];
    const single = words.length === 1;
    const later = single ? (words[0] ?? []).slice(1) : words.slice(1).flat();
    const vowel = (char: string) => /[aeiouy]/i.test(char.normalize('NFD')[0] ?? '');
    const seconds = [
      ...words.slice(2).map((word) => word[0] ?? ''),
      ...later.filter((char) => !vowel(char)),
      ...later.filter((char) => vowel(char)),
    ];
    return seconds.filter(Boolean).map((char) => lead + (single ? char.toLowerCase() : char.toUpperCase()));
  }
}

// ---- the summary line

export type SummaryLine =
  /** The attendant's summary or the last line of pi's last answer, or a count: plain text. */
  | { kind: 'summary' | 'last' | 'count'; text: string }
  /** The question a waiting thread asks, and the attendant's suggested answer when it has one. */
  | { kind: 'question'; question: string; answer: ThreadSuggestion | null };

const answerOf = (thread: ThreadSummary): ThreadSuggestion | null =>
  thread.state.suggestions.find((s) => s.kind === 'answer') ?? null;

/**
 * The second line of a row (detailed density): the first that exists of the attendant's summary, the question a waiting thread asks (with the suggested
 * answer as a second chip), the first line of pi's last answer, else the count of messages.
 */
export function summaryLine(translate: Translate, thread: ThreadSummary): SummaryLine {
  const state = thread.state;
  const summary = state.summary?.trim();
  if (summary) return { kind: 'summary', text: summary };
  if (state.activity === 'waiting')
    return {
      kind: 'question',
      question: state.question?.trim() || translate('threads.sidebar.needsAnAnswer'),
      answer: answerOf(thread),
    };
  const last = thread.lastLine?.trim();
  if (last) return { kind: 'last', text: last };
  const forks = forkMeta(translate, thread.forkCount ?? 0);
  const count =
    thread.messageCount === 0
      ? translate('threads.sidebar.noMessagesYet')
      : `${thread.messageCount} ${thread.messageCount === 1 ? translate('common.words.message') : translate('common.words.messages')}`;
  return { kind: 'count', text: [count, forks, thread.archived ? 'archived' : ''].filter(Boolean).join(', ') };
}

// ---- the status line

const TONES: Record<PkSessionStatusKind, PkSessionStatusTone> = {
  waiting: 'wait',
  error: 'err',
  'context-high': 'err',
  running: 'run',
  aborted: 'muted',
  context: 'warn',
  unread: 'plain',
  idle: 'muted',
};

/**
 * The state of a row in words and colour: its strongest state (the order of `stateKinds`: a question, a failed run, a context over 90 %, a run, a stopped
 * run, a context over 70 %, news). The command-line mark is not a state of its own: it is a small mark next to this one (`hasCliMark`).
 */
export function statusLine(
  translate: Translate,
  thread: ThreadSummary,
  options: { looking?: boolean } = {},
  thresholds: ContextThresholds = DEFAULT_CONTEXT_THRESHOLDS,
): PkSessionStatus {
  const kind = stateKinds(thread.state, options, thresholds).find((k): k is Exclude<StateKind, 'cli'> => k !== 'cli');
  if (!kind) return { kind: 'idle', label: translate('threads.sidebar.idle'), tone: TONES.idle };
  const label = {
    waiting: translate('threads.sidebar.waitingForYou'),
    error: translate('threads.sidebar.theLastRunFailed'),
    'context-high': translate('threads.sidebar.context', { value1: thread.state.context }),
    running: translate('threads.sidebar.running73989'),
    aborted: translate('threads.sidebar.aborted'),
    context: translate('threads.sidebar.context', { value1: thread.state.context }),
    unread: translate('threads.sidebar.doneUnread'),
  }[kind];
  return { kind, label, tone: TONES[kind] };
}

/** The thread was changed in the pi command line since it was looked at. */
export const hasCliMark = (thread: ThreadSummary, options: { looking?: boolean } = {}): boolean =>
  stateKinds(thread.state, options).includes('cli');

/** The context share that gets its own small gauge next to a state that is not the context itself: from 70 %. */
export function gaugeBesideStatus(
  thread: ThreadSummary,
  status: PkSessionStatus,
  thresholds: ContextThresholds = DEFAULT_CONTEXT_THRESHOLDS,
): 'warn' | 'err' | undefined {
  if (status.kind === 'context' || status.kind === 'context-high') return undefined;
  return contextLevel(thread.state.context, thresholds);
}

// ---- the folded project

export interface CollapsedTag {
  kind: 'running' | 'waiting';
  /** "2 running", "1 waiting". */
  text: string;
}

/** The mini tags a folded project's band keeps: how many threads run and how many wait for the person; nothing for zero. */
export function collapsedTags(translate: Translate, counts: ProjectCounts): CollapsedTag[] {
  const tags: CollapsedTag[] = [];
  if (counts.running > 0)
    tags.push({ kind: 'running', text: translate('threads.sidebar.running', { value1: counts.running }) });
  if (counts.waiting > 0)
    tags.push({ kind: 'waiting', text: translate('threads.sidebar.waiting', { value1: counts.waiting }) });
  return tags;
}

// ---- Needs you

/** What a chip does when it is pressed: answer the thread's pending dialog, or open the thread. */
export type ChipAction = { type: 'dialog'; dialogId: string; payload: PiDialogAnswer } | { type: 'open' };

export interface AnswerChip {
  key: string;
  label: string;
  decision?: 'allow' | 'deny';
  /** The attendant's suggested answer: drawn as the primary chip, and marked accepted once it was used. */
  suggested: boolean;
  action: ChipAction;
}

// A paired computer may still send the original "Once" labels. Always answer with its exact value.
function permissionChoice(translate: Translate, value: string): Pick<AnswerChip, 'label' | 'decision'> {
  const [action] = value.split(' · ', 1);
  const detail = value.slice(action.length);
  const choice = (key: string, decision: 'allow' | 'deny') =>
    detail ? { label: translate(key) + detail } : { label: translate(key), decision };
  switch (action) {
    case 'Once (allow once)':
    case 'Allow once':
      return choice('threads.inbox.allowOnce', 'allow');
    case 'Once (reject once)':
    case 'Deny once':
      return choice('threads.inbox.denyOnce', 'deny');
    case 'Always allow':
      return choice('threads.inbox.alwaysAllow', 'allow');
    case 'Always deny':
      return choice('threads.inbox.alwaysDeny', 'deny');
    default:
      return { label: value };
  }
}

/** More options than this and the strip shows the first ones and "Open": the full list is in the thread. */
export const MAX_OPTION_CHIPS = 3;

/**
 * The answers a "Needs you" item offers. A `confirm` dialog: Allow and Deny. A `select`: its options. An `input` or `editor` dialog, and a question in prose:
 * the attendant's suggested answer when there is one, and "Open" otherwise. The suggested answer comes first.
 */
export function answerChips(
  translate: Translate,
  thread: ThreadSummary,
  surface: 'sidebar' | 'inbox' = 'sidebar',
): AnswerChip[] {
  const dialog = thread.state.dialog ?? null;
  const suggestion =
    thread.state.suggestions.find((s) => s.kind === 'answer' && (!dialog || s.target === dialog.id)) ?? null;
  const open: AnswerChip = {
    key: 'open',
    label: translate('threads.sidebar.open'),
    suggested: false,
    action: { type: 'open' },
  };
  const first = <T extends { suggested: boolean }>(items: T[]): T[] =>
    suggestion ? [...items.filter((i) => i.suggested), ...items.filter((i) => !i.suggested)] : items;

  if (dialog?.method === 'confirm') {
    const make = (label: 'Allow' | 'Deny'): AnswerChip => ({
      key: label,
      decision: label === 'Allow' ? 'allow' : 'deny',
      label: translate(label === 'Allow' ? 'shared.approval.allow' : 'shared.approval.deny'),
      suggested: suggestion?.text === label,
      action: { type: 'dialog', dialogId: dialog.id, payload: { confirmed: label === 'Allow' } },
    });
    return first([make('Allow'), make('Deny')]);
  }
  if (dialog?.method === 'select' && dialog.options?.length) {
    const options = dialog.options.map<AnswerChip>((label) => ({
      key: label,
      ...(thread.harness?.kind === 'acp' ? permissionChoice(translate, label) : { label }),
      suggested: suggestion?.text === label,
      action: { type: 'dialog', dialogId: dialog.id, payload: { value: label } },
    }));
    if (surface === 'inbox') return first(options);
    const shown = first(options).slice(0, MAX_OPTION_CHIPS);
    return options.length > shown.length ? [...shown, open] : shown;
  }
  if (suggestion) {
    const answer: AnswerChip = dialog
      ? {
          key: 'suggested',
          label: suggestion.text,
          suggested: true,
          action: { type: 'dialog', dialogId: dialog.id, payload: { value: suggestion.text } },
        }
      : { key: 'suggested', label: suggestion.text, suggested: true, action: { type: 'open' } };
    return [answer, open];
  }
  return [open];
}

export interface NeedsItem {
  thread: ThreadSummary;
  project: { cwd: string; name: string };
  question: string;
  chips: AnswerChip[];
}

export interface NeedsYou {
  /** Every waiting thread, newest first. */
  items: NeedsItem[];
  /** All the threads that wait. */
  total: number;
}

/**
 * The threads waiting for the person across the projects the sidebar lists, newest first (the session file changed last).
 * An archived thread is not asked about.
 */
export function needsYou(
  translate: Translate,
  projects: readonly { workspace: Pick<Workspace, 'cwd' | 'name'>; threads: readonly ThreadSummary[] }[],
): NeedsYou {
  const all: NeedsItem[] = [];
  for (const project of projects) {
    for (const thread of project.threads) {
      if (thread.state.activity !== 'waiting' || thread.archived) continue;
      all.push({
        thread,
        project: { cwd: project.workspace.cwd, name: project.workspace.name },
        question: thread.state.question?.trim() || translate('threads.sidebar.needsAnAnswer'),
        chips: answerChips(translate, thread),
      });
    }
  }
  all.sort((a, b) => b.thread.updatedAt - a.thread.updatedAt);
  return { items: all, total: all.length };
}
