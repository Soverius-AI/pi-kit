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

  it('knows no route outside the shared workbench', () => {
    expect(workbenchRoute('POST', '/api/internal/cloud/models')).toBeUndefined();
    expect(workbenchRoute('POST', '/api/threads/t1/compact#fragment')).toBeUndefined();
  });
});
