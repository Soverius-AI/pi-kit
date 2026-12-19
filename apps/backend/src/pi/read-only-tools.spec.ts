import { AsyncLocalStorage } from 'node:async_hooks';
import { COMPOSIO_BATCH, composioRoomOperations } from '../mcp/composio/room-reads';
import { RoomOperationSchema } from '@pi-kit/protocol';
import { RoomToolGate } from '../rooms/room-tool-gate';
import { RoomOperationRegistry } from '../mcp/room-operations';
import type { RoomPermissionsService } from '../rooms/room-permissions.service';
import type { ReadOnlyMode } from './tool-gate';
import { describe, expect, it, vi } from 'vitest';
import { ReadOnlyTools } from './read-only-tools';

describe('ReadOnlyTools', () => {
  it('lets the readers through', () => {
    for (const tool of ['read', 'ls', 'find', 'grep']) expect(ReadOnlyTools.block(tool, {})).toBeUndefined();
  });

  it('allows shell commands that only read, without redirection or a second command', () => {
    expect(ReadOnlyTools.block('bash', { command: 'git diff HEAD~1' })).toBeUndefined();
    expect(ReadOnlyTools.block('bash', { command: 'pnpm test' })).toBeUndefined();
    expect(ReadOnlyTools.block('bash', { command: 'rm -rf src' })).toContain('read-only');
    expect(ReadOnlyTools.block('bash', { command: 'cat a > b' })).toContain('read-only');
    expect(ReadOnlyTools.block('bash', { command: 'ls; rm a' })).toContain('read-only');
    expect(ReadOnlyTools.block('bash', { command: 'echo $(rm a)' })).toContain('read-only');
  });

  it('refuses writing tools, questions nobody can answer and starting other agents', () => {
    for (const tool of ['write', 'edit', 'ask_user', 'agent_spawn', 'browser_navigate', 'mcp'])
      expect(ReadOnlyTools.block(tool, {})).toContain(`${tool} is not available`);
  });

  it('makes search and direct MCP calls available for individual review', () => {
    expect(ReadOnlyTools.outsideSandbox({ name: 'tool_search' })).toBe(true);
    expect(ReadOnlyTools.outsideSandbox({ name: 'mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL' })).toBe(true);
    expect(ReadOnlyTools.outsideSandbox({ name: 'write' })).toBe(false);
  });

  it('points the model from codemode to tool_search', () => {
    expect(ReadOnlyTools.block('codemode', {})).toContain('tool_search');
  });

  describe('an MCP tool that may change something', () => {
    const manage = {
      name: 'mcp__composio__COMPOSIO_MANAGE_CONNECTIONS',
      namespace: { name: 'mcp__composio', aliases: ['composio'] },
      annotations: { readOnlyHint: false },
    };
    const session = (mode: ReadOnlyMode, answers: (string | undefined)[]) => {
      const handlers = new Map<string, (event: unknown, ctx?: unknown) => unknown>();
      const select = vi.fn(async (_title: string, _options: string[]) => answers.shift());
      ReadOnlyTools.factory(
        {
          scope: () => ({}),
          stopped: () => false,
          mode: async () => mode,
          decide: async () =>
            mode === 'refuse'
              ? { kind: 'block' }
              : { kind: 'ask', question: 'Review connection', remember: false, accept: async (save) => !save },
        },
        mode,
        { threadId: 'lead', resolve: () => undefined },
      )({
        on: (name: string, handler: (event: unknown, ctx?: unknown) => unknown) => handlers.set(name, handler),
        getAllTools: () => [manage],
      } as never);
      const call = () =>
        handlers.get('tool_call')!(
          { toolName: manage.name, input: { toolkits: ['googlecalendar'] } },
          { ui: { select } },
        ) as Promise<{ block: boolean; reason: string } | undefined>;
      return { call, select };
    };

    it('keeps mutating operations one-time even without a lead context', async () => {
      const { call, select } = session('ask-owner', [ReadOnlyTools.DECLINE, ReadOnlyTools.ALLOW]);
      expect(await call()).toMatchObject({ block: true, reason: expect.stringContaining('did not allow') });
      expect(select.mock.calls[0]?.[0]).toBe('Review connection');
      expect(await call()).toBeUndefined();
      expect(await call()).toMatchObject({ block: true });
      expect(select.mock.calls[0][1]).toEqual([ReadOnlyTools.ALLOW, ReadOnlyTools.DECLINE]);
    });

    it('is refused without a question where nobody can answer', async () => {
      const { call, select } = session('refuse', []);
      expect(await call()).toMatchObject({ block: true, reason: expect.stringContaining('may change something') });
      expect(select).not.toHaveBeenCalled();
    });
  });
});

