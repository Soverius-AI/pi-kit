import type { RunAgentInput } from '@ag-ui/client';
import { branchRequest } from '../branch';
import { acpProviderRegistry, threadEnginePresets, type ThreadHarness } from '@pi-kit/protocol';
import { describe, expect, it, vi } from 'vitest';
import type { ThreadStatusService } from '../../threads/thread-status.service';
import {
  createEngineRegistry,
  EngineRegistry,
  type EngineProvider,
  type EngineState,
  PiKitEngine,
} from './engine-registry';

function fake(kind: EngineProvider['kind']): EngineProvider {
  return {
    kind,
    historySource: kind === 'pi' ? 'pi-session' : 'events',
    prepare: vi.fn(),
    state: vi.fn(() => ({ dialogs: [] })),
    stop: vi.fn(),
    release: vi.fn(),
    close: vi.fn(),
  };
}

describe('EngineRegistry', () => {
  it('uses the exact native Pi target and only defaults to portable when there is no override', () => {
    const intent = { turnId: 'u2', cut: 'before', expectedRevision: 'r1' } as const;
    const input = () =>
      ({
        messages: [{ role: 'user', id: 'new', content: 'edited' }],
        forwardedProps: { piKitBranch: intent },
      }) as RunAgentInput;
    const pi = new PiKitEngine({} as never);
    const request = input();
    expect(branchRequest(request)).toMatchObject({ intent });
    const cut = { ...intent, threadId: 't1' };
    const branch = pi.nativeBranch(cut);
    expect(branch).toEqual({ kind: 'native', targetId: 'u2' });
    pi.prepare({
      input: request,
      branch: { ...branch, target: cut },
      agent: {} as never,
      beforePrompt: async () => true,
    });
    expect(request.forwardedProps).toMatchObject({ piKitBranchFrom: 'u2' });
    expect(() => pi.nativeBranch({ ...cut, cut: 'after' })).toThrow(/navigation/);
  });

  it('requires an unambiguous default and refuses unregistered kinds', () => {
    const pi = fake('pi');
    expect(() => new EngineRegistry([])).toThrow(/default/);
    expect(() => new EngineRegistry([pi, fake('pi')])).toThrow(/Duplicate/);
    const registry = new EngineRegistry([pi]);
    expect(registry.resolve()).toBe(pi);
    expect(() => registry.resolve({ kind: 'acp', agentId: 'freehand' })).toThrow(/unavailable/);
    expect(() => registry.resolve({ kind: 'unknown' } as unknown as ThreadHarness)).toThrow(/unavailable/);
  });

  it('requires a runtime for every advertised preset before binding the host', () => {
    const status = { setEngineState: vi.fn<ThreadStatusService['setEngineState']>() };
    const acp = fake('acp');
    expect(() => createEngineRegistry(status, {} as never)).toThrow(/unavailable/);
    expect(status.setEngineState).not.toHaveBeenCalled();
    const registry = createEngineRegistry(status, {} as never, acp);
    expect(status.setEngineState).toHaveBeenCalledOnce();
    expect(registry.resolve()).toBeInstanceOf(PiKitEngine);
    const adapters = threadEnginePresets.filter(({ harness }) => harness.kind === 'acp');
    expect(adapters.map((item) => item.key)).toEqual(acpProviderRegistry.list().map(({ id }) => 'acp:' + id));
    for (const { harness } of adapters) expect(registry.resolve(harness)).toBe(acp);
  });

  it("gives the thread status the state of each thread's own engine", () => {
    const status = { setEngineState: vi.fn<ThreadStatusService['setEngineState']>() };
    const acp = fake('acp');
    createEngineRegistry(status, {} as never, acp);
    const [[engineState]] = status.setEngineState.mock.calls;
    const state: EngineState = { dialogs: [], running: true, historyOnly: true };
    vi.mocked(acp.state).mockReturnValue(state);
    expect(engineState({ id: 't', harness: { kind: 'acp', agentId: 'freehand' } })).toBe(state);
    expect(acp.state).toHaveBeenCalledWith('t');
  });

  it('guards switches while an engine is draining or waiting, and forwards lifecycle events', async () => {
    const acp = fake('acp');
    const pi = fake('pi');
    const registry = new EngineRegistry([pi, acp]);
    const state: EngineState = { dialogs: [], suspendedRunId: 'original' };
    vi.mocked(acp.state).mockImplementation((id) => (id === 't' ? state : { dialogs: [] }));
    expect(registry.isRunning('t')).toBe(false);
    expect(registry.hasLivePrompt('t')).toBe(true);
    expect(registry.hasLivePrompt('other')).toBe(false);
    state.suspendedRunId = undefined;
    state.running = true;
    expect(registry.isRunning('t')).toBe(true);
    expect(registry.hasLivePrompt('t')).toBe(true);
    state.running = false;
    expect(registry.hasLivePrompt('t')).toBe(false);
    registry.release('t');
    await registry.close();
    for (const engine of [pi, acp]) {
      expect(engine.release).toHaveBeenCalledWith('t');
      expect(engine.close).toHaveBeenCalledOnce();
    }
  });
});
