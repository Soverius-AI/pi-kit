import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { BackendClient } from './backend-client';
import { HostOverview } from './host-overview';
import { FakeBackend } from './testing/fake-backend';

it('preserves every active and archived thread in host order and identifies distinct approvals', async () => {
  const backend = await FakeBackend.start();
  const client = new BackendClient(backend.port, FakeBackend.token);
  const overview = new HostOverview(client, true, true);
  const idle = { title: 'Recent', running: false, waiting: false };
  const threads = Array.from({ length: 137 }, (_, i) => ({ ...idle, id: String(i), waiting: i % 4 !== 0 }));
  const archived = threads.map((thread) => ({ ...thread, id: 'archived-' + thread.id, archived: true }));
  const feed = (dialog: string, updatedAt: number) =>
    FakeBackend.json([
      ...threads,
      { ...idle, id: 'pi', waiting: true, state: { dialog: { id: 'pi-dialog' } } },
      {
        ...idle,
        id: 'acp',
        waiting: true,
        updatedAt,
        harness: { kind: 'acp', agentId: 'claude-code' },
        state: { dialog: { id: dialog, method: 'select', options: ['Allow once', 'Deny once'] } },
      },
      ...archived,
    ]);
  backend.reply('GET /api/threads?archived=1', feed('first', 1), feed('first', 2), feed('second', 3));
  for (const id of ['first', 'first', 'second']) {
    const current = await overview.read(true);
    if (current.state !== 'online') throw new Error('Expected the connected host');
    expect(current.threads.map((t) => t.id)).toEqual([...threads.map((t) => t.id), 'pi', 'acp']);
    expect(current.threads.filter((t) => t.activity === 'waiting')).toHaveLength(
      threads.filter((t) => t.waiting).length + 2,
    );
    expect(current.threads.find((t) => t.id === 'acp')?.attentionId).toBe(
      createHash('sha256').update(id).digest('hex'),
    );
    expect(current.archivedThreads?.map((t) => t.id)).toEqual(archived.map((t) => t.id));
  }
});

it('marks only local engine threads, leaving Pi and pre-harness threads as they were', async () => {
  const backend = await FakeBackend.start();
  const overview = new HostOverview(new BackendClient(backend.port, FakeBackend.token), true, true);
  const idle = { title: 'Idle', running: false, waiting: false };
  backend.reply(
    'GET /api/threads?archived=1',
    FakeBackend.json([
      { ...idle, id: 'legacy' },
      { ...idle, id: 'pi', harness: { kind: 'pi' } },
      { ...idle, id: 'freehand', harness: { kind: 'acp', agentId: 'freehand' } },
      { ...idle, id: 'acp', harness: { kind: 'acp', agentId: 'codex' } },
      { ...idle, id: 'old-acp', archived: true, harness: { kind: 'acp', agentId: 'codex' } },
    ]),
  );
  const current = await overview.read(true);
  if (current.state !== 'online') throw new Error('Expected the connected host');
  expect(current.threads.map(({ id, localEngine }) => [id, localEngine])).toEqual([
    ['legacy', undefined],
    ['pi', undefined],
    ['freehand', 'acp'],
    ['acp', 'acp'],
  ]);
  expect(current.archivedThreads?.[0]?.localEngine).toBe('acp');
});
