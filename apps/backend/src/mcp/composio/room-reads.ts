import { homedir } from 'node:os';
import { roomActionTitle } from '@pi-kit/protocol';
import { z } from 'zod';
import type { McpCallService } from '../mcp-call.service';
import type { OperationDescription, RoomDispatcher, RoomConnector } from '../room-operations';
import { ComposioConnectService } from './composio-connect.service';

export const COMPOSIO_BATCH = 'COMPOSIO_MULTI_EXECUTE_TOOL';
export const connectRoute: RoomConnector = {
  kind: 'composio-connect',
  matches(entry) {
    if (typeof entry['url'] !== 'string') return false;
    try {
      return new URL(entry['url']).hostname === ComposioConnectService.HOST;
    } catch {
      return false;
    }
  },
  direct: ['COMPOSIO_SEARCH_TOOLS', 'COMPOSIO_GET_TOOL_SCHEMAS'],
};

const selector = z.object({
  properties: z.object({
    tools: z.object({
      items: z.object({
        properties: z.object({ account: z.object({ type: z.literal('string') }) }),
      }),
    }),
  }),
});

// The caller cannot select an account. Only the host can add the reviewed selector.
const action = z.strictObject({
  tool_slug: z.string().regex(/^[A-Z0-9_]{1,160}$/),
  arguments: z.record(z.string(), z.unknown()),
});
const roomBatch = z.strictObject({
  tools: z.array(action).min(1).max(32),
  session_id: z.string().optional(),
  sync_response_to_workbench: z.literal(false),
  current_step: z.string().optional(),
  current_step_metric: z.string().optional(),
  thought: z.string().optional(),
});

// The Connect schema identifies an operation, but usually gives no read hint.
// These are vetoes only. Passing them never substitutes for owner review.
const mutation =
  /(?:^|_)(?:ADD|ARCHIVE|CANCEL|CHANGE|CREATE|DELETE|EXECUTE|FORWARD|INSERT|MARK|MODIFY|MOVE|PATCH|POST|PUBLISH|REMOVE|REPLY|SEND|SET|TRASH|UPDATE|UPLOAD|UPSERT|WRITE)(?:_|$)/;
// Accept additive metadata, but never override a negative or destructive provider hint.
const hints = { readOnlyHint: z.literal(true).optional(), destructiveHint: z.literal(false).optional() };
// A display title is read as-is and checked only for presentation; a malformed one never fails the schema.
const title = z.unknown().optional();
const operationSchema = z.object({
  ...hints,
  title,
  annotations: z.object({ ...hints, title }).optional(),
  tags: z.array(z.literal('readOnlyHint')).optional(),
  tool_slug: action.shape.tool_slug.refine((slug) => !slug.startsWith('COMPOSIO_') && !mutation.test(slug)),
  toolkit: z.string().toLowerCase(),
  description: z.string().trim().min(1),
  input_schema: z.object({ type: z.literal('object'), properties: z.record(z.string(), z.unknown()) }).passthrough(),
});

const response = z.object({
  data: z.object({ success: z.literal(true).optional(), tool_schemas: z.record(z.string(), z.unknown()) }),
});

export function composioRoomOperations(connect: ComposioConnectService, mcp: McpCallService): RoomDispatcher {
  return {
    kind: connectRoute.kind,
    tool: COMPOSIO_BATCH,
    hint: 'Set sync_response_to_workbench=false. Omit account. The host selects the approved account. Use COMPOSIO_SEARCH_TOOLS only if discovery is needed.',
    async sources() {
      const connection = await connect.forRooms();
      return (
        connection?.apps.map(({ toolkit: group, name }) => ({
          server: connection.server,
          tool: COMPOSIO_BATCH,
          group,
          label: 'Composio · ' + name,
        })) ?? []
      );
    },
    decode(input, parameters) {
      const parsed = roomBatch.safeParse(input);
      if (!parsed.success || !selector.safeParse(parameters).success) return;
      const tools = parsed.data.tools;
      return tools.map((item) => ({
        operation: item.tool_slug,
        fields: Object.keys(item.arguments),
        bind(account: string) {
          Object.assign(item, { account });
          Object.assign(input as object, { tools });
        },
      }));
    },
    async describe(server, operations) {
      const connection = await connect.forRooms();
      if (
        !connection ||
        connection.server !== server ||
        operations.some((slug) => !action.shape.tool_slug.safeParse(slug).success)
      )
        return;
      // Use the existing Connect transport. Only the names leave the host.
      const result = await mcp.call(homedir(), server, 'COMPOSIO_GET_TOOL_SCHEMAS', { tool_slugs: operations });
      if (!result.ok) throw new Error('Could not retrieve operation schemas.');
      const { tool_schemas } = response.parse(JSON.parse(result.output)).data;
      const tools = new Map<string, OperationDescription>();
      for (const slug of operations) {
        const tool = operationSchema.safeParse(tool_schemas[slug]).data;
        if (!tool || tool.tool_slug !== slug || !connection.apps.some((app) => app.toolkit === tool.toolkit)) return;
        // Only the action's own metadata names it. The wrapper tool's title never stands in for it.
        const label = roomActionTitle(tool.title, tool.annotations?.title);
        tools.set(slug, {
          group: tool.toolkit,
          description: tool.description,
          inputSchema: tool.input_schema,
          ...(label ? { title: label } : {}),
        });
      }
      const accounts = await connect.roomAccounts(server, [...new Set([...tools.values()].map((t) => t.group))]);
      for (const item of tools.values()) {
        const binding = accounts?.get(item.group);
        if (!binding) return;
        item.binding = binding;
      }
      return tools;
    },
  };
}