describe('room approvals', () => {
  const grant = new Set<string>();
  const router = composioRoomOperations({} as never, {} as never);
  const store: Pick<RoomPermissionsService, 'resolve' | 'check' | 'registry' | 'blocked'> = {
    blocked: async () => false,
    registry: new RoomOperationRegistry([], [], async () => new Set(['apps'])),
    resolve: async (_server, name) =>
      name === 'COMPOSIO_REMOTE_WORKBENCH'
        ? undefined
        : { connection: 'id', dispatcher: name === COMPOSIO_BATCH ? router : undefined, mixed: false },
    check: async (id, calls, approval) => {
      const keys = calls.map((c) => [id, c.read.server, c.read.tool, c.read.operation].join('/'));
      if (approval?.save) keys.forEach((k) => grant.add(k));
      return approval || keys.every((k) => grant.has(k)) ? 'allow' : 'remember';
    },
  };
  const gate: RoomToolGate = new RoomToolGate(
    { isLead: async () => true, roomOfLead: async () => gate.scope('lead')?.roomId },
    { isConsultThread: async () => false },
    store,
  );
  const batch = {
    tools: [{ tool_slug: 'MAIL_LOOKUP', arguments: { query: 'hello' } }],
    sync_response_to_workbench: false,
  };
  const name = 'mcp__apps__' + COMPOSIO_BATCH;
  function session(mode: ReadOnlyMode = 'ask-owner', trusted = true, configured = 'id') {
    const select = vi.fn(async (_title: string, _options: string[]): Promise<string> => ReadOnlyTools.DECLINE);
    const handlers = new Map<string, (event: unknown, ctx: unknown) => Promise<unknown>>();
    const consultant = new RoomToolGate(
      { isLead: async () => false, roomOfLead: async () => undefined },
      { isConsultThread: async () => true },
      {
        ...store,
        resolve: async (server, name) => ({
          ...(await store.resolve(server, name)),
          connection: configured,
          mixed: false,
          dispatcher: name === COMPOSIO_BATCH ? router : undefined,
        }),
      },
    );
    ReadOnlyTools.factory(mode === 'refuse' ? consultant : gate, mode, {
      threadId: 'lead',
      resolve: (_server, n) => (trusted ? { name: n.split('__').at(-1) ?? '', connection: 'id' } : undefined),
    })({
      on: (key: string, cb: (event: unknown, ctx: unknown) => Promise<unknown>) => handlers.set(key, cb),
      getAllTools: () =>
        [
          name,
          'mcp__apps__COMPOSIO_REMOTE_WORKBENCH',
          'mcp__apps__edit',
          'mcp__apps__destructive',
          'mcp__apps__search',
          'mcp__apps__unmarked',
          'list_items',
          'bash',
          'write',
          'relay',
        ].map((name) => ({
          name,
          parameters: { properties: { tools: { items: { properties: { account: { type: 'string' } } } } } },
          namespace: name.startsWith('mcp__') ? { aliases: ['apps'] } : undefined,
          annotations: name.endsWith('unmarked')
            ? undefined
            : { readOnlyHint: !name.endsWith('edit'), destructiveHint: name.endsWith('destructive') },
          sourceInfo: { scope: 'user', path: 'extension' },
          reachesTools: name === 'relay' ? () => 'all' : undefined,
        })),
    } as never);
    const call = (input: unknown, toolName = name) =>
      handlers.get('tool_call')!({ toolName, input }, { ui: { select } });
    return { select, call };
  }
  it('remembers a read across sessions only for its room, tool and original server', async () => {
    grant.clear();
    const { call, select } = session();
    select.mockResolvedValueOnce(ReadOnlyTools.ALLOW).mockResolvedValueOnce(ReadOnlyTools.REMEMBER);
    await gate.run('one', 'lead', async () => {
      await expect(call(batch)).resolves.toBeUndefined();
      expect(grant.size).toBe(0);
      await expect(call(batch)).resolves.toBeUndefined();
      expect(select.mock.calls[1][0].split('\n\n')[0]).toBe('Allow “Mail lookup”?');
      expect(select.mock.calls[1][0].split('\n\n')[1]).toContain('apps · MAIL_LOOKUP\n');
      expect(select.mock.calls[1][0]).toContain('"query": "hello"');
      expect(select.mock.calls[1][1]).toContain(ReadOnlyTools.REMEMBER);
      await expect(session('refuse').call(batch)).resolves.toMatchObject({ block: true });
      await expect(session('ask-owner', false).call(batch)).resolves.toMatchObject({ block: true });
    });
    await expect(gate.run('one', 'lead', () => session().call(batch))).resolves.toBeUndefined();
    await expect(gate.run('two', 'lead', () => call(batch))).resolves.toMatchObject({ block: true });
    await expect(gate.run('one', 'other', () => call(batch))).resolves.toMatchObject({ block: true });
    const later = await gate.run('one', 'lead', async () => AsyncLocalStorage.bind(() => call(batch)));
    await expect(later()).resolves.toMatchObject({ block: true });
    await expect(call(batch)).resolves.toMatchObject({ block: true });
  });
  it('supports direct MCP and user extension reads without relaxing commands or other tools', async () => {
    grant.clear();
    const { call, select } = session();
    select.mockResolvedValue(ReadOnlyTools.REMEMBER);
    await gate.run('one', 'lead', async () => {
      for (const tool of ['list_items', 'mcp__apps__search']) {
        await expect(call({}, tool)).resolves.toBeUndefined();
        await expect(session().call({}, tool)).resolves.toBeUndefined();
      }
      for (const tool of ['mcp__apps__edit', 'mcp__apps__destructive', 'write', 'bash', 'relay'])
        await expect(call({}, tool)).resolves.toMatchObject({ block: true });
    });
    await expect(session().call({}, 'mcp__apps__search')).resolves.toMatchObject({ block: true });
    await expect(session('refuse').call({}, 'mcp__apps__search')).resolves.toBeUndefined();
    expect(grant.size).toBe(2);
    expect(RoomOperationSchema.safeParse({ server: null, tool: '*' }).success).toBe(false);
  });
  it('does not lend the new read-only configuration to an older consultant connection with the same name', async () => {
    await expect(session('refuse').call({}, 'mcp__apps__unmarked')).resolves.toBeUndefined();
    await expect(session('refuse', true, 'replacement').call({}, 'mcp__apps__unmarked')).resolves.toMatchObject({
      block: true,
    });
  });
  it('keeps direct chat from opening an unanswerable lead prompt and refuses unresolved consultant calls', async () => {
    const { call, select } = session();
    expect(await call(batch)).toMatchObject({ block: true, reason: expect.stringContaining('from the room') });
    expect(await call({}, 'write')).toMatchObject({
      block: true,
      reason: expect.stringContaining('write is not available'),
    });
    expect(select).not.toHaveBeenCalled();
    await expect(session('refuse', false).call({}, 'mcp__apps__search')).resolves.toMatchObject({ block: true });
    await expect(session('refuse').call({}, 'mcp__apps__edit')).resolves.toMatchObject({ block: true });
  });
  it('offers only per-call approval for malformed batches and remote code even on a trusted server', async () => {
    const { call, select } = session();
    await gate.run('one', 'lead', async () => {
      for (const input of [
        {},
        { tools: [] },
        { tools: [null] },
        { tools: batch.tools },
        { ...batch, sync_response_to_workbench: true },
        { ...batch, code: 'a' },
        { ...batch, tools: [{ ...batch.tools[0], action: 'send' }] },
        { ...batch, tools: [{ ...batch.tools[0], account: 'different' }] },
      ])
        await expect(call(input)).resolves.toMatchObject({ block: true });
      await expect(call({}, 'mcp__apps__COMPOSIO_REMOTE_WORKBENCH')).resolves.toMatchObject({ block: true });
    });
    for (const [, choices] of select.mock.calls) expect(choices).toEqual([ReadOnlyTools.ALLOW, ReadOnlyTools.DECLINE]);
  });
});
