import type { Translate } from '@pi-kit/i18n';
import type { PkMenuGroup, PkMenuItem } from '@pi-kit/design-system';
import { type Command, type CommandSource, filterCommands } from '@pi-kit/protocol';

/**
 * The pure parts of the composer: what the text before the caret asks for, the command menu's
 * groups, the `@paths` of a message and the image helpers. No Angular; `ChatStore` and the textarea slot use them.
 */

/** Image attachments have no application byte cap; providers may enforce their own constraints. */
export const MAX_IMAGE_BYTES = Infinity;

const commandGroupLabels = (translate: Translate): { source: CommandSource; title: string }[] => [
  { source: 'skill', title: translate('chat.composerLogic.skills') },
  { source: 'prompt', title: translate('chat.composerLogic.promptTemplates') },
  { source: 'extension', title: translate('chat.composerLogic.extensions') },
  { source: 'builtin', title: translate('chat.composerLogic.builtIn') },
];

/** Built-in command identifiers stay executable; only their presentation is localized. */
const LOCALIZED_COMMANDS = new Set([
  'settings',
  'model',
  'tree',
  'thinking',
  'scoped-models',
  'export',
  'import',
  'share',
  'bug',
  'copy',
  'name',
  'session',
  'cost',
  'changelog',
  'hotkeys',
  'fork',
  'clone',
  'trust',
  'login',
  'logout',
  'new',
  'compact',
  'resume',
  'reload',
  'quit',
  'llama',
  'setup',
  'connect',
  'project',
  'worktree',
  'attendant',
]);
const commandOrigin = (translate: Translate, origin: string | undefined): string | undefined =>
  origin === 'user' || origin === 'project' ? translate(`common.scope.${origin}`) : origin;

/** What the badge of a command says (doc/docs/design-system.md, "Command menu"). */
function badge(translate: Translate, command: Command): { text: string; className: string } {
  switch (command.source) {
    case 'skill':
      return {
        text: commandOrigin(translate, command.origin) ?? translate('chat.composerLogic.skillType'),
        className: 'badge-info badge-outline',
      };
    case 'prompt':
      return { text: translate('chat.composerLogic.template'), className: 'badge-secondary badge-outline' };
    case 'extension':
      return {
        text: commandOrigin(translate, command.origin) ?? translate('chat.composerLogic.extensionType'),
        className: 'badge-outline',
      };
    default:
      return {
        text: command.disabled ? translate('chat.composerLogic.notYet') : translate('chat.composerLogic.builtIne0d0c'),
        className: 'badge-ghost',
      };
  }
}

export function commandItem(translate: Translate, command: Command): PkMenuItem {
  const { text, className } = badge(translate, command);
  const description =
    (command.source === 'builtin' && LOCALIZED_COMMANDS.has(command.name)) ||
    (command.name === 'mcp' && command.kind === 'action')
      ? translate(`chat.commands.${command.name}.description`)
      : command.description;
  return {
    id: command.name,
    name: `/${command.name}`,
    description: [command.argumentHint, description].filter(Boolean).join('  '),
    badge: text,
    badgeClass: className,
    ...(command.disabled ? { disabled: true, title: command.disabledReason } : {}),
  };
}

/** The commands as menu groups, in the fixed group order, best match first inside each group. */
export function commandGroups(translate: Translate, commands: readonly Command[], query: string): PkMenuGroup[] {
  const matching = filterCommands(commands, query, (c) => c.name);
  return commandGroupLabels(translate)
    .map(({ source, title }) => ({
      title,
      items: matching.filter((c) => c.source === source).map((c) => commandItem(translate, c)),
    }))
    .filter((g) => g.items.length > 0);
}

export { fileRefsOf } from '@pi-kit/protocol';

/** The text without the first `@path` token and the space that follows it (or, at the end, the one before it): what removing a file chip does to the draft. */
export function withoutFileRef(text: string, path: string): string {
  const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const found = new RegExp(`(^|\\s)@${escaped}(?=[\\s.,;:!?)]|$)`).exec(text);
  if (!found) return text;
  let start = found.index + found[1].length;
  let end = start + 1 + path.length;
  if (/\s/.test(text[end] ?? '')) end += 1;
  else if (found[1]) start -= 1;
  return text.slice(0, start) + text.slice(end);
}

export { parseSlash } from '@pi-kit/protocol';

// ---- skill and prompt-template chips

export {
  chipKey,
  chipOfCommand,
  withChip,
  withoutChip,
  withPinToggled,
  pinnedChips,
  readPinnedChips,
} from '@pi-kit/protocol';

/** The draft without the `/query` the menu completed (from `start` to the caret); the spaces that followed it go too, so no gap is left. */
export function withoutSlashToken(text: string, start: number, caret: number): { text: string; caret: number } {
  const before = text.slice(0, start);
  const after = text.slice(caret);
  return { text: before + (before === '' || /\s$/.test(before) ? after.replace(/^[ \t]+/, '') : after), caret: start };
}
