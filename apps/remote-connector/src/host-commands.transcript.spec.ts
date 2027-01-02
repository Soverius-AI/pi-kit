import type { RemoteCommand, RemoteCommandResult } from '@pi-kit/remote-protocol';
import { describe, expect, it } from 'vitest';
import { Connector } from './testing/connector';
import { FakeBackend } from './testing/fake-backend';

class Transcript {
  static readonly command: RemoteCommand = { type: 'transcript', threadId: Connector.thread };
  static readonly image = { type: 'image', source: { type: 'data', mimeType: 'image/png', value: 'AAAA' } };

  static rows(count: number, length: number): { id: string; role: 'user'; content: string }[] {
    return Array.from({ length: count }, (_, index) => ({
      id: `m${index}`,
      role: 'user',
      content: String.fromCharCode(97 + (index % 26)).repeat(length),
    }));
  }

  static shape(result: RemoteCommandResult): { id: string; length: number }[] {
    if (result.status !== 'transcript') throw new Error(`Expected a transcript, got ${result.status}.`);
    return result.transcript.messages.map(({ id, text }) => ({ id, length: text.length }));
  }

  static async read(messages: unknown[]): Promise<RemoteCommandResult> {
    const connector = await Connector.start();
    return connector.thread().transcript({ messages }).run(Transcript.command);
  }
}

