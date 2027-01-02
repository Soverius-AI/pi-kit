import { TestBed } from '@angular/core/testing';
import * as sdk from '../generated/sdk.gen';
import {
  ApiClient,
  BackendService,
  type ApiResult,
  type TypedClient,
  type BackendFetch,
  coordinationGet,
  createTypedClient,
  fakeBackend,
  problemText,
  threadsCreate,
  threadsList,
  threadsSeen,
  unwrap,
  worktreeMerge,
} from '../index';

// This function is type-checked but never executed: invalid requests must fail
// compilation without issuing a request or producing an unhandled rejection.
function invalidRequests(client: ReturnType<typeof createTypedClient>): void {
  // @ts-expect-error id is required
  void coordinationGet({ client });
  // @ts-expect-error the path parameter is id, not threadId
  void coordinationGet({ client, path: { threadId: 't1' } });
  // @ts-expect-error workspaceId is not a query parameter
  void threadsList({ client, query: { workspaceId: '/p' } });
  // @ts-expect-error archived accepts only the documented flags
  void threadsList({ client, query: { archived: 'yes' } });
  // @ts-expect-error cwd is required
  void threadsCreate({ client, body: {} });
  // @ts-expect-error folder is not a request field
  void threadsCreate({ client, body: { folder: '/p' } });
  // @ts-expect-error merge mode is merge or pr
  void worktreeMerge({ client, path: { id: 't1' }, body: { mode: 'squash' } });
  // @ts-expect-error seen takes no request body
  void threadsSeen({ client, path: { id: 't1' }, body: { seen: true } });
}
void invalidRequests;

