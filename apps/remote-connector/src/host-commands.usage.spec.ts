import type { RemoteUsageFrame } from '@pi-kit/remote-protocol';
import { describe, expect, it } from 'vitest';
import { Connector } from './testing/connector';
import { FakeBackend, HeldStream } from './testing/fake-backend';

class Usage {
  static readonly finished = { type: 'RUN_FINISHED' };
  static readonly claude = { provider: 'anthropic', model: 'claude-x' };

  static turn(messageId: string | undefined, content: Record<string, unknown>): Record<string, unknown> {
    return {
      type: 'ACTIVITY_SNAPSHOT',
      messageId,
      activityType: 'pi.turn_usage',
      content: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, ...content },
    };
  }

  static frame(operationId: string, lines?: Record<string, unknown>[]): Record<string, unknown> {
    return {
      version: 1,
      type: 'usage',
      threadId: Connector.thread,
      operationId,
      ...(lines ? { status: 'measured', measurement: { lines } } : { status: 'unavailable' }),
    };
  }

  static async metered(...events: unknown[]): Promise<{ operationId: string; frames: RemoteUsageFrame[] }> {
    const connector = await Connector.start({ managed: true });
    connector.thread().backend.reply(Connector.runRoute, Connector.started(...events));
    const command = connector.prompt();
    await expect(connector.run(command, Connector.policy, true)).resolves.toEqual({ status: 'accepted' });
    await connector.usage.seen(() => true);
    await Connector.flush();
    return { operationId: command.operationId, frames: connector.usage.all };
  }
}

