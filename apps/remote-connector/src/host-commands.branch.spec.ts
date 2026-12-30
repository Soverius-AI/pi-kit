import { REMOTE_COMMAND_RETRY_WINDOW_MS, type RemoteCommandResult } from '@pi-kit/remote-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackendClient } from './backend-client';
import { RunAcceptance } from './run-acceptance';
import { Connector } from './testing/connector';
import { FakeBackend, type BackendReply, HeldStream } from './testing/fake-backend';
import { UsageMeter } from './usage-meter';

class Run {
  static readonly restored = { type: 'MESSAGES_SNAPSHOT', messages: [] };
  static readonly refused = { type: 'RUN_ERROR', message: 'The conversation changed.', code: 'error' };
  static readonly finished = { type: 'RUN_FINISHED', outcome: { type: 'success' } };
  static readonly aborted = { type: 'RUN_FINISHED', outcome: { type: 'cancelled' }, result: { aborted: true } };
  static readonly usage = {
    type: 'ACTIVITY_SNAPSHOT',
    messageId: 'usage:m1',
    activityType: 'pi.turn_usage',
    content: { provider: 'anthropic', model: 'claude-x', input: 7, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
  };

  /** The transcript of an edited path. It names the message that made it. */
  static branched(message: string): Record<string, unknown> {
    return { ...Run.restored, metadata: { piKitAccepted: message } };
  }

  static text(role: string): Record<string, unknown> {
    return { type: 'TEXT_MESSAGE_START', messageId: 'm1', role };
  }

  /** A start that only shows the message, as a held stream sends it by hand. */
  static shown(message: string): Record<string, unknown> {
    return {
      type: 'RUN_STARTED',
      runId: message,
      input: { messages: [{ id: message }] },
      metadata: { piKitAccepted: false },
    };
  }

  /** Starts a metered prompt on a held stream and lets its response time out. Needs fake timers. */
  static async timedOut(
    connector: Connector,
    command: ReturnType<Connector['prompt']>,
    stream: HeldStream,
  ): Promise<RemoteCommandResult> {
    const begun = vi.spyOn(UsageMeter.prototype, 'begin').mockClear();
    const sent = connector.backend.sent(Connector.runRoute).length;
    const result = connector.run(command, Connector.policy, true);
    await connector.backend.received(Connector.runRoute, sent + 1);
    stream.send(Run.shown(command.operationId));
    await vi.waitFor(() => expect(begun).toHaveBeenCalled());
    vi.advanceTimersByTime(BackendClient.commandTimeoutMs);
    return result;
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each([
  { name: 'an ordinary', meter: undefined },
  { name: 'a metered', meter: true as const },
])('HostCommands delivery of a prompt in $name run', ({ meter }) => {
  const unknown = { status: 'rejected', delivery: 'unknown' };

  /** Sends a prompt to a host whose run answers with `reply`. */
  const send = async (reply: (message: string) => BackendReply, extra: Parameters<Connector['prompt']>[0] = {}) => {
    const connector = await Connector.start({ managed: true });
    const command = connector.prompt(extra);
    connector.thread().backend.reply(Connector.runRoute, reply(command.operationId));
    return { connector, command, run: () => connector.run(command, Connector.policy, meter) };
  };

  it.each([
    { name: 'is refused after the start', events: [Run.refused] },
    { name: 'is refused after a transcript that does not name it', events: [Run.restored, Run.refused] },
    { name: 'is refused after a receipt for another message', events: [Connector.receipt('other'), Run.refused] },
    { name: 'is refused after a note of an extension', events: [Run.text('user'), Run.refused] },
    // Output says nothing about the message. Only the host does.
    { name: 'fails after output that came without a receipt', events: [Run.text('assistant'), Run.refused] },
    { name: 'is stopped before the host took it', events: [Run.aborted] },
    { name: 'is cancelled without a result', events: [{ type: 'RUN_FINISHED', outcome: { type: 'cancelled' } }] },
  ])('rejects a prompt that $name', async ({ events }) => {
    const { run } = await send(() => Connector.pending(...events));
    const result = await run();
    expect(result.status).toBe('rejected');
    expect(result).not.toHaveProperty('delivery');
  });

  // A failure after the host took the message is not a refusal.
  it.each([
    { name: 'pi names it', reply: (id: string) => Connector.pending(Connector.receipt(id), Run.refused) },
    {
      name: 'the transcript of its branch names it',
      reply: (id: string) => Connector.pending(Run.branched(id), Run.refused),
      extra: { branchFrom: 'entry-7' },
    },
    {
      name: 'the start of an agent names it',
      reply: (id: string) =>
        FakeBackend.events({ type: 'RUN_STARTED', runId: id, metadata: { piKitAccepted: id } }, Run.refused),
    },
    { name: 'the run finishes', reply: () => Connector.pending(Run.finished) },
    { name: 'a host from before receipts shows it in its start', reply: () => Connector.started(Run.refused) },
  ])('accepts a prompt when $name', async ({ reply, extra }) => {
    const { run } = await send(reply, extra);
    await expect(run()).resolves.toEqual({ status: 'accepted' });
  });

  it.each([
    { name: 'a start that only shows it', reply: () => Connector.pending() },
    { name: 'a bare start', reply: (id: string) => FakeBackend.events({ type: 'RUN_STARTED', runId: id }) },
    { name: 'output that came without a receipt', reply: () => Connector.pending(Run.usage, Run.text('assistant')) },
  ])('keeps delivery unknown when the stream ends after $name, and sends the prompt once', async ({ reply }) => {
    const { connector, run } = await send(reply);
    await expect(run()).resolves.toMatchObject(unknown);
    await expect(run()).resolves.toMatchObject(unknown);
    expect(connector.backend.sent(Connector.runRoute)).toHaveLength(1);
  });

  it('keeps the operation ID if the receipt of a saved edit exceeds the event limit', async () => {
    const { connector, run } = await send(
      (id) =>
        Connector.pending(
          {
            ...Run.branched(id),
            messages: [
              { id: 'prefix', role: 'assistant', content: 'x'.repeat(BackendClient.maxEventLength) },
              { id, role: 'user', content: 'replacement' },
            ],
          },
          Run.finished,
        ),
      { branchFrom: 'entry-7' },
    );
    await expect(run()).resolves.toMatchObject(unknown);
    await expect(run()).resolves.toMatchObject(unknown);
    expect(connector.backend.sent(Connector.runRoute)).toHaveLength(1);
  });

  it('rejects a prompt whose stream exceeds the event limit before the start', async () => {
    const oversized = { ...Run.restored, padding: 'x'.repeat(BackendClient.maxEventLength) };
    const { run } = await send(() => FakeBackend.events(oversized));
    await expect(run()).resolves.toEqual({ status: 'rejected', message: 'The host event is too large.' });
  });

  it('accepts a prompt as soon as the host names it, while the run goes on', async () => {
    const stream = new HeldStream();
    const { connector, command, run } = await send(() => stream.reply);
    const result = run();
    await connector.backend.received(Connector.runRoute);
    stream.send(Run.shown(command.operationId), Connector.receipt(command.operationId));
    await expect(result).resolves.toEqual({ status: 'accepted' });
    stream.end();
  });
});

describe('HostCommands usage of a prompt the host has yet to take', () => {
  it.each([
    { name: 'took', events: (id: string) => [Connector.receipt(id), Run.usage, Run.finished], status: 'accepted' },
    { name: 'refused', events: () => [Run.usage, Run.refused], status: 'rejected' },
  ])('measures the run of a prompt the host $name', async ({ events, status }) => {
    const connector = await Connector.start({ managed: true });
    const command = connector.prompt();
    connector.thread().backend.reply(Connector.runRoute, Connector.pending(...events(command.operationId)));
    expect((await connector.run(command, Connector.policy, true)).status).toBe(status);
    await connector.usage.seen(() => true);
    expect(connector.usage.all).toMatchObject([{ operationId: command.operationId, status: 'measured' }]);
  });
});

describe('HostCommands retry of a metered prompt whose response timed out', () => {
  const unknown = { status: 'rejected', delivery: 'unknown' };
  const refused = { status: 'rejected', message: 'The host could not start this operation.' };

  it.each([
    {
      name: 'names it',
      events: (id: string) => [Connector.receipt(id), Run.usage, Run.finished],
      settled: { status: 'accepted' },
    },
    { name: 'finishes it', events: () => [Run.usage, Run.finished], settled: { status: 'accepted' } },
    { name: 'refuses it', events: () => [Run.usage, Run.refused], settled: refused },
  ])('stays unknown until the host $name', async ({ events, settled }) => {
    const connector = await Connector.start({ managed: true });
    const stream = new HeldStream();
    connector.thread().backend.reply(Connector.runRoute, stream.reply);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const command = connector.prompt({ branchFrom: 'entry-7' });
    expect(await Run.timedOut(connector, command, stream)).toMatchObject(unknown);
    await expect(connector.run(command, Connector.policy, true)).resolves.toMatchObject(unknown);
    stream.send(...events(command.operationId));
    await connector.usage.seen(() => true);
    await expect(connector.run(command, Connector.policy, true)).resolves.toEqual(settled);
    expect(connector.backend.sent(Connector.runRoute)).toHaveLength(1);
    expect(connector.usage.all).toMatchObject([{ operationId: command.operationId, status: 'measured' }]);
  });

  // Pi shows a prompt at once and takes it after its setup, which can outlast the response.
  it('accepts an ordinary prompt the host has only shown, and a later failure of its run does not refuse it', async () => {
    const connector = await Connector.start({ managed: true });
    const stream = new HeldStream();
    connector.thread().backend.reply(Connector.runRoute, stream.reply);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const command = connector.prompt();
    expect(await Run.timedOut(connector, command, stream)).toEqual({ status: 'accepted' });
    stream.send(Run.usage, Run.refused);
    await connector.usage.seen(() => true);
    await expect(connector.run(command, Connector.policy, true)).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.sent(Connector.runRoute)).toHaveLength(1);
    expect(connector.usage.all).toMatchObject([{ operationId: command.operationId, status: 'measured' }]);
  });

  it('stays unknown when the stream ends without a decision', async () => {
    const connector = await Connector.start({ managed: true });
    const stream = new HeldStream();
    connector.thread().backend.reply(Connector.runRoute, stream.reply);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const command = connector.prompt({ branchFrom: 'entry-7' });
    await Run.timedOut(connector, command, stream);
    stream.end();
    await connector.usage.seen(() => true);
    await expect(connector.run(command, Connector.policy, true)).resolves.toMatchObject(unknown);
    expect(connector.backend.sent(Connector.runRoute)).toHaveLength(1);
  });

  it('ignores the decision on a run from an earlier replay window', async () => {
    const connector = await Connector.start({ managed: true });
    const [earlier, current] = [new HeldStream(), new HeldStream()];
    connector.thread().backend.reply(Connector.runRoute, earlier.reply, current.reply);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const command = connector.prompt({ branchFrom: 'entry-7' });
    await Run.timedOut(connector, command, earlier);
    vi.setSystemTime(Date.now() + REMOTE_COMMAND_RETRY_WINDOW_MS);
    await Run.timedOut(connector, command, current);
    earlier.send(Run.refused);
    await connector.usage.seen(() => true);
    await expect(connector.run(command, Connector.policy, true)).resolves.toMatchObject(unknown);
    current.send(Connector.receipt(command.operationId), Run.finished);
    await vi.waitFor(() => expect(connector.usage.all).toHaveLength(2));
    await expect(connector.run(command, Connector.policy, true)).resolves.toEqual({ status: 'accepted' });
  });
});

describe('HostCommands response deadline of an ordinary run', () => {
  /** Sends a prompt on a held stream, shows it unless `started` is false, and lets the response come due. */
  const overdue = async (extra: Parameters<Connector['prompt']>[0] = {}, started = true) => {
    const due = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(due.signal);
    const observed = vi.spyOn(RunAcceptance.prototype, 'observe');
    const connector = await Connector.start();
    const stream = new HeldStream();
    connector.thread().backend.reply(Connector.runRoute, stream.reply);
    const command = connector.prompt(extra);
    const result = connector.run(command);
    await connector.backend.received(Connector.runRoute);
    if (started) {
      stream.send(Run.shown(command.operationId));
      await vi.waitFor(() => expect(observed).toHaveBeenCalled());
    }
    due.abort(new DOMException('The operation timed out.', 'TimeoutError'));
    return { connector, command, result: await result };
  };

  // A folder snapshot or a compaction can keep pi from taking a prompt for longer than the response may wait.
  it('accepts a prompt the host has only shown, as it did before receipts, and sends it once', async () => {
    const { connector, command, result } = await overdue();
    expect(result).toEqual({ status: 'accepted' });
    await expect(connector.run(command)).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.sent(Connector.runRoute)).toHaveLength(1);
  });

  it('keeps the delivery of an edit unknown', async () => {
    const { connector, command, result } = await overdue({ branchFrom: 'entry-7' });
    expect(result).toMatchObject({ status: 'rejected', delivery: 'unknown' });
    await expect(connector.run(command)).resolves.toMatchObject({ status: 'rejected', delivery: 'unknown' });
    expect(connector.backend.sent(Connector.runRoute)).toHaveLength(1);
  });

  it('rejects a prompt whose run has not started', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { result } = await overdue({}, false);
    expect(result).toEqual({ status: 'rejected', message: 'The host could not perform the operation.' });
  });
});
