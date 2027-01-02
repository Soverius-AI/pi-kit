import { sessionFixture, serveModel, provider } from './pi-session.testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TreeService } from '../tree/tree.service';
import { PiSessionService } from './pi-session.service';
import { RunSnapshotsService } from '../snapshots/run-snapshots.service';

describe('PiSessionService.navigate', () => {
  let base: string;
  let sessions: PiSessionService;
  let id: string;

  beforeEach(async () => {
    const model = await serveModel();
    const fixture = sessionFixture();
    ({ base, sessions, id } = fixture);
    fixture.configure(
      { local: provider(model.url, 'computer-key', 'local-model') },
      { defaultProvider: 'local', defaultModel: 'local-model' },
    );
    await sessions.open(id, { cwd: base });
  });

  it('binds previews to the current branch and can walk back and forward twice', async () => {
    const tree = new TreeService(
      {} as never,
      { moving: new Set(), turnAt: RunSnapshotsService.prototype.turnAt, turnDelta: async () => undefined } as never,
      {
        openSession: async () => undefined,
        cwdOf: async () => base,
        editNativeTree: (_id: string, work: () => Promise<unknown>) => work(),
      } as never,
      sessions,
      {} as never,
      {} as never,
    );
    const move = async (direction: 'undo' | 'redo') => {
      const { revision } = await tree.history(id, { direction });
      return tree.history(id, { direction, confirm: revision });
    };
    await sessions.prompt(id, 'First');
    const stale = await tree.history(id, { direction: 'undo' });
    await sessions.prompt(id, 'Second');
    const head = sessions.leafId(id);
    await expect(tree.history(id, { direction: 'undo', confirm: stale.revision })).rejects.toThrow('turn changed');
    expect((await move('undo')).prompt).toBe('Second');
    expect((await move('undo')).prompt).toBe('First');
    expect((await move('redo')).prompt).toBe('First');
    expect((await move('redo')).prompt).toBe('Second');
    expect(sessions.leafId(id)).toBe(head);
    await move('undo');
    await sessions.prompt(id, 'New branch');
    await expect(move('redo')).rejects.toThrow('Nothing to redo');
  });
  it('reports both failures if navigation and the file rollback fail', async () => {
    const apply = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('external edits'));
    const tree = new TreeService(
      {} as never,
      {
        moving: new Set(),
        turnAt: RunSnapshotsService.prototype.turnAt,
        turnDelta: async () => ({ files: ['test.ts'], startTree: 'a', endTree: 'b', apply }),
      } as never,
      {
        openSession: async () => undefined,
        cwdOf: async () => base,
        editNativeTree: (_id: string, work: () => Promise<unknown>) => work(),
      } as never,
      sessions,
      {} as never,
      {} as never,
    );
    await sessions.prompt(id, 'First');
    vi.spyOn(sessions, 'navigate').mockRejectedValueOnce(new Error('navigation failed'));
    const { revision } = await tree.history(id, { direction: 'undo' });
    await expect(tree.history(id, { direction: 'undo', confirm: revision })).rejects.toThrow(
      /navigation failed.*rollback failed.*external edits/,
    );
    expect(apply.mock.calls.map((c) => c[0])).toEqual([true, false]);
  });

  it('answers once the leaf moved, without waiting for those who listen to the tree', async () => {
    await sessions.prompt(id, 'Begin.');
    const first = sessions.branch(id).entries.find((entry) => entry.type === 'message');
    if (!first) throw new Error('The session has no message to go back to.');
    const told: string[] = [];
    sessions.onTreeChanged((threadId) => {
      told.push(threadId);
      return new Promise<void>(() => undefined) as unknown as void;
    });
    const unpublished = await sessions.navigate(id, first.id, { publish: false });
    expect(unpublished.cancelled).toBe(false);
    expect(told).toEqual([]);
    const moved = await Promise.race([
      sessions.navigate(id, first.id),
      new Promise<'waited'>((resolve) => setTimeout(() => resolve('waited'), 2000)),
    ]);
    expect(moved).toMatchObject({ cancelled: false });
    expect(told).toEqual([id]);
  });
});
