import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { roomActionLabel, roomOperationKey } from '@pi-kit/protocol';
import { COMPOSIO_BATCH, composioRoomOperations, connectRoute } from '../mcp/composio/room-reads';
import { RoomOperationRegistry, type RoomDispatcher } from '../mcp/room-operations';
import { RoomToolGate } from './room-tool-gate';
import { RoomsRepository } from '../db/rooms.repository';
import { DatabaseService } from '../db/database.service';
import { ComposioConnectService } from '../mcp/composio/composio-connect.service';
import type { PiSessionService } from '../pi/pi-session.service';
import { RunPolicyScope } from '../pi/run-policy';
import { serverIdentity } from '../pi/mcp-identity';
import { RoomPermissionsService } from './room-permissions.service';

const entry = { url: 'https://connect.composio.dev/mcp', headers: { test: 'secret' } };
const connection = serverIdentity(entry);
const search = { server: 'connected-apps', tool: COMPOSIO_BATCH, operation: 'SAMPLE_LOOKUP' };
const detail = { ...search, operation: 'SAMPLE_DETAIL' };
const change = { ...search, operation: 'SAMPLE_CHANGE' };
const call = { read: search, connection, schema: 'v1', fields: ['query'], bind: vi.fn() };
let overrides: Record<string, unknown>;
let accounts: { status: string; id?: string }[];
const list = vi.fn(async () => ({ ok: true, output: JSON.stringify({ data: { results: { sample: { accounts } } } }) }));
const mcpCall = vi.fn(
  async (_cwd: string, _server: string, _tool: string, { tool_slugs }: { tool_slugs: string[] }) => ({
    ok: true,
    output: JSON.stringify({
      data: {
        tool_schemas: Object.fromEntries(
          tool_slugs.map((slug) => [
            slug,
            {
              toolkit: 'SAMPLE',
              tool_slug: slug,
              description: 'Find a sample',
              input_schema: { type: 'object', properties: { query: { type: 'string' } } },
              ...overrides,
            },
          ]),
        ),
      },
    }),
  }),
);
async function approve(permissions: RoomPermissionsService, read = search) {
  const { revision } = await permissions.preview('one', read);
  return permissions.change('one', { action: 'allow', read, reviewed: revision });
}
let base: string;
let db: DatabaseService;
let service: RoomPermissionsService;
const sessions = { agentDir: async () => base } as unknown as PiSessionService;
const connect = new ComposioConnectService(
  { getSetting: async () => ({ apps: [{ toolkit: 'sample', name: 'Sample' }] }) } as never,
  sessions,
  { call: list } as never,
);
const dispatchers = new RoomOperationRegistry(
  [connectRoute],
  [composioRoomOperations(connect, { call: mcpCall } as never)],
);
beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'pk-approvals-'));
  writeFileSync(join(base, 'mcp.json'), JSON.stringify({ mcpServers: { [search.server]: entry } }));
  db = await DatabaseService.create({ dataDir: base });
  for (const id of ['one', 'two'])
    await db.db.prepare("INSERT INTO rooms(id,title,repository,created_at) VALUES (?,?, '', 1)").run(id, id);
  service = new RoomPermissionsService(new RoomsRepository(db), sessions, dispatchers);
  mcpCall.mockClear();
  overrides = {};
  accounts = [{ id: 'private-account', status: 'ACTIVE' }];
  call.bind.mockClear();
  list.mockClear();
});
afterEach(async () => {
  await db.onApplicationShutdown();
  rmSync(base, { recursive: true, force: true });
});

