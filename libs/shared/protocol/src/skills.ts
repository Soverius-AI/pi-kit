import type { Command } from './commands';
import { z } from 'zod';

/**
 * Skills and prompt templates as chips of the composer. A chip is not text: it travels beside the text in
 * `forwardedProps.skills`, the backend expands it to the text pi would have produced for `/skill:name` (or `/template`), and the session
 * records it as a `pi-kit.skills` custom entry so a reload draws the chips again instead of the expanded instructions.
 */

export const ComposerChipKindSchema = z.enum(['skill', 'prompt']);
export type ComposerChipKind = z.infer<typeof ComposerChipKindSchema>;

export const ComposerChipSchema = z.object({
  kind: ComposerChipKindSchema,
  /** The skill's name (`pdf-tools`, without `skill:`) or the template's name (`review`). */
  name: z.string().min(1).max(200),
  /** Pinned for the thread: the chip stays on the messages that follow until it is unpinned. */
  pinned: z.boolean().default(false),
  /** Where it comes from (`user`, `project`, a package name), only for the badge. */
  scope: z.string().max(100).optional(),
});
export type ComposerChip = z.infer<typeof ComposerChipSchema>;

/** The most chips one message carries. */
export const MAX_COMPOSER_CHIPS = 12;

export const ComposerChipsSchema = z.array(ComposerChipSchema).min(1).max(MAX_COMPOSER_CHIPS);

/** `pi.skills` activity (id `skills:<entryId>`, placed right after the user message it belongs to). */
export const PiSkillsContentSchema = z.object({ chips: z.array(ComposerChipSchema) });

/** The `customType` of the session entry that records the chips of a message. */
export const SKILLS_ENTRY_TYPE = 'pi-kit.skills';

/** The `data` of the `pi-kit.skills` entry: the chips and the sentence the person typed (the expanded prompt is the message after it). */
export const SkillsEntrySchema = z.object({ chips: ComposerChipsSchema, text: z.string() });
export type SkillsEntry = z.infer<typeof SkillsEntrySchema>;

/** Reads `forwardedProps.skills` (a list of chips, each name once); anything that is not a valid list is ignored (the prompt still runs). */
export function skillChipsOf(forwardedProps: unknown): ComposerChip[] {
  const raw = (forwardedProps as { skills?: unknown } | undefined)?.skills;
  const parsed = ComposerChipsSchema.safeParse(raw);
  if (!parsed.success) return [];
  const seen = new Set<string>();
  return parsed.data.filter((chip) => {
    const key = `${chip.kind}:${chip.name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The chip a skill or prompt template command stands for (`skill:pdf-tools` is the skill `pdf-tools`); undefined for the other kinds of command. */
export function chipOfCommand(command: Pick<Command, 'name' | 'source' | 'origin'>): ComposerChip | undefined {
  if (command.source === 'skill')
    return {
      kind: 'skill',
      name: command.name.replace(/^skill:/, ''),
      pinned: false,
      ...(command.origin ? { scope: command.origin } : {}),
    };
  if (command.source === 'prompt')
    return { kind: 'prompt', name: command.name, pinned: false, ...(command.origin ? { scope: command.origin } : {}) };
  return undefined;
}

/** The identity of a chip: each skill or template is on a message once. */
export const chipKey = (chip: Pick<ComposerChip, 'kind' | 'name'>): string => `${chip.kind}:${chip.name}`;

/** The chips with `chip` added at the end, or the same list when it is already there (or the message is full). */
export function withChip(chips: readonly ComposerChip[], chip: ComposerChip): readonly ComposerChip[] {
  if (chips.some((c) => chipKey(c) === chipKey(chip)) || chips.length >= MAX_COMPOSER_CHIPS) return chips;
  return [...chips, chip];
}

/** The chips without `chip`. */
export const withoutChip = (
  chips: readonly ComposerChip[],
  chip: Pick<ComposerChip, 'kind' | 'name'>,
): readonly ComposerChip[] => chips.filter((c) => chipKey(c) !== chipKey(chip));

/** The chips with the pin of `chip` flipped. */
export const withPinToggled = (
  chips: readonly ComposerChip[],
  chip: Pick<ComposerChip, 'kind' | 'name'>,
): readonly ComposerChip[] => chips.map((c) => (chipKey(c) === chipKey(chip) ? { ...c, pinned: !c.pinned } : c));

/** What stays in the composer after a message went: the pinned chips. */
export const pinnedChips = (chips: readonly ComposerChip[]): readonly ComposerChip[] => chips.filter((c) => c.pinned);

/** The pinned chips saved per thread (`localStorage`), validated; anything unreadable is dropped. */
export function readPinnedChips(raw: string | null): Record<string, ComposerChip[]> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, ComposerChip[]> = {};
    for (const [thread, chips] of Object.entries(parsed)) {
      const valid = ComposerChipsSchema.safeParse(chips);
      if (valid.success) out[thread] = valid.data.map((c) => ({ ...c, pinned: true }));
    }
    return out;
  } catch {
    return {};
  }
}
