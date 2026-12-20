import { z } from 'zod';

// These are the wire values for the room tool gate. Display labels may be localized separately.
export const ROOM_TOOL_CHOICES = { once: 'Allow', save: 'Always allow in this room', decline: 'Decline' } as const;

export const RoomToolNameSchema = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);
export const RoomOperationSchema = z
  .strictObject({
    // null identifies a pi tool outside MCP. No wildcard or server-wide grants.
    server: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .nullable(),
    tool: RoomToolNameSchema,
    operation: z
      .string()
      .regex(/^[A-Za-z0-9_.-]{1,160}$/)
      .optional(),
  })
  .meta({ id: 'RoomOperation' });
export type RoomOperation = z.infer<typeof RoomOperationSchema>;

/** The identity of a saved rule. Also the key of `RoomPermissions.titles`. */
export function roomOperationKey(read: RoomOperation): string {
  return [read.server, read.tool, read.operation].join('/');
}

const TITLE_LIMIT = 80;
/** Control and format characters (line breaks, bidi overrides, zero-width joiners) make a title unsafe to show. */
const UNSAFE_TITLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/**
 * The first provider title that is plain, single-line and short enough to display. Presentation only: a title is
 * untrusted text and never identifies an operation.
 */
export function roomActionTitle(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value !== 'string' || UNSAFE_TITLE.test(value)) continue;
    const text = value.trim().replace(/\s+/gu, ' ');
    if (text && text.length <= TITLE_LIMIT) return text;
  }
  return undefined;
}

/** Splits an identifier on underscores, hyphens, dots, whitespace and camel-case boundaries. */
function actionWords(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_.-]+/)
    .filter(Boolean);
}

function sentence(words: string[]): string {
  const text = words.join(' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Display only. Separate an app name only when exactly one known group matches whole leading words. */
export function roomActionLabel(name: string, groups?: string | readonly string[], title?: string): string {
  const given = roomActionTitle(title);
  if (given && given !== name) return given;
  const words = actionWords(name);
  if (!words.length) return name;
  const plain = sentence(words);
  if (!groups) return plain;

  // Match across separator differences, leaving at least one word for the action.
  const prefixes = new Map<string, number>();
  let prefix = '';
  for (let i = 0; i < words.length - 1; i++) {
    prefix += words[i].toLowerCase();
    prefixes.set(prefix, i + 1);
  }
  let label: string | undefined;
  for (const group of new Set(typeof groups === 'string' ? [groups] : groups)) {
    const parts = actionWords(group);
    const count = prefixes.get(parts.join('').toLowerCase());
    if (!count) continue;
    if (label) return plain;
    label = sentence(parts) + ' · ' + sentence(words.slice(count));
  }
  return label ?? plain;
}

const revision = z.string().regex(/^[a-f0-9]{64}$/);
export const RoomOperationPreviewSchema = z
  .object({
    operation: z.string(),
    group: z.string(),
    /** Optional display text from the provider. Shown through `roomActionTitle`, never part of the revision. */
    title: z.string().optional(),
    description: z.string(),
    fields: z.array(z.string()),
    revision,
  })
  .meta({ id: 'RoomOperationPreview' });
export type RoomOperationPreview = z.infer<typeof RoomOperationPreviewSchema>;

export const RoomPermissionChangeSchema = z
  .strictObject({
    action: z.enum(['allow', 'block', 'revoke', 'unblock']),
    reviewed: revision.optional(),
    read: RoomOperationSchema,
  })
  .meta({ id: 'RoomPermissionChange' });
export type RoomPermissionChange = z.infer<typeof RoomPermissionChangeSchema>;

const RoomOperationSourceSchema = z.object({
  server: z.string(),
  tool: RoomToolNameSchema,
  group: z.string(),
  label: z.string(),
});
export type RoomOperationSource = z.infer<typeof RoomOperationSourceSchema>;

export const RoomPermissionsSchema = z
  .object({
    servers: z.array(z.string()),
    sources: z.array(RoomOperationSourceSchema),
    reads: z.array(RoomOperationSchema),
    blocked: z.array(RoomOperationSchema).optional(),
    /** Provider display titles keyed by `roomOperationKey`. Untrusted presentation only. */
    titles: z.record(z.string(), z.string()).optional(),
  })
  .meta({ id: 'RoomPermissions' });
export type RoomPermissions = z.infer<typeof RoomPermissionsSchema>;
