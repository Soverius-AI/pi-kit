import type { RemoteFleetHost } from '@pi-kit/remote-protocol';
import { ComputerSetup } from './computer-setup';

describe('ComputerSetup', () => {
  const remote = (patch: Partial<RemoteFleetHost> = {}): RemoteFleetHost => ({
    id: '33333333-3333-4333-8333-333333333333',
    teamId: '11111111-1111-4111-8111-111111111111',
    name: 'Build server',
    connected: true,
    canControl: true,
    running: 0,
    waiting: [],
    workspace: { projects: [], canConfigure: true },
    ...patch,
  });
  const withProject = remote({ workspace: { projects: ['project'], canConfigure: true } });
  it('recognizes desktop work without granting it to the Cloud project picker', () => {
    const machine = remote({ hasWorkbenchProjects: true });
    expect(ComputerSetup.needsFinish(machine, true)).toBe(false);
    expect(ComputerSetup.needsFinish(machine, false)).toBe(true);
    expect(machine.workspace?.projects).toEqual([]);
  });

  it('suggests the mode name, numbered when the team already has it', () => {
    expect(ComputerSetup.suggestName('Server', [])).toBe('Server');
    expect(ComputerSetup.suggestName('Server', ['server'])).toBe('Server 2');
    expect(ComputerSetup.suggestName('Server', ['Server', 'Server 2', 'Desktop computer'])).toBe('Server 3');
    expect(ComputerSetup.suggestName('x'.repeat(90), []).length).toBe(74);
  });

  it('names the next computer after the one just added', () => {
    expect(ComputerSetup.nextName('Build server', ['Build server'])).toBe('Build server 2');
    expect(ComputerSetup.nextName('Build server 2', ['Build server', 'Build server 2'])).toBe('Build server 3');
    expect(ComputerSetup.nextName('Build server', [])).toBe('Build server 2');
  });

  it('tells setup codes from manual connector modes', () => {
    expect(ComputerSetup.guidedModes.map((mode) => ComputerSetup.usesSetupCode(mode))).toEqual([true, true, true]);
    expect((['connector', 'docker-manual'] as const).map((mode) => ComputerSetup.usesSetupCode(mode))).toEqual([
      false,
      false,
    ]);
  });

  it('resumes at the first step the computer still lacks', () => {
    expect(ComputerSetup.firstMissing(ComputerSetup.state(undefined, undefined))).toBe('connect');
    expect(ComputerSetup.firstMissing(ComputerSetup.state(remote({ connected: false }), true))).toBe('connect');
    expect(ComputerSetup.firstMissing(ComputerSetup.state(remote(), false))).toBe('models');
    expect(ComputerSetup.firstMissing(ComputerSetup.state(withProject, false))).toBe('models');
    expect(ComputerSetup.firstMissing(ComputerSetup.state(remote(), true))).toBe('project');
    expect(ComputerSetup.firstMissing(ComputerSetup.state(remote(), undefined))).toBe('project');
    expect(ComputerSetup.firstMissing(ComputerSetup.state(withProject, true))).toBe('start');
  });

  it('never opens Connect for a computer it has no setup code for', () => {
    const offline = ComputerSetup.state(remote({ connected: false }), undefined);
    expect(ComputerSetup.resume(ComputerSetup.state(undefined, undefined), false, 'connect')).toBe('where');
    expect(ComputerSetup.resume(ComputerSetup.state(undefined, undefined), false)).toBe('where');
    expect(ComputerSetup.resume(offline, true, 'models')).toBe('connect');
    expect(ComputerSetup.resume(ComputerSetup.state(remote(), false), true, 'connect')).toBe('models');
    expect(ComputerSetup.resume(ComputerSetup.state(withProject, true), true, 'project')).toBe('project');
    expect(ComputerSetup.resume(ComputerSetup.state(withProject, true), true)).toBe('start');
  });

  it('asks to finish setup only on a connected computer Cloud can configure', () => {
    expect(ComputerSetup.needsFinish(remote(), true)).toBe(true);
    expect(ComputerSetup.needsFinish(withProject, false)).toBe(true);
    expect(ComputerSetup.needsFinish(withProject, true)).toBe(false);
    expect(ComputerSetup.needsFinish(withProject, undefined)).toBe(false);
    expect(ComputerSetup.needsFinish(remote({ connected: false }), false)).toBe(false);
    expect(ComputerSetup.needsFinish(remote({ canControl: false }), false)).toBe(false);
    expect(ComputerSetup.needsFinish(remote({ workspace: { projects: [] } }), false)).toBe(false);
    expect(ComputerSetup.needsFinish(remote({ workspace: undefined }), false)).toBe(false);
  });

  it('derives the rail from the computer, not from where the person clicked', () => {
    const waiting = ComputerSetup.progress(ComputerSetup.state(undefined, undefined), 'connect', true);
    expect(waiting.map(({ state }) => state)).toEqual(['done', 'now', 'todo', 'todo', 'todo']);
    expect(waiting.map(({ reachable }) => reachable)).toEqual([true, true, false, false, false]);

    const fresh = ComputerSetup.progress(ComputerSetup.state(undefined, undefined), 'where', false);
    expect(fresh.map(({ state }) => state)).toEqual(['now', 'todo', 'todo', 'todo', 'todo']);
    expect(fresh[1].reachable).toBe(false);

    const connected = ComputerSetup.progress(ComputerSetup.state(withProject, false), 'project', true);
    expect(connected.map(({ state }) => state)).toEqual(['done', 'done', 'todo', 'now', 'todo']);
    expect(connected.map(({ reachable }) => reachable)).toEqual([false, false, true, true, true]);

    const ready = ComputerSetup.progress(ComputerSetup.state(withProject, true), 'start', false);
    expect(ready.map(({ state }) => state)).toEqual(['done', 'done', 'done', 'done', 'now']);
  });
});
