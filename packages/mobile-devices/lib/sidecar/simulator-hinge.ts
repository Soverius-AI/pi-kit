import { MobileDevicesError } from '../protocol.js';
import type { TapflowAgent } from './tapflow-runtime.js';

interface FollowingAgent {
  panelPollMs?: number;
  panelState?: { holdMs?: number };
  panelMoved?: (deviceId: string) => void;
}

interface HingeHelper {
  inputState(): string;
  hinge(fromDegrees: number, toDegrees: number, durationMs: number): Promise<boolean>;
}

export class SimulatorHinge {
  static readonly FLAT = 180;
  private static readonly SWEEP_MS = 800;
  private static readonly SHORTEST_SWEEP_MS = 120;
  private static readonly FOLLOW = { holdMs: 500, pollMs: 500, forMs: 8000 };
  private usual: { holdMs: number; pollMs: number } | undefined;
  private restoring: NodeJS.Timeout | undefined;

  constructor(private readonly agent: TapflowAgent) {}

  has(deviceId: string): boolean {
    return this.helper(deviceId)?.inputState() === 'ready';
  }

  async sweep(deviceId: string, from: number, to: number): Promise<void> {
    const helper = this.helper(deviceId);
    if (helper?.inputState() !== 'ready')
      throw new MobileDevicesError('refused', 'The hinge of this device cannot be moved right now.');
    this.follow(deviceId);
    const sweepMs = Math.max(
      SimulatorHinge.SHORTEST_SWEEP_MS,
      Math.round((Math.abs(to - from) / SimulatorHinge.FLAT) * SimulatorHinge.SWEEP_MS),
    );
    if (!(await helper.hinge(from, to, sweepMs))) throw new MobileDevicesError('failed', 'The hinge did not move.');
    this.follow(deviceId);
  }

  private follow(deviceId: string): void {
    const agent = this.agent as FollowingAgent;
    const panels = agent.panelState;
    if (panels && typeof panels.holdMs === 'number' && typeof agent.panelPollMs === 'number') {
      const usual = (this.usual ??= { holdMs: panels.holdMs, pollMs: agent.panelPollMs });
      panels.holdMs = SimulatorHinge.FOLLOW.holdMs;
      agent.panelPollMs = SimulatorHinge.FOLLOW.pollMs;
      clearTimeout(this.restoring);
      this.restoring = setTimeout(() => {
        panels.holdMs = usual.holdMs;
        agent.panelPollMs = usual.pollMs;
      }, SimulatorHinge.FOLLOW.forMs);
      this.restoring.unref();
    }
    agent.panelMoved?.(deviceId);
  }

  private helper(deviceId: string): HingeHelper | undefined {
    const helpers = (this.agent as { guests?: unknown }).guests;
    const helper = helpers instanceof Map ? (helpers.get(deviceId) as Partial<HingeHelper> | undefined) : undefined;
    return typeof helper?.hinge === 'function' && typeof helper.inputState === 'function'
      ? (helper as HingeHelper)
      : undefined;
  }
}
