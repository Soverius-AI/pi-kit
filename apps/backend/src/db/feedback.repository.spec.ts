import { beforeEach, describe, expect, it } from 'vitest';
import { testDatabase } from '../testing';
import { FeedbackRepository } from './feedback.repository';

let repo: FeedbackRepository;
beforeEach(async () => {
  repo = new FeedbackRepository(await testDatabase());
});

describe('FeedbackRepository', () => {
  it('inserts a rating and updates it in place', async () => {
    expect(await repo.list('t1')).toEqual([]);
    await repo.set('t1', 'm1', 'up', 100);
    expect(await repo.list('t1')).toEqual([{ messageId: 'm1', rating: 'up', updatedAt: 100 }]);
    await repo.set('t1', 'm1', 'down', 200);
    expect(await repo.list('t1')).toEqual([{ messageId: 'm1', rating: 'down', updatedAt: 200 }]);
  });

  it('clears a rating with null, and clearing an unrated message is harmless', async () => {
    await repo.set('t1', 'm1', 'up', 100);
    await repo.set('t1', 'm1', null);
    await repo.set('t1', 'm2', null);
    expect(await repo.list('t1')).toEqual([]);
  });

  it('lists only this thread’s ratings in insertion order, even after an edit', async () => {
    await repo.set('t1', 'm2', 'down', 100);
    await repo.set('t1', 'm1', 'up', 200);
    await repo.set('t2', 'm1', 'up', 300);
    const ids = async () => (await repo.list('t1')).map((e) => e.messageId);
    expect(await ids()).toEqual(['m2', 'm1']);
    expect(await repo.list('t2')).toHaveLength(1);
    await repo.set('t1', 'm2', 'up', 400);
    expect(await ids()).toEqual(['m2', 'm1']);
  });

  it('rejects a rating the table does not know', async () => {
    await expect(repo.set('t1', 'm1', 'meh' as never)).rejects.toThrow();
  });
});