describe('stored room reads', () => {
  it('briefs the lead from local sources and includes only the reads approved for that room on later turns', async () => {
    expect(await service.instructions('one', true)).toContain('Composio · Sample');
    expect(mcpCall).not.toHaveBeenCalled();
    await approve(service);
    mcpCall.mockClear();
    expect(await service.instructions('one')).toContain('Preapproved reads: SAMPLE_LOOKUP');
    expect(await service.instructions('two')).toBeUndefined();
    await service.change('one', { action: 'revoke', read: search });
    expect(await service.instructions('one')).toBeUndefined();
    expect(mcpCall).not.toHaveBeenCalled();
  });
  it('requires review of this operation in this room and never approves the whole connector', async () => {
    const preview = await service.preview('one', search);
    expect(preview).toMatchObject({
      operation: search.operation,
      group: 'sample',
      description: 'Find a sample',
      fields: ['query'],
    });
    expect(mcpCall).toHaveBeenCalledExactlyOnceWith(expect.any(String), search.server, 'COMPOSIO_GET_TOOL_SCHEMAS', {
      tool_slugs: [search.operation],
    });
    for (const [id, read, reviewed] of [
      ['one', search, undefined],
      ['one', detail, preview.revision],
      ['two', search, preview.revision],
    ] as const) {
      await expect(service.change(id, { action: 'allow', read, reviewed })).rejects.toBeInstanceOf(ConflictException);
    }
    for (const read of [
      change,
      { server: search.server, tool: COMPOSIO_BATCH },
      ...['SAMPLE_DELETE', 'SAMPLE_MODIFY', 'SAMPLE_SEND_EMAIL', 'COMPOSIO_REMOTE_BASH_TOOL'].map((operation) => ({
        ...search,
        operation,
      })),
      { tool: 'bash', server: null },
    ]) {
      await expect(service.change('one', { action: 'allow', read, reviewed: preview.revision })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
    expect((await service.list('one')).reads).toEqual([]);
  });
  it('keeps exact per-room consent across restarts without saving arguments, then revokes it', async () => {
    await approve(service);
    expect(await service.check('one', [call])).toBe('allow');
    expect(await service.check('two', [call])).toMatchObject({ operation: search.operation });
    expect(await service.check('one', [{ ...call, schema: 'v2' }])).toMatchObject({
      operation: search.operation,
    });
    expect(await service.check('one', [{ ...call, connection: 'different' }])).toBe('ask');
    expect(await service.check('one', [{ ...call, fields: ['mark_as_read'] }])).toBe('ask');
    overrides = { toolkit: 'OTHER' };
    expect(await service.check('one', [call])).toBe('ask');
    overrides = {};
    await db.onApplicationShutdown();
    db = await DatabaseService.create({ dataDir: base });
    service = new RoomPermissionsService(new RoomsRepository(db), sessions, dispatchers);
    mcpCall.mockClear();
    expect(await service.check('one', [call])).toBe('allow');
    expect(mcpCall).toHaveBeenCalledExactlyOnceWith(expect.any(String), search.server, 'COMPOSIO_GET_TOOL_SCHEMAS', {
      tool_slugs: [search.operation],
    });
    expect((await service.list('one')).reads).toEqual([search]);
    const stored = await new RoomsRepository(db).approvedReads('one');
    expect(stored).not.toMatch(/secret|query|Find a sample|private-account/);
    await service.change('one', { action: 'revoke', read: search });
    expect(await service.check('one', [call])).toMatchObject({ operation: search.operation });
  });
  it('pins each operation only after the entire batch passes, and rejects account switches and ambiguity', async () => {
    const preview = await service.preview('one', search);
    await service.change('one', { read: search, action: 'allow', reviewed: preview.revision });
    expect(JSON.stringify(preview)).not.toContain('private-account');
    list.mockClear();
    expect(await service.check('one', [call, call])).toBe('allow');
    expect(list).toHaveBeenCalledTimes(1);
    expect(call.bind.mock.calls).toEqual([['private-account'], ['private-account']]);
    call.bind.mockClear();
    expect(await service.check('one', [call, { ...call, read: change }])).toBe('ask');
    accounts = [{ id: 'other-account', status: 'ACTIVE' }];
    const switched = await service.preview('one', search);
    expect(switched.revision).not.toBe(preview.revision);
    await expect(
      service.change('one', { read: search, action: 'allow', reviewed: preview.revision }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(await service.check('one', [call])).toEqual(switched);
    for (const entries of [
      [],
      [{ status: 'ACTIVE' }],
      [
        { id: 'one', status: 'ACTIVE' },
        { id: 'two', status: 'ACTIVE' },
      ],
      [{ id: 'one', status: 'INACTIVE' }],
    ]) {
      accounts = entries;
      expect(await service.check('one', [call])).toBe('ask');
    }
    expect(call.bind).not.toHaveBeenCalled();
  });

  it('never promotes an unavailable or unknown route to a direct read, even for consultants', async () => {
    const missing = new RoomOperationRegistry([connectRoute], [], async () => new Set([search.server]));
    const permissions = new RoomPermissionsService(new RoomsRepository(db), sessions, missing);
    const gate = new RoomToolGate(
      { roomOfLead: async () => undefined, isLead: async () => false },
      { isConsultThread: async () => true },
      permissions,
    );
    for (const name of [COMPOSIO_BATCH, 'FUTURE_DISPATCHER', 'COMPOSIO_REMOTE_WORKBENCH']) {
      const session = { threadId: 'consult', resolve: () => ({ name, connection }) };
      const tool = {
        name: 'mcp__apps__' + name,
        namespace: { aliases: [search.server] },
        annotations: { readOnlyHint: true },
      };
      expect((await gate.decide(session, 'refuse', tool as never, {})).kind).toBe('block');
      await expect(
        permissions.change('one', { action: 'allow', read: { tool: name, server: search.server } }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    const adapter = dispatchers.dispatchers[0];
    expect(() => new RoomOperationRegistry([connectRoute], [adapter, adapter])).toThrow(/duplicate/);
    expect(() => new RoomOperationRegistry([{ ...connectRoute, direct: [adapter.tool] }], [adapter])).toThrow(
      /duplicate/,
    );
  });

  it('only binds a supported live wrapper and never trusts an account supplied by the caller', async () => {
    const gate = new RoomToolGate(
      { roomOfLead: async () => 'one', isLead: async () => true },
      { isConsultThread: async () => false },
      service,
    );
    const session = { threadId: 'lead', resolve: () => ({ name: search.tool, connection }) };
    const tool = {
      name: 'mcp__connected_apps__batch',
      namespace: { aliases: [search.server] },
      parameters: { properties: { tools: { items: { properties: { account: { type: 'string' } } } } } },
    };
    const item = { tool_slug: search.operation, arguments: { query: 'synthetic' } };
    const args = () => ({ tools: [{ ...item }], sync_response_to_workbench: false });
    await approve(service);
    await gate.run('one', 'lead', async () => {
      const once = () => ({ ...args(), tools: [{ ...item, tool_slug: detail.operation }] });
      const fresh = once();
      const request = await gate.decide(session, 'ask-owner', tool as never, fresh);
      if (request.kind !== 'ask') throw Error('Expected review');
      expect(await request.accept(false)).toBe(true);
      expect(fresh.tools[0]).toMatchObject({ account: 'private-account' });
      expect((await service.list('one')).reads).toEqual([search]);
      const stale = await gate.decide(session, 'ask-owner', tool as never, once());
      if (stale.kind !== 'ask') throw Error('Expected review');
      accounts[0].id = 'switched-account';
      expect(await stale.accept(false)).toBe(false);
      accounts[0].id = 'private-account';
      const allowed = args();
      expect((await gate.decide(session, 'ask-owner', tool as never, allowed)).kind).toBe('allow');
      expect(allowed.tools[0]).toMatchObject({ account: 'private-account' });
      const override = { ...args(), tools: [{ ...item, account: 'different' }] };
      expect(await gate.decide(session, 'ask-owner', tool as never, override)).toMatchObject({
        kind: 'ask',
        remember: false,
      });
      expect(await gate.decide(session, 'ask-owner', { ...tool, parameters: {} } as never, args())).toMatchObject({
        kind: 'ask',
        remember: false,
      });
      expect(JSON.stringify(await service.list('one'))).not.toContain('private-account');
    });
  });
  it('denies a blocked action before dispatch, on a pending answer, and inside malformed batches', async () => {
    const gate = new RoomToolGate(
      { roomOfLead: async () => 'one', isLead: async () => true },
      { isConsultThread: async () => false },
      service,
    );
    const session = { threadId: 'lead', resolve: () => ({ name: search.tool, connection }) };
    const tool = {
      name: 'mcp__connected_apps__batch',
      namespace: { aliases: [search.server] },
      parameters: { properties: { tools: { items: { properties: { account: { type: 'string' } } } } } },
    };
    const args = (...operations: string[]) => ({
      tools: operations.map((tool_slug) => ({ tool_slug, arguments: {} })),
      sync_response_to_workbench: false,
    });
    const invoke = (input: unknown) => gate.decide(session, 'ask-owner', tool as never, input);
    await approve(service);
    await gate.run('one', 'lead', async () => {
      const batch = args(search.operation, change.operation);
      batch.tools[0].arguments = { query: 'x'.repeat(2000) };
      const review = await invoke(batch);
      expect(review).toMatchObject({ kind: 'ask', remember: false });
      if (review.kind !== 'ask') throw Error('Missing question');
      expect(review.question.split('\n\n')[0]).toBe('Allow these actions once?');
      expect(review.question.split('\n\n')[1]).toContain('connected-apps · SAMPLE_LOOKUP, SAMPLE_CHANGE\n');
      expect(review.question).toContain(JSON.stringify(batch, null, 2));
      batch.tools[0].arguments = { query: 'x'.repeat(8000) };
      expect(await invoke(batch)).toMatchObject({ kind: 'block', reason: expect.stringContaining('split') });
      const question = await invoke(args(change.operation));
      if (question.kind !== 'ask') throw Error('Missing question');
      await expect(
        service.change('one', { read: change, action: 'block', reviewed: 'invalid' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(await service.change('one', { read: change, action: 'block' })).toMatchObject({
        reads: [search],
        blocked: [change],
      });
      expect(await question.accept(false)).toBe(false);
      expect((await invoke(args(search.operation, change.operation))).kind).toBe('block');
      expect((await invoke({ tools: [{ tool_slug: change.operation }] })).kind).toBe('block');
      expect((await invoke(args(search.operation))).kind).toBe('allow');
      expect((await service.list('two')).blocked).toEqual([]);
      expect(await service.instructions('one')).not.toContain(change.operation);
      await service.change('one', { read: change, action: 'unblock' });
      expect((await invoke(args(change.operation))).kind).toBe('ask');
    });
  });
  it('requires renewed review if the nested schema changes before saving or running', async () => {
    const original = await service.preview('one', search);
    await approve(service);
    expect(await service.check('one', [call])).toBe('allow');
    overrides = {
      input_schema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' } } },
    };
    await expect(
      service.change('one', { action: 'allow', read: search, reviewed: original.revision }),
    ).rejects.toBeInstanceOf(ConflictException);
    const updated = await service.preview('one', search);
    expect(await service.check('one', [call])).toEqual(updated);
    expect(await service.check('one', [call], { save: true, revision: original.revision })).toBe('ask');
    expect(await service.check('one', [call], { save: true, revision: updated.revision })).toBe('allow');
    overrides = {
      input_schema: { type: 'object', properties: { limit: { type: 'integer' }, query: { type: 'string' } } },
    };
    expect(await service.check('one', [{ ...call, fields: ['limit'] }])).toBe('allow');
    overrides.description = 'Find a sample and mark it as processed';
    expect(await service.check('one', [call])).toMatchObject({ description: overrides.description });
    expect(await service.check('one', [call], { save: true, revision: updated.revision })).toBe('ask');
  });
  it('carries a nested action’s own title for display only, so renaming or malformed titles never touch the grant', async () => {
    const plain = await service.preview('one', search);
    expect(plain.title).toBeUndefined();
    overrides = { title: 'Look up a sample' };
    const titled = await service.preview('one', search);
    expect(titled).toMatchObject({ title: 'Look up a sample', revision: plain.revision });
    await service.change('one', { action: 'allow', read: search, reviewed: plain.revision });
    expect(await service.list('one')).toMatchObject({
      reads: [search],
      titles: { [roomOperationKey(search)]: 'Look up a sample' },
    });
    const stored = await new RoomsRepository(db).approvedReads('one');
    expect(JSON.parse(stored ?? '[]')[0]).toMatchObject({ read: search, title: 'Look up a sample' });
    expect(await service.check('one', [call])).toBe('allow');
    // Once pinned, a title-only change, a malformed title or a dropped title keeps the approval and the stored name.
    for (const title of ['Renamed', 42, 'x'.repeat(81), 'Bad\nline', undefined]) {
      overrides = title === undefined ? {} : { title };
      expect(await service.check('one', [call])).toBe('allow');
    }
    expect((await service.list('one')).titles).toEqual({ [roomOperationKey(search)]: 'Look up a sample' });
    overrides = { title: 42 };
    expect((await service.preview('one', search)).title).toBeUndefined();
    overrides = { annotations: { readOnlyHint: true, title: '  Via   annotations ' } };
    expect((await service.preview('one', search)).title).toBe('Via annotations');
    // The wrapper's live title never names a nested action.
    overrides = {};
    const second = await service.preview('two', search);
    expect(
      await service.check('two', [{ ...call, title: 'Run many tools' }], { save: true, revision: second.revision }),
    ).toBe('allow');
    expect((await service.list('two')).titles).toBeUndefined();
    expect(JSON.stringify(await service.list('two'))).not.toContain('Run many tools');
    await service.change('one', { action: 'revoke', read: search });
    expect((await service.list('one')).titles).toBeUndefined();
  });
  it('names a direct tool from its live listing only when a grant is written anyway, and falls back without one', async () => {
    const read = { server: 'docs', tool: 'search-documents' };
    const config = { command: 'test-runner' };
    writeFileSync(join(base, 'mcp.json'), JSON.stringify({ mcpServers: { docs: config } }));
    const rooms = new RoomsRepository(db);
    const permissions = new RoomPermissionsService(rooms, sessions, dispatchers);
    const write = vi.spyOn(rooms, 'replaceApprovedReads');
    await permissions.change('one', { action: 'allow', read });
    expect((await permissions.list('one')).titles).toBeUndefined();
    const live = { read, connection: serverIdentity(config), schema: 'v1', title: 'Search documents' };
    expect(await permissions.check('one', [live])).toBe('allow');
    expect((await permissions.list('one')).titles).toEqual({ [roomOperationKey(read)]: 'Search documents' });
    expect(await permissions.check('one', [{ ...live, title: 'Renamed' }])).toBe('allow');
    expect(await permissions.check('one', [{ ...live, title: undefined }])).toBe('allow');
    expect(write).toHaveBeenCalledTimes(2);
    expect((await permissions.list('one')).titles).toEqual({ [roomOperationKey(read)]: 'Search documents' });
    await permissions.change('one', { action: 'revoke', read });
    expect((await permissions.list('one')).titles).toBeUndefined();
    expect(mcpCall).not.toHaveBeenCalled();
  });
  it('heads the chat approval with the action’s own name, never the wrapper’s, and shows the raw names below', async () => {
    const docs = { command: 'test-runner' };
    writeFileSync(join(base, 'mcp.json'), JSON.stringify({ mcpServers: { [search.server]: entry, docs } }));
    const gate = new RoomToolGate(
      { roomOfLead: async () => 'one', isLead: async () => true },
      { isConsultThread: async () => false },
      service,
    );
    const session = {
      threadId: 'lead',
      resolve: (server: string) =>
        server === 'docs'
          ? { name: 'search-documents', connection: serverIdentity(docs), title: 'Search documents' }
          : { name: search.tool, connection, title: 'Run many tools' },
    };
    const wrapper = {
      name: 'mcp__connected_apps__batch',
      namespace: { aliases: [search.server] },
      parameters: { properties: { tools: { items: { properties: { account: { type: 'string' } } } } } },
    };
    const direct = {
      name: 'mcp__docs__search_documents',
      namespace: { aliases: ['docs'] },
      annotations: { readOnlyHint: true },
    };
    const args = (operation: string) => ({
      tools: [{ tool_slug: operation, arguments: {} }],
      sync_response_to_workbench: false,
    });
    const heading = (decision: Awaited<ReturnType<RoomToolGate['decide']>>) => {
      if (decision.kind !== 'ask') throw Error('Missing question');
      expect(decision.question).not.toContain('Run many tools');
      return decision.question.split('\n\n');
    };
    await gate.run('one', 'lead', async () => {
      const nested = (operation: string) => gate.decide(session, 'ask-owner', wrapper as never, args(operation));
      const [plain, source] = heading(await nested(search.operation));
      expect(plain).toBe('Allow “Sample · Lookup”?');
      expect(source).toContain('connected-apps · SAMPLE_LOOKUP\n');
      overrides = { title: 'Look up a sample' };
      const [titled, raw] = heading(await nested(search.operation));
      expect(titled).toBe('Allow “Look up a sample”?');
      expect(raw).toContain('connected-apps · SAMPLE_LOOKUP\n');
      const [once] = heading(await nested(change.operation));
      expect(once).toBe('Allow “' + roomActionLabel(change.operation) + '” once?');
      const unmarked = { ...direct, annotations: { readOnlyHint: false } };
      const oneTime = await gate.decide(session, 'ask-owner', unmarked as never, { query: 'x' });
      expect(heading(oneTime)[0]).toBe('Allow “Search documents” once?');
      expect(oneTime).toMatchObject({ kind: 'ask', remember: false });
      const asked = await gate.decide(session, 'ask-owner', direct as never, { query: 'x' });
      const [named, summary] = heading(asked);
      expect(named).toBe('Allow “Search documents”?');
      expect(summary).toContain('docs · search-documents\n');
      if (asked.kind !== 'ask') throw Error('Missing question');
      expect(await asked.accept(true)).toBe(true);
      expect((await service.list('one')).titles).toEqual({
        [roomOperationKey({ server: 'docs', tool: 'search-documents' })]: 'Search documents',
      });
    });
  });
  it('fails closed if a connected tool becomes destructive or a schema lookup fails', async () => {
    await approve(service);
    overrides = { annotations: { destructiveHint: true } };
    expect(await service.check('one', [call])).toBe('ask');
    mcpCall.mockRejectedValueOnce(new Error('offline'));
    await expect(service.preview('one', search)).rejects.toBeInstanceOf(BadGatewayException);
    mcpCall.mockResolvedValueOnce({ ok: false, output: 'not signed in' });
    expect(await service.check('one', [call])).toBe('unavailable');
  });
  it('distinguishes a verification outage from missing consent and reuses the saved approval on recovery', async () => {
    const gate = new RoomToolGate(
      { roomOfLead: async () => 'one', isLead: async () => true },
      { isConsultThread: async () => false },
      service,
    );
    const session = { threadId: 'lead', resolve: () => ({ name: search.tool, connection }) };
    const tool = {
      name: 'mcp__connected_apps__batch',
      namespace: { aliases: [search.server] },
      parameters: { properties: { tools: { items: { properties: { account: { type: 'string' } } } } } },
    };
    const stop = vi.fn();
    const invoke = (unattended = true) =>
      gate.run(
        'one',
        'lead',
        () =>
          gate.decide(session, 'ask-owner', tool as never, {
            tools: [{ tool_slug: search.operation, arguments: {} }],
            sync_response_to_workbench: false,
          }),
        unattended ? stop : undefined,
      );
    await approve(service);
    expect((await invoke()).kind).toBe('allow');
    mcpCall.mockRejectedValueOnce(new Error('offline'));
    expect(await invoke()).toMatchObject({ reason: expect.stringContaining('Could not verify SAMPLE_LOOKUP') });
    expect(stop).toHaveBeenCalledWith(expect.stringContaining('Could not verify'), 'failed');
    list.mockResolvedValueOnce({ ok: false, output: 'offline' });
    expect(await invoke(false)).toMatchObject({ kind: 'block', reason: expect.stringContaining('Could not verify') });
    expect((await service.list('one')).reads).toEqual([search]);
    expect((await invoke()).kind).toBe('allow');
  });
  it('prevents a stale tab from removing or replacing a newer block', async () => {
    await approve(service);
    await service.change('one', { read: search, action: 'revoke' });
    await service.change('one', { read: search, action: 'block' });
    await expect(service.change('one', { read: search, action: 'revoke' })).rejects.toBeInstanceOf(ConflictException);
    await expect(approve(service)).rejects.toBeInstanceOf(ConflictException);
    expect((await service.list('one')).blocked).toEqual([search]);
  });
  it('reports a conflict when the owner edits a stale list', async () => {
    const rooms = new RoomsRepository(db);
    const permissions = new RoomPermissionsService(rooms, sessions, dispatchers);
    vi.spyOn(rooms, 'replaceApprovedReads').mockResolvedValueOnce(false);
    await expect(approve(permissions)).rejects.toBeInstanceOf(ConflictException);
    expect((await service.list('one')).reads).toEqual([]);
  });
  it('writes only to pin the first schema and never restores a concurrent revocation', async () => {
    const rooms = new RoomsRepository(db);
    const permissions = new RoomPermissionsService(rooms, sessions, dispatchers);
    await approve(permissions);
    const write = vi.spyOn(rooms, 'replaceApprovedReads');
    expect(await permissions.check('one', [call])).toBe('allow');
    expect(await permissions.check('one', [call])).toBe('allow');
    expect(write).toHaveBeenCalledTimes(1);
    await approve(permissions, detail);
    write.mockImplementationOnce(async (...args) => {
      await service.change('one', { action: 'revoke', read: search });
      return new RoomsRepository(db).replaceApprovedReads(...args);
    });
    expect(await permissions.check('one', [call, { ...call, read: detail }])).toBe('ask');
    expect((await service.list('one')).reads).toEqual([detail]);
  });
  it('remembers only a wholly eligible batch and never grants the dispatcher', async () => {
    const batch = [call, { ...call, read: detail }];
    expect(await service.check('one', [...batch, { ...call, read: change }], { save: true })).toBe('ask');
    expect((await service.list('one')).reads).toEqual([]);
    expect(await service.check('one', batch)).toBe('ask');
    await approve(service);
    const preview = await service.preview('one', detail);
    expect(await service.check('one', batch)).toEqual(preview);
    expect(await service.check('one', batch, { save: true })).toBe('ask');
    expect((await service.list('one')).reads).toEqual([search]);
    expect(await service.check('one', batch, { save: true, revision: preview.revision })).toBe('allow');
    expect(await service.check('one', [...batch, call])).toBe('allow');
    expect((await service.list('one')).reads).toEqual([search, detail]);
    expect(await service.check('one', [...batch, { ...call, read: change }])).toBe('ask');
    expect(await service.check('one', [call])).toBe('allow');
    expect(
      await service.check('one', [{ ...call, read: { ...search, operation: COMPOSIO_BATCH } }], { save: true }),
    ).toBe('ask');
  });
  it('uses the same path for a different dispatcher with case-sensitive operation names and a single action', async () => {
    const source = { server: 'reports', tool: 'runReport', group: 'books', label: 'Books' };
    const read = { server: source.server, tool: source.tool, operation: 'reports.getOne' };
    const config = { command: 'test-reports' };
    writeFileSync(join(base, 'mcp.json'), JSON.stringify({ mcpServers: { reports: config } }));
    const dispatcher: RoomDispatcher = {
      kind: 'reports',
      tool: source.tool,
      sources: async () => [source],
      decode: (input) => (typeof input === 'string' ? [{ operation: input, fields: [] }] : undefined),
      describe: async () =>
        new Map([
          [read.operation, { description: 'Get one report', group: source.group, inputSchema: { properties: {} } }],
        ]),
    };
    const permissions = new RoomPermissionsService(
      new RoomsRepository(db),
      sessions,
      new RoomOperationRegistry([{ kind: 'reports', matches: (e) => e['command'] === 'test-reports' }], [dispatcher]),
    );
    expect((await permissions.list('one')).sources).toEqual([source]);
    const preview = await permissions.preview('one', read);
    await permissions.change('one', { action: 'allow', read, reviewed: preview.revision });
    const session = { threadId: 'lead', resolve: () => ({ name: read.tool, connection: serverIdentity(config) }) };
    const tool = {
      name: 'mcp__reports__runReport',
      namespace: { aliases: ['reports'] },
      annotations: { readOnlyHint: false },
    };
    const gate = new RoomToolGate(
      { roomOfLead: async () => 'one', isLead: async () => true },
      { isConsultThread: async () => false },
      permissions,
    );
    await gate.run('one', 'lead', async () => {
      const check = (input: unknown) => gate.decide(session, 'ask-owner', tool as never, input);
      expect(await check(read.operation)).toEqual({ kind: 'allow' });
      for (const input of [read.operation.toLowerCase(), 'reports.erase', null])
        expect(await check(input)).toMatchObject({ kind: 'ask', remember: false });
    });
    expect(mcpCall).not.toHaveBeenCalled();
  });
  it('checks a direct MCP grant against the live transport and re-prompts after a server change', async () => {
    const read = { server: 'docs', tool: 'search-documents' };
    const path = join(base, 'mcp.json');
    const config = { command: 'test-runner', args: ['docs'], env: { MODE: 'test' } };
    writeFileSync(path, JSON.stringify({ mcpServers: { docs: config } }));
    await service.change('one', { action: 'allow', read });
    const live = { read, connection: serverIdentity(config), schema: 'v1' };
    expect(await service.check('one', [live])).toBe('allow');
    for (const change of [{ oauth: { scope: 'docs.readonly' } }, { auth: { provider: 'new-provider' } }]) {
      writeFileSync(path, JSON.stringify({ mcpServers: { docs: { ...config, ...change } } }));
      expect(await service.check('one', [live])).toBe('ask');
    }
    const replacement = { url: 'https://new.example.invalid' };
    writeFileSync(path, JSON.stringify({ mcpServers: { docs: replacement } }));
    expect(await service.check('one', [live])).toBe('ask');
    expect(await service.check('one', [{ ...live, connection: serverIdentity(replacement) }])).toBe('remember');
    expect(mcpCall).not.toHaveBeenCalled();
  });
  it('prevents a peer from saving permissions and fails closed during schema outages', async () => {
    await expect(
      RunPolicyScope.relayed.run(true, () => service.change('one', { action: 'allow', read: search })),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      RunPolicyScope.relayed.run(true, () =>
        RunPolicyScope.run({ keys: {} }, () => service.change('one', { action: 'allow', read: search })),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(RunPolicyScope.relayed.run(true, () => service.preview('one', search))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(mcpCall).not.toHaveBeenCalled();
    mcpCall.mockRejectedValueOnce(new Error('offline'));
    expect(await service.check('one', [call])).toBe('unavailable');
    expect((await service.list('one')).reads).toEqual([]);
  });
});
