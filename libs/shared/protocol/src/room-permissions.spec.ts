import { describe, expect, it } from 'vitest';
import { RoomPermissionChangeSchema, roomActionLabel, roomActionTitle } from './room-permissions';

describe('Room action names', () => {
  it('derives readable labels from identifiers without inventing acronyms or dropping unverified prefixes', () => {
    expect(roomActionLabel('MAIL_FETCH_ITEMS', 'mail')).toBe('Mail · Fetch items');
    expect(roomActionLabel('MAIL_FETCH_ITEMS')).toBe('Mail fetch items');
    expect(roomActionLabel('MAIL_FETCH_ITEMS', 'chat')).toBe('Mail fetch items');
    expect(roomActionLabel('MAIL_FETCH_ITEM_BY_ID', 'mail')).toBe('Mail · Fetch item by id');
    expect(roomActionLabel('MAILBOX_FETCH', 'mail')).toBe('Mailbox fetch');
    expect(roomActionLabel('MAIL', 'mail')).toBe('Mail');
    expect(roomActionLabel('TEAMCALENDAR_LIST_EVENTS', 'team-calendar')).toBe('Team calendar · List events');
    expect(roomActionLabel('team-calendar.listEvents', 'team_calendar')).toBe('Team calendar · List events');
    expect(roomActionLabel('fetchHTTPResponse')).toBe('Fetch http response');
    expect(roomActionLabel('read_file')).toBe('Read file');
    expect(roomActionLabel('___')).toBe('___');
    expect(roomActionLabel('MAIL_FETCH_ITEMS', 'mail', '  Fetch   the items ')).toBe('Fetch the items');
    expect(roomActionLabel('MAIL_FETCH_ITEMS', 'mail', 'Fetch\u202eitems')).toBe('Mail · Fetch items');
    expect(roomActionLabel('MAIL_FETCH_ITEMS', 'mail', 'Fetch\nitems')).toBe('Mail · Fetch items');
    expect(roomActionLabel('MAIL_FETCH_ITEMS', 'mail', 'x'.repeat(81))).toBe('Mail · Fetch items');
    expect(roomActionLabel('MAIL_FETCH_ITEMS', 'mail', '   ')).toBe('Mail · Fetch items');
  });

  it('uses the first safe title and formats a title that simply repeats the identifier', () => {
    expect(roomActionTitle({}, ' ', 'Bad\u2028name', 'Read   records', 'Later')).toBe('Read records');
    expect(roomActionLabel('read_records', undefined, 'read_records')).toBe('Read records');
  });

  it('rejects presentation metadata in a permission change or an operation identity', () => {
    const read = { server: 'catalog', tool: 'get_records' };
    const action = 'allow';
    expect(RoomPermissionChangeSchema.safeParse({ action, read }).success).toBe(true);
    expect(RoomPermissionChangeSchema.safeParse({ action, read, title: 'Search' }).success).toBe(false);
    expect(RoomPermissionChangeSchema.safeParse({ action, read: { ...read, title: 'Search' } }).success).toBe(false);
  });
});
