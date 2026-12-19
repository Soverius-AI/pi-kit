import type { RoomOperationSource } from '@pi-kit/protocol';
import { serverIdentity } from '../pi/mcp-identity';
import { readMcpEntry, userMcpConfigPath } from './mcp-config';

/** Host configuration owns the connector's boundary even if a plugin is disabled. */
export interface RoomConnector {
  kind: string;
  matches(entry: Record<string, unknown>): boolean;
  direct?: readonly string[];
}
export interface DecodedOperation {
  operation: string;
  fields: string[];
  /** Apply only after the entire request is authorized. This is Pi's validated execution copy. */
  bind?: (binding: string) => void;
}
export interface RoomDispatcher {
  readonly kind: string;
  readonly tool: string;
  readonly hint?: string;
  sources(): Promise<RoomOperationSource[]>;
  decode(input: unknown, parameters: unknown): DecodedOperation[] | undefined;
  describe(server: string, operations: string[]): Promise<Map<string, OperationDescription> | undefined>;
}

export interface OperationDescription {
  group: string;
  description: string;
  inputSchema: { properties: Record<string, unknown> };
  /** The operation's own display name from its metadata, if any. Presentation only: never part of the revision. */
  title?: string;
  /** Opaque selector used only in memory. Persist its contribution to the revision, never its value. */
  binding?: string;
}

export class RoomOperationRegistry {
  constructor(
    private readonly connectors: readonly RoomConnector[],
    readonly dispatchers: readonly RoomDispatcher[],
    readonly readOnlyServers: () => Promise<ReadonlySet<string>> = async () => new Set(),
  ) {
    const kinds = new Map(connectors.map((c) => [c.kind, c]));
    if (kinds.size !== connectors.length) throw new Error('Duplicate room connector');
    for (const { kind, tool } of dispatchers) {
      const connector = kinds.get(kind);
      const routes = dispatchers.filter((d) => d.kind === kind && d.tool === tool);
      if (!connector || connector.direct?.includes(tool) || routes.length !== 1)
        throw new Error('Invalid or duplicate room dispatcher: ' + tool);
    }
  }

  resolve(agentDir: string, server: string, tool: string) {
    const entry = readMcpEntry(userMcpConfigPath(agentDir), server);
    if (!entry || entry['enabled'] === false || (!entry['url'] && !entry['command'])) return;
    const matches = this.connectors.filter((c) => c.matches(entry));
    if (matches.length > 1) return;
    const connector = matches[0];
    const dispatcher = connector && this.dispatchers.find((d) => d.kind === connector.kind && d.tool === tool);
    // Mixed connectors never inherit blanket read access for new or unavailable tools.
    if (connector && !dispatcher && !connector.direct?.includes(tool)) return;
    return { connection: serverIdentity(entry), dispatcher, mixed: !!connector };
  }
}
