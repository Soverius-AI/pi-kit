import type { Message } from '@ag-ui/client';
import { nativeMessages } from '../threads/branched-history';
import { latestBranchEntry, siblingTurns, SessionTreeSchema } from '@pi-kit/protocol';
import { describe, expect, it } from 'vitest';
import { buildHistoryOutline } from './history-outline';

type UserContent = Extract<Message, { role: 'user' }>['content'];

const user = (id: string, content: UserContent = id, subagentRunId?: string): Message => ({
  id,
  role: 'user',
  content,
  ...(subagentRunId ? { subagentRunId } : {}),
});

const assistant = (id: string, tools: string[] = [], subagentRunId?: string): Message => ({
  id,
  role: 'assistant',
  content: 'answer',
  toolCalls: tools.map((name, i) => ({
    id: `${id}-${i}`,
    type: 'function',
    function: { name, arguments: '{"path":"secret.txt"}' },
  })),
  ...(subagentRunId ? { subagentRunId } : {}),
});

const previewOf = (content: UserContent) => buildHistoryOutline([user('u1', content)]).rows[1].preview;
const subOf = (...messages: Message[]) => buildHistoryOutline([user('u1'), ...messages]).rows[1].sub;

describe('buildHistoryOutline', () => {
  it('keeps Pi creation order across lane switches when the ids sort backwards', () => {
    const turn = (id: string, timestamp: string) =>
      nativeMessages([{ id, timestamp, type: 'message', message: { role: 'user', content: id } }]);
    const first = turn('z', '2026-03-01T10:00:00Z');
    const second = turn('a', '2026-03-01T10:01:00Z');
    for (const [active, other] of [
      [first, second],
      [second, first],
    ]) {
      const { rows } = buildHistoryOutline(active, [other], 'revision');
      expect(
        siblingTurns(rows)
          .get('z')
          ?.siblings.map((row) => row.id),
      ).toEqual(['z', 'a']);
      expect(latestBranchEntry(rows, rows[0]).id).toBe('a');
    }
  });

  it('returns only the root row for an empty thread', () => {
    const tree = buildHistoryOutline([]);
    expect(tree).toMatchObject({ leafId: null, leafRowId: 'root', lanes: 1, turns: 0, forks: 0, readOnly: true });
    expect(tree.rows).toHaveLength(1);
    expect(tree.rows[0]).toMatchObject({
      id: 'root',
      kind: 'root',
      parentId: null,
      isLeaf: true,
      up: false,
      down: false,
      childCount: 0,
    });
  });

  it('draws one straight lane with the user message ids and no navigation targets', () => {
    const tree = buildHistoryOutline([user('u1'), assistant('a1'), user('u2'), assistant('a2')]);
    expect(tree.rows.map((r) => [r.id, r.parentId, r.kind, r.number, r.turn, r.isLeaf])).toEqual([
      ['root', null, 'root', '', null, false],
      ['u1', 'root', 'turn', '1', 1, false],
      ['u2', 'u1', 'turn', '2', 2, true],
    ]);
    expect(tree.rows.every((r) => r.endId === null && r.lane === 0 && r.forks.length === 0)).toBe(true);
    expect(tree).toMatchObject({ leafRowId: 'u2', turns: 2, forks: 0 });
    expect(SessionTreeSchema.parse(tree)).toEqual(tree);
  });

  it('moves the root id out of the way of a message id', () => {
    const tree = buildHistoryOutline([user('root'), user('root_')]);
    expect(tree.rows.map((r) => [r.id, r.parentId])).toEqual([
      ['root__', null],
      ['root', 'root__'],
      ['root_', 'root'],
    ]);
  });

  it('previews strings and text blocks on one line, cut at 80 characters', () => {
    expect(previewOf('  fix\n\n the   bug ')).toBe('fix the bug');
    expect(
      previewOf([
        { type: 'text', text: 'look at' },
        { type: 'text', text: 'this' },
      ]),
    ).toBe('look at this');
    expect(previewOf('x'.repeat(80))).toBe('x'.repeat(80));
    expect(previewOf('x'.repeat(81))).toBe(`${'x'.repeat(80)}…`);
    expect(previewOf([])).toBe('(image)');
  });

  it('folds tool names into the turn without arguments, consecutive repeats once', () => {
    expect(subOf(assistant('a1', ['read', 'read']), assistant('a2', ['read', 'bash', 'read']))).toEqual([
      { name: 'read' },
      { name: 'bash' },
      { name: 'read' },
    ]);
  });

  it('keeps at most eight tool calls', () => {
    const names = Array.from({ length: 10 }, (_, i) => `tool${i}`);
    expect(subOf(assistant('a1', names)).map((s) => s.name)).toEqual(names.slice(0, 8));
  });

  it('keeps further assistant messages in the same turn instead of inventing a prompt', () => {
    const tree = buildHistoryOutline([user('u1'), assistant('a1', ['read']), assistant('a2', ['bash'])]);
    expect(tree.turns).toBe(1);
    expect(tree.rows[1].sub).toEqual([{ name: 'read' }, { name: 'bash' }]);
  });

  it('ignores subagent messages, other roles and work before the first prompt', () => {
    const tree = buildHistoryOutline([
      { id: 's1', role: 'system', content: 'system' },
      assistant('a0', ['early']),
      user('u1'),
      user('sub-user', 'delegated', 'run-1'),
      assistant('sub-assistant', ['grep'], 'run-1'),
      { id: 't1', role: 'tool', toolCallId: 'x', content: 'output' },
      assistant('a1', ['read']),
    ]);
    expect(tree.rows.map((r) => [r.id, r.sub])).toEqual([
      ['root', []],
      ['u1', [{ name: 'read' }]],
    ]);
  });
});
