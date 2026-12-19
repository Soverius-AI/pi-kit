import type { ExtensionAPI } from '@earendil-works/pi-coding-agent' with { 'resolution-mode': 'import' };
import { describe, expect, it, vi } from 'vitest';
import { COORDINATION_NOTICE, COORDINATION_SNAPSHOT, createCoordinationExtension } from './coordination-extension';

type Update = { customType: string; content: string; display: boolean; details?: unknown };

function setup() {
  const section = vi.fn<() => string | undefined | null>();
  const notices = vi.fn<() => string[]>(() => []);
  const starts: ((event: unknown, ctx: unknown) => Promise<{ message: Update } | undefined>)[] = [];
  let order: (event: { messages: unknown[] }) => void;
  let end: (event: { toolResults: unknown[] }) => Promise<{ entries: Update[] } | undefined>;
  const api = {
    on(name: string, handler: never) {
      if (name === 'before_agent_start') starts.push(handler);
      if (name === 'context_with_system') order = handler;
      if (name === 'turn_end') end = handler;
    },
  };
  createCoordinationExtension({} as never, {
    threadId: 't',
    cwd: '/p',
    registerBash: false,
    hook: () => ({ section, notices }),
  })(api as unknown as ExtensionAPI);

  async function start(history: unknown[] = [], messageType = 'user') {
    const sections: Record<string, string> = { existing: 'retain' };
    const ctx = { sessionManager: { buildSessionProjection: () => ({ messages: history }) } };
    const messages = [];
    for (const handler of starts) {
      const result = await handler({ systemPromptOptions: { sections }, messageType }, ctx);
      if (result) messages.push({ role: 'custom', ...result.message });
    }
    return { sections, messages };
  }

  return {
    section,
    notices,
    start,
    request(...messages: unknown[]) {
      order({ messages });
      return messages;
    },
    afterTools: (...toolResults: unknown[]) => end({ toolResults }),
  };
}

describe('workspace activity in the model context', () => {
  it('keeps the system prompt stable and only appends changed activity on the current branch', async () => {
    const { start, section } = setup();
    const alone = await start();
    expect(alone.messages).toEqual([]);
    expect(alone.sections.existing).toBe('retain');
    expect(alone.sections.pi_kit_coordination).toContain('Do not edit a file another agent is editing');
    section.mockReturnValue('Lint running');
    const active = await start();
    expect(active.sections).toEqual(alone.sections);
    expect(active.messages).toMatchObject([
      { customType: COORDINATION_SNAPSHOT, display: false, content: 'Lint running' },
    ]);
    expect((await start(active.messages)).messages).toEqual([]);
    // A branch or compaction without this update needs it again.
    expect((await start([])).messages).toEqual(active.messages);
    section.mockReturnValue('Lint waiting');
    const changed = await start(active.messages);
    expect(changed.sections).toEqual(alone.sections);
    expect(changed.messages[0].content).toBe('Lint waiting');
    const history = [...active.messages, ...changed.messages];
    section.mockReturnValue(null);
    expect((await start(history)).messages).toEqual([]);
    section.mockReturnValue(undefined);
    const clear = await start(history);
    expect(clear.sections).toEqual(alone.sections);
    expect(clear.messages[0].content).toContain('No other active agents');
    expect((await start([...history, ...clear.messages])).messages).toEqual([]);
  });

  it('presents the snapshot and visible notice before the user on every replay without splitting tool calls', async () => {
    const { start, section, notices, request, afterTools } = setup();
    section.mockReturnValue('Lint running');
    notices.mockReturnValueOnce(['Changed a.ts']);
    const { messages } = await start();
    expect(messages[1]).toMatchObject({ customType: COORDINATION_NOTICE, display: true, content: 'Changed a.ts' });
    const system = { role: 'system' };
    const user = { role: 'user', content: 'Check a.ts' };
    const pending = { role: 'custom', customType: 'unrelated' };
    const call = { role: 'assistant' };
    const tool = { role: 'toolResult' };
    const history = [system, user, pending, ...messages];
    const prefix = [system, ...messages, user, pending];
    expect(request(...history)).toEqual(prefix);
    notices.mockReturnValueOnce(['Changed b.ts']);
    expect(await afterTools()).toBeUndefined();
    const midRun = await afterTools(tool);
    expect(midRun?.entries[0]).toMatchObject({
      customType: COORDINATION_NOTICE,
      content: 'Changed b.ts',
      display: true,
    });
    const notice = { role: 'custom', ...midRun?.entries[0] };
    const more = { role: 'user', content: 'Continue' };
    section.mockReturnValue('Lint waiting');
    const changed = await start(history);
    expect(request(...history, call, tool, notice, more, ...changed.messages)).toEqual([
      ...prefix,
      call,
      tool,
      notice,
      ...changed.messages,
      more,
    ]);
  });

  it('leaves custom triggers and updates separated from a user by a system patch in place', async () => {
    const { start, request, section } = setup();
    section.mockReturnValue('Audit running');
    const user = { role: 'user' };
    const trigger = { role: 'custom', customType: 'wake' };
    const custom = await start([], 'custom');
    const patched = await start();
    const history = [user, trigger, ...custom.messages, { role: 'system' }, ...patched.messages];
    expect(request(...history)).toEqual(history);
  });
});
