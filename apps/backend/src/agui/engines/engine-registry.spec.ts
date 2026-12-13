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
    prepare: vi.fn(),
    state: vi.fn(() => ({ dialogs: [] })),
    stop: vi.fn(),
    onWithdrawn: vi.fn(),
    release: vi.fn(),
    close: vi.fn(),
  };
}

describe('EngineRegistry', () => {
  it('requires an unambiguous default and refuses unregistered kinds', () => {
    const pi = fake('pi');
    expect(() => new EngineRegistry([])).toThrow(/default/);
    expect(() => new EngineRegistry([pi, fake('pi')])).toThrow(/Duplicate/);
    const registry = new EngineRegistry([pi]);
    expect(registry.resolve()).toBe(pi);
    expect(() => registry.resolve({ kind: 'freehand' })).toThrow(/unavailable/);
    expect(() => registry.resolve({ kind: 'unknown' } as unknown as ThreadHarness)).toThrow(/unavailable/);
  });

  it('requires a runtime for every advertised preset before binding the host', () => {
    const status = { setEngineState: vi.fn<ThreadStatusService['setEngineState']>() };
    const freehand = fake('freehand');
    const acp = fake('acp');
    expect(() => createEngineRegistry(status, {} as never, freehand)).toThrow(/unavailable/);
    expect(status.setEngineState).not.toHaveBeenCalled();
    const registry = createEngineRegistry(status, {} as never, freehand, acp);
    expect(status.setEngineState).toHaveBeenCalledOnce();
    expect(registry.resolve()).toBeInstanceOf(PiKitEngine);
    expect(registry.resolve({ kind: 'freehand' })).toBe(freehand);
    expect(registry.resolve({ kind: 'freehand', extended: true })).toBe(freehand);
    const adapters = threadEnginePresets.filter(({ harness }) => harness.kind === 'acp');
    expect(adapters.map((item) => item.key)).toEqual(acpProviderRegistry.list().map(({ id }) => 'acp:' + id));
    for (const { harness } of adapters) expect(registry.resolve(harness)).toBe(acp);
  });

  it("gives the thread status the state of each thread's own engine", () => {
    const status = { setEngineState: vi.fn<ThreadStatusService['setEngineState']>() };
    const freehand = fake('freehand');
    const acp = fake('acp');
    createEngineRegistry(status, {} as never, freehand, acp);
    const [[engineState]] = status.setEngineState.mock.calls;
    const state: EngineState = { dialogs: [], running: true, historyOnly: true };
    vi.mocked(freehand.state).mockReturnValue(state);
    expect(engineState({ id: 't', harness: { kind: 'freehand' } })).toBe(state);
    expect(freehand.state).toHaveBeenCalledWith('t');
    expect(acp.state).not.toHaveBeenCalled();
  });

  it('guards switches while an engine is draining or waiting, and forwards lifecycle events', async () => {
    const acp = fake('acp');
    const pi = fake('pi');
    const registry = new EngineRegistry([pi, acp]);
    const withdrawn = vi.fn();
    registry.onWithdrawn(withdrawn);
    expect(acp.onWithdrawn).toHaveBeenCalledWith(withdrawn);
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
