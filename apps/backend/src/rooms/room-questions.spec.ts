import { roomActionLabel, type RoomOperationPreview } from '@pi-kit/protocol';
import { describe, expect, it } from 'vitest';
import { ReadOnlyTools } from '../pi/read-only-tools';
import { RoomQuestions } from './room-questions';

/** The question as the room receives it: the first paragraph is the title, the rest the message (`fromDialogs`). */
const asked = (question: string | undefined) => {
  expect(question).toBeDefined();
  const [dialog] = RoomQuestions.fromDialogs([{ id: 'd1', request: { method: 'select', title: question ?? '' } }]);
  const message = dialog.message ?? '';
  const at = message.indexOf('\n\n');
  return { title: dialog.title, message, summary: message.slice(0, at), details: message.slice(at + 2) };
};

describe('RoomQuestions.approval', () => {
  const batch = {
    tools: [
      { tool_slug: 'NOTES_LIST', arguments: { query: 'is:open', max_results: 5, include_body: false } },
      { tool_slug: 'NOTES_GET', arguments: { note_id: 'FAKE' } },
      { tool_slug: 'NOTES_GET_BY_TAG', arguments: { tag: 'FAKE_TAG' } },
    ],
    current_step: 'checking',
    sync_response_to_workbench: false,
  };
  const subject = {
    server: 'apps',
    tool: 'MULTI_EXECUTE',
    operations: ['NOTES_LIST', 'NOTES_GET', 'NOTES_GET_BY_TAG'],
  };
  const preview: RoomOperationPreview = {
    operation: 'NOTES_LIST',
    group: 'notes',
    description: 'Lists notes with query and tag filtering.\n\nDetail fetches returning 404 are skipped.',
    fields: ['query', 'max_results', 'include_body', 'tag_ids'],
    revision: 'a'.repeat(64),
  };

  it('heads with the readable name, shows the source and the new operation once, counts the allowed ones and folds the rest', () => {
    const { title, summary, details } = asked(RoomQuestions.approval(subject, batch, preview));
    expect(title).toBe('Allow “Notes · List”?');
    expect(summary.split('\n')).toEqual([
      'apps · NOTES_LIST',
      'The service can’t guarantee this is read-only.',
      '“Always” lets this room repeat the action for different requests, even on a schedule.',
      '2 other actions are already allowed here.',
    ]);
    expect(details).toContain('Already allowed here\nNOTES_GET, NOTES_GET_BY_TAG\n\n');
    expect(details).toContain(`Server description (unverified)\n${preview.description}\n`);
    expect(details).toContain('Input fields · query, max_results, include_body, tag_ids');
    expect(details).toContain('Arguments\n' + JSON.stringify(batch, null, 2));
    expect(details).toContain('"tag": "FAKE_TAG"');
  });

  it('never reads a group it cannot show and counts a single other action in the singular', () => {
    const odd = asked(RoomQuestions.approval(subject, batch, { ...preview, group: 'Mail & Calendar\n' }));
    expect(odd.title).toBe('Allow “' + roomActionLabel('NOTES_LIST') + '”?');
    expect(odd.title).not.toContain('Mail');
    expect(odd.summary).not.toContain('Mail');
    const one = asked(RoomQuestions.approval({ ...subject, operations: ['NOTES_LIST', 'NOTES_GET'] }, batch, preview));
    expect(one.summary).toContain('1 other action is already allowed here.');
    expect(one.details).toContain('Already allowed here\nNOTES_GET\n\n');
  });

  it('keeps a direct read one question of its own, with saving named, and a one-time call plainly one-time', () => {
    const direct = asked(RoomQuestions.approval({ tool: 'list_items', operations: [] }, { path: 'a' }, 'remember'));
    expect(direct.title).toBe('Allow “' + roomActionLabel('list_items') + '”?');
    expect(direct.summary.split('\n')[0]).toBe('list_items');
    expect(direct.summary).toContain('“Always” lets this room repeat the action');
    expect(direct.summary).not.toContain('guarantee');
    expect(direct.summary).not.toContain('already allowed');
    expect(direct.details).toBe('Arguments\n' + JSON.stringify({ path: 'a' }, null, 2));

    const once = asked(RoomQuestions.approval(subject, batch, 'ask'));
    expect(once.title).toBe('Allow these actions once?');
    expect(once.summary.split('\n')[0]).toBe('apps · NOTES_LIST, NOTES_GET, NOTES_GET_BY_TAG');
    expect(once.summary).toContain('This time only. Nothing is saved.');
    expect(once.summary).not.toContain('Always');
    expect(once.summary).not.toContain(ReadOnlyTools.REMEMBER);
    expect(once.details).not.toContain('Already allowed');
    expect(once.message).toContain(JSON.stringify(batch, null, 2));
    const single = asked(RoomQuestions.approval({ ...subject, operations: ['NOTES_LIST'] }, batch, 'ask'));
    expect(single.title).toBe('Allow “' + roomActionLabel('NOTES_LIST') + '” once?');
    expect(single.summary.split('\n')[0]).toBe('apps · NOTES_LIST');
  });

  it('heads with the provider title of the action itself, never the wrapper’s, and keeps the raw names below', () => {
    const titled = asked(RoomQuestions.approval(subject, batch, { ...preview, title: 'List my notes' }));
    expect(titled.title).toBe('Allow “List my notes”?');
    expect(titled.summary.split('\n')[0]).toBe('apps · NOTES_LIST');
    expect(titled.details).toContain('Already allowed here\nNOTES_GET, NOTES_GET_BY_TAG\n\n');
    // The wrapper's own title never stands in for a nested action, with or without a preview.
    const wrapper = { ...subject, title: 'Run many tools' };
    expect(asked(RoomQuestions.approval(wrapper, batch, { ...preview, title: 'List my notes' })).title).toBe(
      'Allow “List my notes”?',
    );
    expect(asked(RoomQuestions.approval(wrapper, batch, preview)).title).toBe('Allow “Notes · List”?');
    const one = asked(RoomQuestions.approval({ ...wrapper, operations: ['NOTES_LIST'] }, batch, 'ask'));
    expect(one.title).toBe('Allow “' + roomActionLabel('NOTES_LIST') + '” once?');
    expect(asked(RoomQuestions.approval(wrapper, batch, 'ask')).title).toBe('Allow these actions once?');
    // A direct tool is the action, so its own title names it; an unsafe title falls back to the readable id.
    const direct = { tool: 'lookup_reports', operations: [] };
    const named = asked(RoomQuestions.approval({ ...direct, title: 'Look up reports' }, { id: 1 }, 'ask'));
    expect(named.title).toBe('Allow “Look up reports” once?');
    expect(named.summary.split('\n')[0]).toBe('lookup_reports');
    for (const title of ['Look up\nreports', 'x'.repeat(81), ' ']) {
      const unsafe = asked(RoomQuestions.approval({ ...direct, title }, { id: 1 }, 'remember'));
      expect(unsafe.title).toBe('Allow “' + roomActionLabel('lookup_reports') + '”?');
      expect(unsafe.message).not.toContain('x'.repeat(81));
    }
  });

  it('falls back to compact arguments before giving up, and never cuts a review short', () => {
    const wide = { tools: Array.from({ length: 120 }, (_, i) => ({ tool_slug: 'NOTES_GET', arguments: { id: i } })) };
    expect(JSON.stringify(wide, null, 2).length).toBeGreaterThan(8000);
    const compact = asked(RoomQuestions.approval(subject, wide, 'ask'));
    expect(compact.message).toContain('Arguments\n' + JSON.stringify(wide));
    expect(compact.message.length).toBeLessThanOrEqual(8000);
    const huge = { tools: Array.from({ length: 400 }, (_, i) => ({ tool_slug: 'NOTES_GET', arguments: { id: i } })) };
    expect(RoomQuestions.approval(subject, huge, 'ask')).toBeUndefined();
    // The source line is never cut, so too many names to show whole end the review instead.
    const many = { ...subject, operations: Array.from({ length: 20 }, (_, i) => `${'N'.repeat(150)}_${i}`) };
    expect(RoomQuestions.approval(many, {}, 'ask')).toBeUndefined();
    const longDescription = asked(
      RoomQuestions.approval(subject, batch, { ...preview, description: 'x'.repeat(5000) }),
    );
    expect(longDescription.details).toContain('x'.repeat(5000));
  });
});
