import { describe, expect, it } from 'vitest';
import { workbenchRoute } from './cloud-workbench';

describe('workbenchRoute', () => {
  it('marks a run and every write that asks a model as carrying the run policy', () => {
    expect(workbenchRoute('POST', '/api/copilotkit/agent/pi/run')).toEqual({
      readOnly: false,
      run: true,
      policy: true,
    });
    expect(workbenchRoute('POST', '/api/threads/t1/compact', {})).toEqual({
      readOnly: false,
      run: false,
      policy: true,
    });
    expect(workbenchRoute('POST', '/api/threads/t1/navigate', { targetId: 'e1', summarize: true })).toEqual({
      readOnly: false,
      run: false,
      policy: true,
    });
  });

  it('leaves reads and the writes that ask no model without a policy', () => {
    expect(workbenchRoute('POST', '/api/copilotkit/agent/pi/connect')).toEqual({
      readOnly: true,
      run: false,
      policy: false,
    });
    expect(workbenchRoute('GET', '/api/threads/t1/tree')).toEqual({ readOnly: true, run: false, policy: false });
    for (const path of ['/api/copilotkit/agent/pi/stop/t1', '/api/threads/t1/seen', '/api/threads/t1/queue/clear'])
      expect(workbenchRoute('POST', path)).toEqual({ readOnly: false, run: false, policy: false });
    expect(workbenchRoute('PATCH', '/api/threads/t1/model')).toEqual({ readOnly: false, run: false, policy: false });
    expect(workbenchRoute('PATCH', '/api/threads/t1', { title: 'Renamed' })).toEqual({
      readOnly: false,
      run: false,
      policy: false,
    });
  });

  it('opens the background agent list and transcripts without granting control over agents', () => {
    const list = '/api/threads/t1/agents';
    const read = { readOnly: true, run: false, policy: false };
    expect(workbenchRoute('GET', list)).toEqual(read);
    expect(workbenchRoute('POST', '/api/copilotkit/agent/pi-bg/connect')).toEqual(read);
    expect(workbenchRoute('POST', '/api/copilotkit/agent/pi-bg/run')).toBeUndefined();
    expect(workbenchRoute('DELETE', list + '/a1')).toBeUndefined();
    for (const action of ['message', 'answer', 'resume', 'stop'])
      expect(workbenchRoute('POST', list + '/a1/' + action)).toBeUndefined();
  });

  it('permits encoded folder and diff reads without opening other routes or file mutations', () => {
    const dir = encodeURIComponent('/Users/Me/My project');
    for (const route of ['files', 'preview', 'tree', 'status', 'git', 'watch']) {
      const path = `/api/workspaces/${dir}/${route}?dir=src%2Flib`;
      expect(workbenchRoute('GET', path)?.readOnly).toBe(true);
      expect(workbenchRoute('POST', path)).toBeUndefined();
    }
    const change = '/api/threads/t1/changes/';
    expect(workbenchRoute('GET', change + 'src%2Ffile%20name.ts?source=git')?.readOnly).toBe(true);
    for (const param of ['..%2Fsecret', '%2Fetc%2Fpasswd', '%2e%2E', '%252e%252e%252fsecret', '%GG']) {
      expect(workbenchRoute('GET', change + param)).toBeUndefined();
    }
    expect(workbenchRoute('GET', `/api/workspaces/${dir}/terminal/stream`)).toBeUndefined();
  });

  it('requires exact confirmation of a session deletion and cannot remove a working directory', () => {
    const path = '/api/threads/t1';
    const command = { confirm: 't1' };
    expect(workbenchRoute('DELETE', path, command)).toEqual({ readOnly: false, run: false, policy: false });
    expect(workbenchRoute('DELETE', path)).toBeUndefined();
    expect(workbenchRoute('DELETE', path, { confirm: 'other' })).toBeUndefined();
    expect(workbenchRoute('DELETE', path + '?worktree=force', command)).toBeUndefined();
    expect(workbenchRoute('DELETE', path, { ...command, worktree: 'remove' })).toBeUndefined();
  });

  it('limits Cloud Rooms to explicit operations on the enrolled host', () => {
    const room = '/api/rooms/8a474c1d-39d5-48a5-b80e-31185c6f90df';
    for (const route of [
      '/api/rooms/directory',
      room + '/permissions',
      room,
      room + '/events?after=2',
      room + '/runs',
      room + '/assistant',
      room + '/protection',
    ]) {
      expect(workbenchRoute('GET', route)).toMatchObject({ room: true, readOnly: true, policy: false });
    }
    const create = { title: 'Review', summary: '' };
    expect(workbenchRoute('POST', room + '/permissions/preview')).toMatchObject({
      room: true,
      readOnly: false,
      policy: true,
    });
    expect(workbenchRoute('GET', room + '/permissions/preview')).toBeUndefined();
    expect(workbenchRoute('PUT', room + '/permissions')).toMatchObject({ room: true, readOnly: false, policy: true });
    expect(workbenchRoute('POST', '/api/rooms', create)).toMatchObject({ room: true, readOnly: false });
    expect(workbenchRoute('POST', '/api/rooms', { ...create, projectFolder: '/tmp' })).toBeUndefined();
    expect(workbenchRoute('POST', '/api/rooms', { ...create, threadId: 't1' })).toBeDefined();
    for (const path of [
      '/api/rooms/agents',
      '/api/rooms/hosts',
      room + '/phone',
      room + '/channels/telegram',
      room + '/%65vents',
      room + '/events/other',
    ]) {
      expect(workbenchRoute('GET', path)).toBeUndefined();
    }
    for (const path of ['/api/rooms/a2a/push', room + '/assistant/folders', room + '/channels/slack/connect']) {
      expect(workbenchRoute('POST', path, {})).toBeUndefined();
    }
    const approve = room + '/tasks/6d81af00-2ab8-41e7-a2d5-95853ec8a223/approve';
    expect(workbenchRoute('POST', approve, { environmentId: 'peer' })).toBeUndefined();
    for (const path of [room + '/messages', room + '/lead/answer', room + '/archive', approve]) {
      expect(workbenchRoute('POST', path, {})).toEqual({ room: true, readOnly: false, run: false, policy: true });
    }
  });

  it('knows no route outside the shared workbench', () => {
    expect(workbenchRoute('POST', '/api/internal/cloud/models')).toBeUndefined();
    expect(workbenchRoute('POST', '/api/threads/t1/compact#fragment')).toBeUndefined();
  });
});
