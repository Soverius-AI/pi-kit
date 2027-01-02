import { Injectable } from '@nestjs/common';
import { type Command, BUILTINS, commandBlock } from '@pi-kit/protocol';
import { PiSessionService } from '../pi/pi-session.service';
import { ThreadsService } from '../threads/threads.service';
import { type PromptSuggestion, PromptSuggestionReader } from './prompt-suggestion';

/**
 * The one command registry: what pi discovered for the open session (extension commands, prompt
 * templates, skills; `kind: "prompt"`, the composer sends the text and pi expands or runs it) plus the
 * built-in TUI commands (`kind: "action"`, the UI dispatches them to REST endpoints or panels).
 */
@Injectable()
export class CommandsService {
  private readonly suggestions = new PromptSuggestionReader();

  constructor(
    private readonly threads: ThreadsService,
    private readonly sessions: PiSessionService,
  ) {}

  async list(threadId: string): Promise<Command[]> {
    await this.threads.openSession(threadId);
    return this.merge(this.sessions.commands(threadId), (path) => this.suggestions.read(path));
  }

  /**
   * Pure part of `list()`: discovered commands first, then the built-ins. `suggestion` tells whether the prompt template at a path
   * asks for a suggestion pill (`suggested: true` in its frontmatter).
   */
  merge(
    discovered: ReturnType<PiSessionService['commands']>,
    suggestion?: (path: string) => PromptSuggestion | undefined,
  ): Command[] {
    const commands: Command[] = discovered.map((c) =>
      // pi's MCP extension registers /mcp, which opens its TUI manager. Here it opens the MCP panel, a UI
      // action like the built-ins; the composer must not send it to pi as text.
      c.name === 'mcp' && c.source === 'extension'
        ? {
            name: 'mcp',
            description: 'Manage MCP servers: status, sign in, reconnect, enable or disable',
            source: 'extension',
            kind: 'action',
            origin: 'pi',
          }
        : {
            name: c.name,
            ...(c.description ? { description: c.description } : {}),
            source: c.source,
            kind: 'prompt',
            origin: originLabel(c),
            ...suggestionFields(c, suggestion),
          },
    );
    for (const builtin of BUILTINS) {
      const reason = commandBlock(builtin.name);
      commands.push({
        name: builtin.name,
        description: builtin.description,
        source: 'builtin',
        kind: 'action',
        ...(builtin.argumentHint ? { argumentHint: builtin.argumentHint } : {}),
        ...(reason ? { disabled: true, disabledReason: reason } : {}),
      });
    }
    return commands;
  }
}

/** The badge text: the skill's or template's scope, the extension's file name (without its extension). */
function originLabel(c: {
  source: string;
  scope: string | undefined;
  origin: string | undefined;
  path: string | undefined;
}): string | undefined {
  if (c.source === 'extension') {
    const file = c.path?.split(/[\\/]/).filter(Boolean);
    const name = file?.at(-1)?.replace(/\.[cm]?[jt]s$/, '');
    const label = name === 'index' ? file?.at(-2) : name;
    return label ?? c.origin ?? c.scope;
  }
  return c.scope ?? c.origin;
}

/** `suggested` and `suggestionTitle` for a prompt template whose frontmatter asks for them. */
function suggestionFields(
  c: { source: string; path: string | undefined },
  suggestion: ((path: string) => PromptSuggestion | undefined) | undefined,
): Pick<Command, 'suggested' | 'suggestionTitle'> {
  if (c.source !== 'prompt' || !c.path || !suggestion) return {};
  const found = suggestion(c.path);
  return found ? { suggested: true, ...(found.suggestionTitle ? { suggestionTitle: found.suggestionTitle } : {}) } : {};
}