describe('HostCommands usage metering', () => {
  it('reports one measured frame per metered prompt, summed per provider and model', async () => {
    const connector = await Connector.start({ managed: true });
    connector
      .thread()
      .backend.reply(
        Connector.runRoute,
        Connector.started(
          Usage.turn('usage:m1', { ...Usage.claude, input: 100, output: 20, cacheRead: 5, cacheWrite: 1, cost: 0.25 }),
          { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' },
          Usage.turn('usage:m2', { ...Usage.claude, input: 200, output: 40, cost: 0.5 }),
          Usage.turn('usage:m3', { provider: 'local', model: 'llama', input: 10, output: 10 }),
          Usage.finished,
        ),
      );
    const command = connector.prompt();
    await expect(connector.run(command, Connector.policy, true)).resolves.toEqual({ status: 'accepted' });
    await connector.usage.seen(() => true);
    await Connector.flush();
    expect(connector.usage.all).toEqual([
      Usage.frame(command.operationId, [
        { ...Usage.claude, requests: 2, input: 300, output: 60, cacheRead: 5, cacheWrite: 1, cost: 0.75 },
        { provider: 'local', model: 'llama', requests: 1, input: 10, output: 10, cacheRead: 0, cacheWrite: 0 },
      ]),
    ]);
    expect(connector.backend.requests).toEqual([
      { method: 'GET', path: '/api/threads/thread-1', headers: Connector.bearer },
      {
        method: 'POST',
        path: '/api/copilotkit/agent/pi/run',
        headers: Connector.keyed,
        body: Connector.input(command.operationId, {
          messages: [{ id: command.operationId, role: 'user', content: 'run the tests' }],
          piKitRemoteTeamPolicy: Connector.policy,
        }),
      },
    ]);
  });

  it('accepts once the host took the message and reports the usage only when the run ends', async () => {
    const connector = await Connector.start({ managed: true });
    const stream = new HeldStream();
    connector.thread().backend.reply(Connector.runRoute, stream.reply);
    const command = connector.prompt();
    const result = connector.run(command, Connector.policy, true);
    await connector.backend.received(Connector.runRoute);
    stream.send({ type: 'RUN_STARTED', runId: command.operationId }, Connector.receipt(command.operationId));
    await expect(result).resolves.toEqual({ status: 'accepted' });
    stream.send(Usage.turn('usage:m1', { ...Usage.claude, input: 7 }));
    await Connector.flush();
    expect(connector.usage.all).toEqual([]);
    stream.send(Usage.finished);
    await connector.usage.seen(() => true);
    expect(connector.usage.all).toEqual([
      Usage.frame(command.operationId, [
        { ...Usage.claude, requests: 1, input: 7, output: 0, cacheRead: 0, cacheWrite: 0 },
      ]),
    ]);
  });

  it('meters an answer the same way', async () => {
    const connector = await Connector.start({ managed: true });
    connector.thread({ activity: 'waiting', dialog: Connector.dialog });
    connector.backend.reply(
      Connector.runRoute,
      Connector.started(Usage.turn('usage:m1', { ...Usage.claude, input: 3, output: 4 }), Usage.finished),
    );
    const command = connector.answer();
    await expect(connector.run(command, Connector.policy, true)).resolves.toEqual({ status: 'accepted' });
    await connector.usage.seen(() => true);
    expect(connector.usage.all).toEqual([
      Usage.frame(command.operationId, [
        { ...Usage.claude, requests: 1, input: 3, output: 4, cacheRead: 0, cacheWrite: 0 },
      ]),
    ]);
  });

  it('counts the latest usage of a message once and usage without a message id per event', async () => {
    const { operationId, frames } = await Usage.metered(
      Usage.turn('usage:m1', { ...Usage.claude, input: 10 }),
      Usage.turn('usage:m1', { ...Usage.claude, input: 100 }),
      Usage.turn(undefined, { ...Usage.claude, input: 1 }),
      Usage.turn(undefined, { ...Usage.claude, input: 1 }),
      Usage.finished,
    );
    expect(frames).toEqual([
      Usage.frame(operationId, [{ ...Usage.claude, requests: 3, input: 102, output: 0, cacheRead: 0, cacheWrite: 0 }]),
    ]);
  });

  it('measures a run that ends with RUN_ERROR after it started', async () => {
    const { operationId, frames } = await Usage.metered(Usage.turn('usage:m1', { ...Usage.claude, input: 5 }), {
      type: 'RUN_ERROR',
      message: 'provider failed',
    });
    expect(frames).toEqual([
      Usage.frame(operationId, [{ ...Usage.claude, requests: 1, input: 5, output: 0, cacheRead: 0, cacheWrite: 0 }]),
    ]);
  });

  it.each([
    { name: 'the stream ends before the run finishes', events: [Usage.turn('usage:m1', { input: 5 })] },
    { name: 'the run finishes without a usage event', events: [Usage.finished] },
    {
      name: 'the only usage event has an unexpected shape',
      events: [
        { type: 'ACTIVITY_SNAPSHOT', activityType: 'pi.turn_usage', content: { input: 'many' } },
        Usage.finished,
      ],
    },
    {
      name: 'a user message joins the run',
      events: [
        Usage.turn('usage:m1', { input: 5 }),
        { type: 'TEXT_MESSAGE_START', messageId: 'u2', role: 'user' },
        Usage.finished,
      ],
    },
  ])('reports the usage as unavailable when $name', async ({ events }) => {
    const { operationId, frames } = await Usage.metered(...events);
    expect(frames).toEqual([Usage.frame(operationId)]);
  });

  it('accepts but reports the usage as unavailable when the run starts under another run id', async () => {
    const connector = await Connector.start({ managed: true });
    connector
      .thread()
      .backend.reply(
        Connector.runRoute,
        FakeBackend.events(
          { type: 'RUN_STARTED', runId: 'another-run' },
          Usage.turn('usage:m1', { input: 5 }),
          Usage.finished,
        ),
      );
    const command = connector.prompt();
    await expect(connector.run(command, Connector.policy, true)).resolves.toEqual({ status: 'accepted' });
    await connector.usage.seen(() => true);
    expect(connector.usage.all).toEqual([Usage.frame(command.operationId)]);
  });

  it.each([
    {
      name: 'the run stream reports RUN_ERROR first',
      reply: FakeBackend.events({ type: 'RUN_ERROR', message: 'model exploded' }),
      message: 'The host could not start this operation.',
    },
    {
      name: 'the run stream ends before RUN_STARTED',
      reply: FakeBackend.events({ type: 'STATE_SNAPSHOT' }),
      message: 'The host did not start this operation.',
    },
    {
      name: 'the backend refuses the run',
      reply: FakeBackend.json({ message: 'backend detail' }, 500),
      message: 'The host rejected the command.',
    },
    {
      name: 'the backend refuses the run policy',
      reply: FakeBackend.json(Connector.policyRefusal, 403),
      message: 'Managed team policy has not been enabled on the host.',
      code: 'host.run-policy-refused',
    },
    {
      name: 'the backend forbids the run for another reason',
      reply: FakeBackend.json({ message: 'backend detail' }, 403),
      message: 'The host rejected the command.',
    },
  ])('rejects without a usage frame when $name', async ({ reply, message, code }) => {
    const connector = await Connector.start({ managed: true });
    connector.thread().backend.reply(Connector.runRoute, reply);
    await expect(connector.run(connector.prompt(), Connector.policy, true)).resolves.toEqual({
      status: 'rejected',
      message,
      code,
    });
    await Connector.flush();
    expect(connector.usage.all).toEqual([]);
  });

  it('reports nothing for a prompt the relay did not mark as metered', async () => {
    const connector = await Connector.start({ managed: true });
    connector
      .thread()
      .backend.reply(Connector.runRoute, Connector.started(Usage.turn('usage:m1', { input: 5 }), Usage.finished));
    await expect(connector.run(connector.prompt(), Connector.policy)).resolves.toEqual({ status: 'accepted' });
    await Connector.flush();
    expect(connector.usage.all).toEqual([]);
  });

  it('reports a metered prompt repeated under the same operation id once', async () => {
    const connector = await Connector.start({ managed: true });
    connector
      .thread()
      .backend.reply(Connector.runRoute, Connector.started(Usage.turn('usage:m1', { input: 5 }), Usage.finished));
    const command = connector.prompt();
    await connector.run(command, Connector.policy, true);
    await connector.run(command, Connector.policy, true);
    await connector.usage.seen(() => true);
    await Connector.flush();
    expect(connector.usage.all).toHaveLength(1);
    expect(connector.backend.sent(Connector.runRoute)).toHaveLength(1);
  });
});
