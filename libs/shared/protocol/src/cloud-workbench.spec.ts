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

  it('knows no route outside the shared workbench', () => {
    expect(workbenchRoute('POST', '/api/internal/cloud/models')).toBeUndefined();
    expect(workbenchRoute('POST', '/api/threads/t1/compact#fragment')).toBeUndefined();
  });
});
