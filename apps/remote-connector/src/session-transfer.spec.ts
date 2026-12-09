import type { RemoteHostResult, RemoteTransferCommand, RemoteTransferResult } from '@pi-kit/remote-protocol';
import { describe, expect, it } from 'vitest';
import { BackendClient } from './backend-client';
import { SessionTransfer } from './session-transfer';
import { Connector } from './testing/connector';
import { FakeBackend, type BackendReply } from './testing/fake-backend';

class Transfer {
  static readonly route = 'POST /api/internal/cloud/session-transfer';
  static readonly digest = 'a'.repeat(64);
  static readonly commit = 'b'.repeat(40);
  static readonly host = '6f1c2a4e-8b7d-4c3a-9e5f-0a1b2c3d4e5f';
  static readonly unavailable = { status: 'rejected', message: 'Session transfer is unavailable on this host.' };
  static readonly source = {
    repository: Transfer.digest,
    commit: Transfer.commit,
    checkpoint: Transfer.digest,
    title: 'Fix the build',
    summary: 'Tests were failing.',
    messages: 1,
    omitted: 0,
    shortened: 0,
  };
  static readonly history = {
    source: Transfer.source,
    messages: [{ role: 'user' as const, text: 'run the tests', timestamp: 1 }],
  };
  static readonly inspect: RemoteTransferCommand = { type: 'transferInspect', threadId: Connector.thread };
  static readonly exchanges: { command: RemoteTransferCommand; result: RemoteTransferResult }[] = [
    { command: Transfer.inspect, result: { status: 'transferSource', source: Transfer.source } },
    {
      command: { type: 'transferCheckout', repository: { repository: Transfer.digest, commit: Transfer.commit } },
      result: { status: 'transferCheckout', checkout: { key: Transfer.digest, project: 'pi-kit' } },
    },
    {
      command: { type: 'transferRead', threadId: Connector.thread, checkpoint: Transfer.digest },
      result: { status: 'transferHistory', history: Transfer.history },
    },
    {
      command: {
        type: 'transferImport',
        input: {
          id: '0b9d7a52-3c1e-4f6a-8d2b-7e5c4a3f2b1d',
          checkout: Transfer.digest,
          sourceHost: Transfer.host,
          sourceThread: Connector.thread,
          history: Transfer.history,
        },
      },
      result: { status: 'transferComplete', receipt: { thread: 'thread-2', title: 'Fix the build' } },
    },
  ];

  static async execute(
    reply: BackendReply,
    command = Transfer.inspect,
  ): Promise<{ result: RemoteHostResult; backend: FakeBackend }> {
    const backend = await FakeBackend.start();
    backend.reply(Transfer.route, reply);
    const transfer = new SessionTransfer(new BackendClient(backend.port, FakeBackend.token, Connector.key));
    return { result: await transfer.execute(command), backend };
  }
}

describe('executeSessionTransfer', () => {
  it.each(Transfer.exchanges)(
    'posts $command.type with the connector key and returns $result.status',
    async ({ command, result }) => {
      const exchange = await Transfer.execute(FakeBackend.json({ ...result, internal: 'dropped' }), command);
      expect(exchange.result).toEqual(result);
      expect(exchange.backend.requests).toEqual([
        {
          method: 'POST',
          path: '/api/internal/cloud/session-transfer',
          headers: {
            ...Connector.bearer,
            'x-pi-kit-connector': Connector.key,
            'content-type': 'application/json',
          },
          body: command,
        },
      ]);
    },
  );

  it('passes the message of a conflict on', async () => {
    const { result } = await Transfer.execute(FakeBackend.json({ message: 'The checkout has local changes.' }, 409));
    expect(result).toEqual({ status: 'rejected', message: 'The checkout has local changes.' });
  });

  it.each([
    {
      name: 'a conflict with a message over 300 characters',
      reply: FakeBackend.json({ message: 'm'.repeat(301) }, 409),
    },
    { name: 'a conflict without a JSON body', reply: FakeBackend.text('Conflict', 409) },
    { name: 'a missing thread', reply: FakeBackend.json({ message: 'Thread not found.' }, 404) },
    { name: 'a refused connector key', reply: FakeBackend.json({ message: 'Forbidden.' }, 403) },
    { name: 'a server error', reply: FakeBackend.json({ message: 'backend detail' }, 500) },
    { name: 'a success with an unexpected shape', reply: FakeBackend.json({ status: 'transferSource' }) },
    { name: 'a result of another command family', reply: FakeBackend.json({ status: 'accepted' }) },
  ])('answers $name with the fixed unavailable text', async ({ reply }) => {
    expect((await Transfer.execute(reply)).result).toEqual(Transfer.unavailable);
  });

  it('answers an unreachable backend with the fixed unavailable text', async () => {
    const backend = await FakeBackend.start();
    await backend.stop();
    const transfer = new SessionTransfer(new BackendClient(backend.port, FakeBackend.token, Connector.key));
    await expect(transfer.execute(Transfer.inspect)).resolves.toEqual(Transfer.unavailable);
  });
});
