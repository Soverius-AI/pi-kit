import { ROOM_TOOL_CHOICES } from '@pi-kit/protocol';
import type { ExtensionFactory, ToolInfo } from '@earendil-works/pi-coding-agent' with { 'resolution-mode': 'import' };
import { type ToolSession, type ToolGate, type ReadOnlyMode } from './tool-gate';
import { RoomTools } from './room-tools';

export class ReadOnlyTools {
  static readonly NAME = 'read-only-tools';
  static readonly TOOL_SEARCH = 'tool_search';
  static readonly CODEMODE = 'codemode';
  static readonly ALLOW = ROOM_TOOL_CHOICES.once;
  static readonly REMEMBER = ROOM_TOOL_CHOICES.save;
  static readonly DECLINE = ROOM_TOOL_CHOICES.decline;
  private static readonly COMMANDS =
    /^\s*(ls|cat|head|tail|wc|grep|rg|find|tree|pwd|echo|node --test|npm test|npm run (test|lint|check|typecheck)|pnpm (test|lint|check|typecheck)|pnpm run (test|lint|check|typecheck)|pnpm exec (vitest|jest|tsc|eslint|nx (test|lint))|npx (vitest|jest|tsc|eslint)|vitest|jest|tsc|eslint|pytest|python -m pytest|cargo (test|check|clippy)|go (test|vet)|git (status|diff|log|show|branch|ls-files|blame))(\s|$)/;
  private static readonly SHELL_OPERATORS = /[|;&>`]|\$\(/;
  private static readonly READERS = new Set<string>([
    'read',
    'ls',
    'find',
    'grep',
    ReadOnlyTools.TOOL_SEARCH,
    ...RoomTools.NAMES,
  ]);

  static isExtension(name: string): boolean {
    return (
      !this.READERS.has(name) &&
      !/^(?:mcp__|agent_|room_)/.test(name) &&
      !['bash', this.CODEMODE, 'write', 'edit', 'ask_user', 'mcp'].includes(name)
    );
  }

  static commandAllowed(command: string): boolean {
    return ReadOnlyTools.COMMANDS.test(command) && !ReadOnlyTools.SHELL_OPERATORS.test(command);
  }

  /** Tools outside the sandbox that a read-only thread may reach; this extension still decides on each MCP call. */
  static outsideSandbox(tool: Pick<ToolInfo, 'name'>): boolean {
    return tool.name === ReadOnlyTools.TOOL_SEARCH || tool.name.startsWith('mcp__');
  }

  static block(toolName: string, input: unknown): string | undefined {
    if (ReadOnlyTools.READERS.has(toolName)) return undefined;
    if (toolName === 'bash') {
      const command = String((input as { command?: unknown } | undefined)?.command ?? '');
      return ReadOnlyTools.commandAllowed(command)
        ? undefined
        : 'This session is read-only: only commands that read (ls, cat, grep, git status, git diff and the like) are allowed, without redirection.';
    }
    if (toolName === ReadOnlyTools.CODEMODE)
      return `This session is read-only: ${toolName} is not available. Find MCP tools with ${ReadOnlyTools.TOOL_SEARCH} and call the ones that only read directly.`;
    if (toolName.startsWith('mcp__'))
      return `This session is read-only: ${toolName} may change something, so it is not available. Only MCP tools their server marks read-only, and the tools of apps added read only, can be called here.`;
    return `This session is read-only: ${toolName} is not available. Answer in text and say what you would change instead.`;
  }

  static factory(gate: ToolGate, mode: ReadOnlyMode, session: ToolSession): ExtensionFactory {
    return (api) => {
      // Scripts cannot be checked call by call, so MCP tools are found with tool_search and called one at a time.
      api.on('before_agent_start', () => {
        const active = api.getActiveTools().filter((name) => name !== ReadOnlyTools.CODEMODE);
        const search = api.getAllTools().some((tool) => tool.name === ReadOnlyTools.TOOL_SEARCH);
        api.setActiveTools(
          search && !active.includes(ReadOnlyTools.TOOL_SEARCH) ? [...active, ReadOnlyTools.TOOL_SEARCH] : active,
        );
      });
      api.on('tool_call', async (event, ctx) => {
        const stop = { block: true, terminate: true, reason: 'This turn has stopped.' };
        if (gate.stopped()) return stop;
        const reason = ReadOnlyTools.block(event.toolName, event.input);
        if (!reason) return undefined;
        const tool = api.getAllTools().find((candidate) => candidate.name === event.toolName);
        if (!tool) return { block: true, reason };
        const decision = await gate.decide(session, mode, tool, event.input);
        if (decision.kind === 'review') return { ...stop, reason: decision.reason };
        if (gate.stopped()) return stop;
        if (decision.kind === 'allow') return undefined;
        if (decision.kind === 'block') return { block: true, reason: decision.reason ?? reason };
        const choice = await ctx.ui.select(decision.question, [
          ReadOnlyTools.ALLOW,
          ...(decision.remember ? [ReadOnlyTools.REMEMBER] : []),
          ReadOnlyTools.DECLINE,
        ]);
        if (
          (choice === ReadOnlyTools.ALLOW || choice === ReadOnlyTools.REMEMBER) &&
          (await decision.accept(choice === ReadOnlyTools.REMEMBER))
        )
          return undefined;
        return { block: true, reason: `The owner did not allow ${event.toolName}. Answer without it.` };
      });
    };
  }
}
