import { createHash } from 'node:crypto';
import type { McpEntryLike } from './mcp-transport';

export function fingerprint(value: unknown): string {
  // A server can serialize the same JSON Schema with a different key order.
  const json = JSON.stringify(value, (_key, part: unknown) =>
    typeof part === 'object' && part !== null && !Array.isArray(part)
      ? Object.fromEntries(
          Object.keys(part)
            .sort()
            .map((key) => [key, (part as Record<string, unknown>)[key]]),
        )
      : part,
  );
  return createHash('sha256').update(json).digest('hex');
}

// Pin transport and authorization settings without persisting credentials.
// pi validates the same config object read here before creating the transport.
export function serverIdentity(config: McpEntryLike['config'] & { oauth?: unknown; auth?: unknown }): string {
  const { url, command, args = [], cwd, headers, env, oauth, auth } = config;
  return fingerprint([url, command, args, cwd, headers, env, oauth, auth]);
}