describe('the generated SDK', () => {
  const THREAD = 'thr 1/x';
  const CWD = '/Users/me/my proj';
  const T = '/api/threads/thr%201%2Fx';
  const W = '/api/workspaces/%2FUsers%2Fme%2Fmy%20proj';
  const thread = { path: { id: THREAD } };
  const workspace = { path: { id: CWD } };
  const id = { path: { id: 't1' } };
  const target = { kind: 'steer', index: 0, text: 'work' } as const;

  // Keep the expected URL independent of the generated operation.
  type Operation = (options: never) => Promise<ApiResult<unknown>>;
  function route<F extends Operation>(
    method: string,
    path: string,
    operation: F,
    options: NonNullable<Parameters<F>[0]>,
  ) {
    const input: { body?: unknown } = options;
    return {
      method,
      path,
      body: input.body,
      send: (client: TypedClient, signal: AbortSignal) => operation({ ...input, client, signal } as Parameters<F>[0]),
    };
  }

  it.each([
    route('GET', '/api/pi-settings?cwd=%2Fwork%2Fmy%20proj', sdk.settingsOverview, { query: { cwd: '/work/my proj' } }),
    route('PATCH', '/api/pi-settings?cwd=%2Fp', sdk.settingsPatch, {
      query: { cwd: '/p' },
      body: { autoCompaction: false },
    }),
    route('PUT', '/api/pi-keybindings', sdk.settingsSaveKeybindings, {
      body: { overrides: { 'app.session.new': ['ctrl+n'] } },
    }),
    route('GET', '/api/resources', sdk.settingsListResources, { query: { cwd: undefined } }),
    route('POST', '/api/setup/scratch', sdk.setupScratch, {}),
    route('POST', '/api/mcp/reload?thread=t1', sdk.mcpReload, { query: { thread: 't1' } }),
    route('POST', '/api/mcp/servers/docs%2Fx/enabled?thread=t1', sdk.mcpEnabled, {
      path: { name: 'docs/x' },
      query: { thread: 't1' },
      body: { enabled: false },
    }),

    route('PUT', `${T}/feedback`, sdk.threadsPutFeedback, { ...thread, body: { messageId: 'm1', rating: 'up' } }),
    route('GET', '/api/workspaces/%2FUsers%2Fme%2Fmy%20proj/files?q=a%20b%26c', sdk.sessionWorkspaceFiles, {
      ...workspace,
      query: { q: 'a b&c' },
    }),
    route('POST', `${T}/queue/promote`, sdk.queuePromote, { ...thread, body: target }),
    route('GET', `${W}/tree?dir=`, sdk.sessionWorkspaceTree, { ...workspace, query: { dir: '', ignored: undefined } }),
    route('GET', `${W}/files?q=a%20b&limit=100`, sdk.sessionWorkspaceFiles, {
      ...workspace,
      query: { q: 'a b', limit: 100 },
    }),
    route('POST', `${W}/terminal/input`, sdk.terminalInput, { ...workspace, body: { data: 'ls\r' } }),
    route('DELETE', `${W}/terminal`, sdk.terminalKill, workspace),
    route('GET', `${T}/changes/src%2Fa%20b%2Fc.ts?source=thread`, sdk.changesFile, {
      path: { id: THREAD, file: 'src/a b/c.ts' },
      query: { source: 'thread' },
    }),

    route('DELETE', '/api/threads/t1', sdk.threadsRemove, { ...id, query: { worktree: undefined } }),
    route('POST', '/api/threads/t1/clone', sdk.threadsClone, { ...id, body: {} }),

    route('DELETE', '/api/threads/t1?worktree=force', sdk.threadsRemove, { ...id, query: { worktree: 'force' } }),
    route('PUT', '/api/redaction', sdk.secretsSaveRedaction, { body: { patterns: [], offFor: ['/p'] } }),
    route('PATCH', '/api/pi-settings', sdk.settingsPatch, { query: {}, body: { enabledModels: null } }),
    route('POST', '/api/attendant/suggestions/7/accept', sdk.attendantAccept, { path: { id: 7 } }),
  ])('$method $path (%#)', async ({ method, path, body, send }) => {
    const backend = fakeBackend();
    const fetch = vi.fn(backend.fetch);
    TestBed.configureTestingModule({ providers: [{ provide: BackendService, useValue: { fetch } }] });
    const { client } = TestBed.inject(ApiClient);
    const controller = new AbortController();
    const answer = { id: 'a', items: [1] };
    backend.reply(answer, method === 'POST' ? 201 : 200);
    await expect(unwrap(send(client, controller.signal))).resolves.toEqual(answer);
    expect(backend.calls).toMatchObject([{ method, path }]);
    expect(backend.calls[0].body).toStrictEqual(body);
    if (body !== undefined) expect(backend.calls[0].headers.get('content-type')).toContain('application/json');
    const signal = fetch.mock.calls[0][1]?.signal;
    expect(signal?.aborted).toBe(false);
    controller.abort();
    expect(signal?.aborted).toBe(true);
  });

  it('keeps the connector token out of the URL and sends it only once', async () => {
    const { client, calls } = fakeBackend();
    const body = { id: 'linear', scope: 'user', token: 'lin_api_made_up' } as const;
    await unwrap(sdk.connectorsConnect({ client, query: { thread: 't1' }, body }));
    expect(calls).toMatchObject([{ method: 'POST', path: '/api/connectors/connect?thread=t1', body }]);
  });

  it('distinguishes an empty 200 response from a 204', async () => {
    const { client, calls, reply } = fakeBackend();
    reply(new Response(null, { status: 200, headers: { 'Content-Length': '0' } }));
    expect(await unwrap(sdk.usageGet({ client, path: { id: 'open router' } }))).toBeNull();
    expect(await unwrap(sdk.sessionAbortBash({ client, ...thread }))).toBeUndefined();
    expect(calls).toMatchObject([
      { method: 'GET', path: '/api/providers/open%20router/usage' },
      { method: 'POST', path: `${T}/abort-bash` },
    ]);
  });

  it('types responses from the contract', async () => {
    const backend = fakeBackend();
    backend.reply([{ id: 't1', title: 'A thread' }]);
    const threads = await unwrap(threadsList({ client: backend.client }));
    expect(threads[0].title satisfies string | null).toBe('A thread');
    // @ts-expect-error the title is title, not name
    void threads[0].name;
  });

  it('preserves HTTP and network error messages', async () => {
    const backend = fakeBackend();
    backend.fail(409, 'Stop the run first.');
    await expect(unwrap(sdk.sessionCompact({ client: backend.client, ...thread, body: {} }))).rejects.toThrow(
      new Error('Stop the run first.'),
    );
    backend.fail(400, ['cwd: missing', 'mode: invalid']);
    await expect(unwrap(threadsCreate({ client: backend.client, body: { cwd: '' } }))).rejects.toThrow(
      'cwd: missing, mode: invalid',
    );
    await expect(
      unwrap(Promise.resolve({ response: new Response(null, { status: 503, statusText: 'Unavailable' }) })),
    ).rejects.toThrow('503 Unavailable');
    backend.reply({}, 502);
    await expect(unwrap(threadsList({ client: backend.client }))).rejects.toThrow(/^502/);
    expect(problemText('offline')).toBe('offline');
    expect(problemText(null)).toBe('The backend could not be reached.');
    const client = createTypedClient(async () => {
      throw new Error('Connection refused');
    });
    await expect(unwrap(threadsList({ client }))).rejects.toThrow('Connection refused');
    expect(problemText(undefined, new Response(null, { status: 502, statusText: 'Bad Gateway' }))).toBe(
      '502 Bad Gateway',
    );
  });

  it('reads shell output and rejects a failed stream before parsing it', async () => {
    const { client, apiClient, reply, calls, fail } = fakeBackend();
    const body = { command: 'ls', excludeFromContext: true };
    reply(new Response('{"running":false}\n'));
    const line = vi.fn();
    await apiClient.stream(sdk.sessionBash({ client, ...thread, body, parseAs: 'stream' }), line);
    expect(line).toHaveBeenCalledWith({ running: false });
    expect(calls[0]).toMatchObject({ method: 'POST', path: `${T}/bash`, body });
    fail(409, 'Stop the run first.');
    await expect(apiClient.stream(sdk.updateEvents({ client, parseAs: 'stream' }), line)).rejects.toThrow(
      'Stop the run first.',
    );
  });

  it('sends WAV and PCM as raw bytes, including a view with a nonzero byte offset', async () => {
    const backend = fakeBackend();
    const bytes = new Uint8Array([99, 1, 2, 3, 98]).subarray(1, 4);
    await unwrap(
      sdk.transcribeRecording({
        client: backend.client,
        body: new Blob([bytes], { type: 'audio/wav' }),
        query: { language: undefined },
        signal: undefined,
      }),
    );
    await unwrap(
      sdk.transcribeChunk({
        client: backend.client,
        path: { id: 'live 1/x' },
        body: new Blob([bytes], { type: 'application/octet-stream' }),
      }),
    );
    expect(backend.calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/transcribe',
      body: new Uint8Array([1, 2, 3]),
    });
    expect(backend.calls[0].headers.get('content-type')).toBe('audio/wav');
    expect(backend.calls[1]).toMatchObject({
      method: 'POST',
      path: '/api/transcribe/live/live%201%2Fx/chunk',
      body: new Uint8Array([1, 2, 3]),
    });
    expect(backend.calls[1].headers.get('content-type')).toBe('application/octet-stream');
  });

  it('parses split SSE frames and encodes the stream id', async () => {
    const fetch = vi.fn<BackendFetch>();
    fetch.mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode('data: {"type":"partial","text":"hel'));
            controller.enqueue(encoder.encode('lo","pending":"","receivedSeconds":1}\n\n'));
            controller.close();
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      ),
    );
    const onEvent = vi.fn();
    const abort = new AbortController();
    const { stream } = await sdk.transcribeEvents({
      client: createTypedClient(fetch),
      path: { id: 'live 1/x' },
      signal: abort.signal,
      sseMaxRetryAttempts: 1,
    });
    for await (const event of stream) onEvent(event);
    expect(fetch).toHaveBeenCalledWith(
      '/api/transcribe/live/live%201%2Fx/events',
      expect.objectContaining({ method: 'GET', signal: expect.any(AbortSignal) }),
    );
    expect(onEvent).toHaveBeenCalledWith({ type: 'partial', text: 'hello', pending: '', receivedSeconds: 1 });
  });
});