describe('HostCommands transcript', () => {
  it('looks the thread up, hydrates through the connect endpoint without the connector key and returns text rows', async () => {
    const connector = await Connector.start({ managed: true });
    const transferOrigin = { host: '6f1c2a4e-8b7d-4c3a-9e5f-0a1b2c3d4e5f', thread: 'thread-9' };
    connector.thread({}, { transferOrigin }).transcript({
      messages: [
        { id: 'u1', role: 'user', content: 'hello' },
        { id: 'a1', role: 'assistant', content: 'hi there' },
      ],
    });
    await expect(connector.run(Transcript.command, Connector.policy)).resolves.toEqual({
      status: 'transcript',
      transcript: {
        messages: [
          { id: 'u1', role: 'user', text: 'hello' },
          { id: 'a1', role: 'assistant', text: 'hi there' },
        ],
        transferOrigin,
        interrupt: null,
        running: false,
      },
    });
    expect(connector.backend.requests).toEqual([
      { method: 'GET', path: '/api/threads/thread-1', headers: Connector.bearer },
      {
        method: 'POST',
        path: '/api/copilotkit/agent/pi/connect',
        headers: Connector.hydrated,
        body: Connector.input(expect.stringMatching(/^[0-9a-f-]{36}$/)),
      },
    ]);
  });

  it('joins text parts and leaves out images, tool calls, tool results and rows without text or id', async () => {
    const result = await Transcript.read([
      { id: 's1', role: 'system', content: 'be brief' },
      {
        id: 'u1',
        role: 'user',
        content: [{ type: 'text', text: 'look ' }, Transcript.image, { type: 'text', text: 'here' }],
      },
      { id: 'u2', role: 'user', content: [Transcript.image] },
      { id: 'a1', role: 'assistant', content: '', toolCalls: [{ id: 't1', function: { name: 'bash' } }] },
      { id: 'r1', role: 'tool', toolCallId: 't1', content: 'ok' },
      { id: 'a2', role: 'assistant', content: '   ' },
      { role: 'assistant', content: 'no id' },
      { id: 'a3', role: 'assistant', content: 'x'.repeat(400) + 'y'.repeat(1600) },
    ]);
    expect(result).toEqual({
      status: 'transcript',
      transcript: {
        messages: [
          { id: 's1', role: 'system', text: 'be brief' },
          { id: 'u1', role: 'user', text: 'look here' },
          { id: 'a3', role: 'assistant', text: 'y'.repeat(1600) },
        ],
        interrupt: null,
        running: false,
      },
    });
  });

  it.each([
    { limit: '40 messages', size: 10, count: 40, length: 10 },
    { limit: '48000 characters', size: 2000, count: 30, length: 1600 },
  ])('keeps the newest messages within $limit', async ({ size, count, length }) => {
    const result = await Transcript.read(Transcript.rows(45, size));
    expect(Transcript.shape(result)).toEqual(
      Array.from({ length: count }, (_, i) => ({ id: `m${45 - count + i}`, length })),
    );
  });

  it('cuts the oldest kept message down to what is left of the 48000 characters', async () => {
    const result = await Transcript.read([
      ...Transcript.rows(39, 2000),
      { id: 'newest', role: 'user', content: 'n'.repeat(1000) },
    ]);
    expect(Transcript.shape(result)).toEqual([
      { id: 'm9', length: 600 },
      ...Array.from({ length: 29 }, (_, index) => ({ id: `m${index + 10}`, length: 1600 })),
      { id: 'newest', length: 1000 },
    ]);
  });

  const defaultDialog = {
    id: 'dialog-1',
    method: 'confirm',
    options: [],
    question: 'The host is waiting for an answer.',
  };

  it.each([
    ['empty', { dialog: Connector.dialog }, defaultDialog],
    [
      'select',
      {
        question: 'Deploy to production?',
        dialog: { id: 'dialog-1', method: 'select' as const, options: ['yes', 'no'] },
      },
      { id: 'dialog-1', method: 'select', options: ['yes', 'no'], question: 'Deploy to production?' },
    ],
  ])('reports a waiting thread’s %s dialog as the interrupt', async (_, state, interrupt) => {
    const connector = await Connector.start();
    connector.thread({ activity: 'waiting', ...state }).transcript({ messages: [] });
    await expect(connector.run(Transcript.command)).resolves.toEqual({
      status: 'transcript',
      transcript: { messages: [], interrupt, running: false },
    });
  });

  it.each([
    [
      'running',
      { activity: 'running' as const, dialog: Connector.dialog },
      [{ id: 'a1', role: 'assistant', content: '' }],
    ],
    ['idle', { activity: 'idle' as const }, []],
  ])('shows a run ID on a %s thread as running and hides any dialog', async (_, state, messages) => {
    const connector = await Connector.start();
    connector.thread({ ...state, run: 'run-9' }).transcript({ messages });
    await expect(connector.run(Transcript.command)).resolves.toEqual({
      status: 'transcript',
      transcript: { messages: [], interrupt: null, running: true, runId: 'run-9' },
    });
  });

  it('lets the running flag of the hydration win over the thread state', async () => {
    const connector = await Connector.start();
    connector
      .thread({ activity: 'running', run: 'run-9', dialog: Connector.dialog })
      .transcript({ messages: [], running: false });
    await expect(connector.run(Transcript.command)).resolves.toMatchObject({
      transcript: { running: false, runId: 'run-9', interrupt: { id: 'dialog-1' } },
    });
  });

  it.each([
    { code: 'policy', message: 'p'.repeat(400), runProblem: 'p'.repeat(300) },
    { code: 'provider', message: 'stack trace', runProblem: 'The last run failed on the host.' },
  ])('limits the details shown for a $code error', async ({ code, message, runProblem }) => {
    const connector = await Connector.start();
    connector.thread().transcript({ messages: [], view: { runError: { code, message } } });
    await expect(connector.run(Transcript.command)).resolves.toMatchObject({ transcript: { runProblem } });
  });

  it('rejects when the connect stream reports RUN_ERROR before the hydration', async () => {
    const connector = await Connector.start();
    connector
      .thread()
      .backend.reply(Connector.connectRoute, FakeBackend.events({ type: 'RUN_ERROR', message: 'gone' }));
    await expect(connector.run(Transcript.command)).resolves.toEqual({
      status: 'rejected',
      message: 'The host could not read this transcript.',
    });
  });

  it('returns an empty transcript when the connect stream ends without a hydration', async () => {
    const connector = await Connector.start();
    connector
      .thread({ activity: 'waiting', dialog: Connector.dialog })
      .backend.reply(Connector.connectRoute, FakeBackend.events({ type: 'RUN_STARTED' }, { type: 'RUN_FINISHED' }));
    await expect(connector.run(Transcript.command)).resolves.toEqual({
      status: 'transcript',
      transcript: {
        messages: [],
        interrupt: defaultDialog,
        running: false,
      },
    });
  });
});
