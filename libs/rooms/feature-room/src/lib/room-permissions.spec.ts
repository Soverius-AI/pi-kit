import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { roomOperationKey, type RoomOperationPreview, type RoomPermissions } from '@pi-kit/protocol';
import { RoomPermissionsStore } from '@pi-kit/rooms/data';
import { RoomPermissionsDialog } from './room-permissions';

const source = { server: 'tracker', tool: 'batch', group: 'issues', label: 'Issues' };
const read = { server: source.server, tool: source.tool, operation: 'GET_ISSUES' };
const preview = {
  operation: read.operation,
  group: source.group,
  description: 'List issues',
  fields: ['filter'],
  revision: 'a'.repeat(64),
};

describe('room tool permissions', () => {
  async function setup() {
    const status = signal<RoomPermissions>({ servers: [], sources: [source], reads: [] });
    const store = {
      panel: { status, error: signal<string | undefined>(undefined), busy: signal(false) },
      preview: signal<RoomOperationPreview | undefined>(undefined),
      review: vi.fn(async () => {
        store.preview.set(preview);
        return true;
      }),
      change: vi.fn(async () => true),
    };
    TestBed.overrideComponent(RoomPermissionsDialog, {
      set: { providers: [{ provide: RoomPermissionsStore, useValue: store }] },
    });
    const fixture = TestBed.createComponent(RoomPermissionsDialog);
    const root = fixture.nativeElement as HTMLElement;
    const find = (id: string) => root.querySelector<HTMLButtonElement>(`[data-testid=room-${id}]`);
    await fixture.whenStable();
    const select = root.querySelector('select')!;
    select.selectedIndex = 1;
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    const enter = async (value: string) => {
      const field = root.querySelector('input')!;
      field.value = value;
      field.dispatchEvent(new Event('input'));
      await fixture.whenStable();
    };
    await enter(read.operation);
    return { fixture, root, find, store, enter, status };
  }

  it('only submits the reviewed operation and its exact revision', async () => {
    const { fixture, find, store, enter } = await setup();
    find('read-review')!.click();
    await fixture.whenStable();
    expect(store.review).toHaveBeenCalledWith(read);
    expect(document.activeElement).toBe(find('operation-preview'));
    expect(find('operation-preview')?.textContent).toContain(read.operation);
    expect(find('read-approve')?.closest('footer')).toBeTruthy();
    await enter('GET_LABELS');
    expect(find('operation-preview')).toBeNull();
    expect(find('read-approve')).toBeNull();
    await enter(read.operation);
    find('read-review')!.click();
    await fixture.whenStable();
    find('read-approve')!.click();
    await fixture.whenStable();
    expect(store.change).toHaveBeenCalledExactlyOnceWith(read, 'allow', preview.revision);
  });

  it('keeps the review focused on scope and warning, with the server metadata behind details', async () => {
    const { fixture, root, find } = await setup();
    expect(root.querySelector('input')?.getAttribute('placeholder')).toBeTruthy();
    expect(root.querySelectorAll('.hint')).toHaveLength(2);
    expect(root.querySelector('h3')).toBeNull();
    find('read-review')!.click();
    await fixture.whenStable();
    const card = find('operation-preview')!;
    expect(card.querySelector('.warning')?.textContent?.trim()).toBeTruthy();
    const details = card.querySelector('details')!;
    expect(details.textContent).toContain(read.operation);
    expect(details.textContent).toContain(preview.description);
    expect(details.textContent).toContain(preview.fields[0]);
    expect(root.querySelectorAll('.hint')).toHaveLength(0);
    expect([...root.querySelectorAll('h3')].every((heading) => card.contains(heading))).toBe(true);
  });

  it('explains duplicate rules and highlights only the exact match, including its source', async () => {
    const { fixture, root, find, status } = await setup();
    const other = { ...read, server: 'other' };
    status.update((s) => ({ ...s, reads: [other], blocked: [read] }));
    await fixture.whenStable();
    const blocked = find('duplicate')!.textContent;
    expect(blocked?.trim()).toBeTruthy();
    expect(find('read-review')).toBeNull();
    expect(root.querySelector('.match')).toBe(find('blocked'));
    expect(find('blocked')?.querySelector('.rule-meta')?.textContent?.trim()).toMatch(/^Blocked · tracker/);
    expect(find('blocked')?.textContent).toContain(read.operation);
    status.update((s) => ({ ...s, reads: [read], blocked: [] }));
    await fixture.whenStable();
    expect(find('duplicate')!.textContent).not.toBe(blocked);
    expect(root.querySelector('.match')).toBe(find('approved-read'));
    expect(find('approved-read')?.querySelector('.rule-meta')?.textContent?.trim()).toMatch(/^Allowed · tracker/);
    expect(find('approved-read')?.querySelector('button')?.disabled).toBe(false);
    status.update((s) => ({ ...s, reads: [other] }));
    await fixture.whenStable();
    expect(find('duplicate')).toBeNull();
    expect(find('read-review')?.disabled).toBe(false);
  });

  it('does not offer an active approval for another app’s operation', async () => {
    const { fixture, find, store } = await setup();
    store.preview.set({ ...preview, group: 'another-app' });
    await fixture.whenStable();
    expect(find('read-approve')?.disabled ?? true).toBe(true);
    expect(find('operation-preview')?.querySelector('[role=alert]')).toBeTruthy();
    expect(find('operation-preview')?.querySelector('code')?.textContent).toContain(read.operation);
    expect(store.change).not.toHaveBeenCalled();
  });

  it('shows a readable heading and the exact identifier on the review card, preferring a safe provider title', async () => {
    const { fixture, find, store } = await setup();
    find('read-review')!.click();
    await fixture.whenStable();
    const card = () => find('operation-preview')!;
    expect(card().querySelector('h3')?.textContent?.trim()).toBe('Get issues');
    expect(card().querySelector('.review-id')?.textContent).toBe(read.operation);
    store.preview.set({ ...preview, title: '  List   the issues ' });
    await fixture.whenStable();
    expect(card().querySelector('h3')?.textContent?.trim()).toBe('List the issues');
    expect(card().querySelector('.review-id')?.textContent).toBe(read.operation);
    expect(card().querySelector('details')?.textContent).toContain(read.operation);
    store.preview.set({ ...preview, title: 'List\u0000issues' });
    await fixture.whenStable();
    expect(card().querySelector('h3')?.textContent?.trim()).toBe('Get issues');
  });

  it('names saved rules from the one matching source group and keeps every exact identifier visible', async () => {
    const { fixture, root, find, store, status } = await setup();
    const listing = { ...read, operation: 'ISSUES_LIST_OPEN' };
    const stranger = { ...read, server: 'other', operation: 'fetchIssue.byId' };
    const deletion = { ...read, operation: 'TRACKER_DELETE_ISSUE' };
    status.update((s) => ({ ...s, reads: [listing, stranger], blocked: [deletion] }));
    await fixture.whenStable();
    const rows = [...root.querySelectorAll('[data-testid=room-approved-read]')];
    expect(rows.map((row) => row.querySelector('.action-name')?.textContent)).toEqual([
      'Issues · List open',
      'Fetch issue by id',
    ]);
    expect(rows.map((row) => row.querySelector('code')?.textContent)).toEqual([listing.operation, stranger.operation]);
    expect(find('blocked')?.querySelector('.action-name')?.textContent).toBe('Tracker delete issue');
    expect(find('blocked')?.querySelector('code')?.textContent).toBe(deletion.operation);
    rows[0].querySelector('button')!.click();
    find('blocked')!.querySelector('button')!.click();
    await fixture.whenStable();
    expect(store.change).toHaveBeenNthCalledWith(1, listing, 'revoke');
    expect(store.change).toHaveBeenNthCalledWith(2, deletion, 'unblock');
  });

  it('does not guess between two sources whose groups both prefix the identifier', async () => {
    const { fixture, root, status } = await setup();
    const second = { ...source, group: 'issues-open', label: 'Open issues' };
    status.update((s) => ({ ...s, sources: [source, second], reads: [{ ...read, operation: 'ISSUES_OPEN_LIST' }] }));
    await fixture.whenStable();
    expect(root.querySelector('[data-testid=room-approved-read] .action-name')?.textContent).toBe('Issues open list');
    status.update((s) => ({ ...s, sources: [source, { ...second, tool: 'other' }] }));
    await fixture.whenStable();
    expect(root.querySelector('[data-testid=room-approved-read] .action-name')?.textContent).toBe('Issues · Open list');
  });

  it('prefers safe provider titles, rejects hostile or long ones, and keeps identifiers under duplicate titles', async () => {
    const { fixture, root, status } = await setup();
    const twin = { ...read, operation: 'GET_ISSUES_V2' };
    const hostile = { ...read, operation: 'GET_LABELS' };
    const long = { ...read, operation: 'GET_MILESTONES' };
    status.update((s) => ({
      ...s,
      reads: [read, twin, hostile, long],
      titles: {
        [roomOperationKey(read)]: ' Fetch  issues ',
        [roomOperationKey(twin)]: 'Fetch issues',
        [roomOperationKey(hostile)]: 'Fetch\u202elabels',
        [roomOperationKey(long)]: 'x'.repeat(81),
      },
    }));
    await fixture.whenStable();
    const rows = [...root.querySelectorAll('[data-testid=room-approved-read]')];
    expect(rows.map((row) => row.querySelector('.action-name')?.textContent)).toEqual([
      'Fetch issues',
      'Fetch issues',
      'Get labels',
      'Get milestones',
    ]);
    expect(rows.map((row) => row.querySelector('code')?.textContent)).toEqual([
      read.operation,
      twin.operation,
      hostile.operation,
      long.operation,
    ]);
    expect(root.querySelector('.match')).toBe(rows[0]);
  });

  it('shows an already readable identifier once, and a live label for direct operations that skip review', async () => {
    const { fixture, root, find, store, status, enter } = await setup();
    status.update((s) => ({ ...s, reads: [{ ...read, operation: 'Issues' }] }));
    await fixture.whenStable();
    expect(find('approved-read')?.querySelector('.action-name')?.textContent).toBe('Issues');
    expect(find('approved-read')?.querySelector('code')).toBeNull();
    expect(find('operation-label')).toBeNull();
    const select = root.querySelector('select')!;
    select.value = '';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(find('operation-label')).toBeNull();
    await enter('read_file');
    expect(find('operation-label')?.textContent).toBe('Read file');
    expect(root.querySelector('input')?.value).toBe('read_file');
    find('read-approve')!.click();
    await fixture.whenStable();
    expect(store.change).toHaveBeenCalledExactlyOnceWith({ server: null, tool: 'read_file' }, 'allow', undefined);
    expect(find('operation-label')).toBeNull();
  });
});
