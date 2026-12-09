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
    connector.thread().transcript({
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
      { id: 'a3', role: 'assistant', content: 'done' },
    ]);
    expect(result).toEqual({
      status: 'transcript',
      transcript: {
        messages: [
          { id: 's1', role: 'system', text: 'be brief' },
          { id: 'u1', role: 'user', text: 'look here' },
          { id: 'a3', role: 'assistant', text: 'done' },
        ],
        interrupt: null,
        running: false,
      },
    });
  });

  it('keeps the last 1600 characters of a message', async () => {
    const result = await Transcript.read([
      { id: 'a1', role: 'assistant', content: 'x'.repeat(400) + 'y'.repeat(1600) },
    ]);
    expect(result).toMatchObject({ transcript: { messages: [{ id: 'a1', text: 'y'.repeat(1600) }] } });
  });

  it('keeps the last 40 messages', async () => {
    const result = await Transcript.read(Transcript.rows(45, 10));
    expect(Transcript.shape(result)).toEqual(
      Array.from({ length: 40 }, (_, index) => ({ id: `m${index + 5}`, length: 10 })),
    );
  });

  it('stops at 48000 characters counted from the newest message', async () => {
    const result = await Transcript.read(Transcript.rows(45, 2000));
    expect(Transcript.shape(result)).toEqual(
      Array.from({ length: 30 }, (_, index) => ({ id: `m${index + 15}`, length: 1600 })),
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

  it('reports the pending dialog of a waiting thread as the interrupt', async () => {
    const connector = await Connector.start();
    connector
      .thread({
        activity: 'waiting',
        question: 'Deploy to production?',
        dialog: { id: 'dialog-1', method: 'select', options: ['yes', 'no'] },
      })
      .transcript({ messages: [] });
    await expect(connector.run(Transcript.command)).resolves.toEqual({
      status: 'transcript',
      transcript: {
        messages: [],
        interrupt: { id: 'dialog-1', method: 'select', options: ['yes', 'no'], question: 'Deploy to production?' },
        running: false,
      },
    });
  });

  it('fills in a question and empty options for a dialog that has none', async () => {
    const connector = await Connector.start();
    connector.thread({ activity: 'waiting', dialog: Connector.dialog }).transcript({ messages: [] });
    await expect(connector.run(Transcript.command)).resolves.toMatchObject({
      transcript: {
        interrupt: { id: 'dialog-1', method: 'confirm', options: [], question: 'The host is waiting for an answer.' },
      },
    });
  });

  it('takes running and the run id from the thread state and hides the dialog while it runs', async () => {
    const connector = await Connector.start();
    connector
      .thread({ activity: 'running', run: 'run-9', dialog: Connector.dialog })
      .transcript({ messages: [{ id: 'a1', role: 'assistant', content: '' }] });
    await expect(connector.run(Transcript.command)).resolves.toEqual({
      status: 'transcript',
      transcript: { messages: [], interrupt: null, running: true, runId: 'run-9' },
    });
  });

  it('counts a thread with a run id as running even when its activity is idle', async () => {
    const connector = await Connector.start();
    connector.thread({ activity: 'idle', run: 'run-9' }).transcript({ messages: [] });
    await expect(connector.run(Transcript.command)).resolves.toMatchObject({
      transcript: { running: true, runId: 'run-9' },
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

  it('passes a policy problem on, cut to 300 characters', async () => {
    const connector = await Connector.start();
    connector.thread().transcript({ messages: [], view: { runError: { code: 'policy', message: 'p'.repeat(400) } } });
    await expect(connector.run(Transcript.command)).resolves.toMatchObject({
      transcript: { runProblem: 'p'.repeat(300) },
    });
  });

  it('replaces any other run error with a fixed text', async () => {
    const connector = await Connector.start();
    connector.thread().transcript({ messages: [], view: { runError: { code: 'provider', message: 'stack trace' } } });
    await expect(connector.run(Transcript.command)).resolves.toMatchObject({
      transcript: { runProblem: 'The last run failed on the host.' },
    });
  });

  it('passes the transfer origin of the thread on', async () => {
    const connector = await Connector.start();
    const transferOrigin = { host: '6f1c2a4e-8b7d-4c3a-9e5f-0a1b2c3d4e5f', thread: 'thread-9' };
    connector.thread({}, { transferOrigin }).transcript({ messages: [] });
    await expect(connector.run(Transcript.command)).resolves.toMatchObject({ transcript: { transferOrigin } });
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
        interrupt: { id: 'dialog-1', method: 'confirm', options: [], question: 'The host is waiting for an answer.' },
        running: false,
      },
    });
  });
});
