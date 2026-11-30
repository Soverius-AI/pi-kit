import {
  MobileDevicePose,
  MobileDevicesError,
  type MobileDevicePlatform,
  type MobileDevicePostures,
  type MobileDeviceRotation,
} from '../protocol.js';
import { SimulatorHinge } from './simulator-hinge.js';
import { SimulatorPanel } from './simulator-panel.js';

export class DevicePose {
  private static readonly ROTATIONS: readonly unknown[] = [0, 90, 180, 270];
  private static readonly OWN_HINGE_MS = 15_000;
  private state: MobileDevicePostures = MobileDevicePose.NONE;
  private hingedAt = 0;
  private hinged: { angle: number; posture: string | null } | undefined;

  constructor(
    private readonly deviceId: string,
    private readonly platform: MobileDevicePlatform,
    private readonly hinge?: SimulatorHinge,
  ) {}

  get postures(): MobileDevicePostures {
    return this.state;
  }

  get panel(): string | undefined {
    return this.platform === 'ios' ? SimulatorPanel.of(this.state.current) : undefined;
  }

  reported(payload: { postures?: unknown; currentId?: unknown } | undefined): void {
    const postures = (Array.isArray(payload?.postures) ? payload.postures : []).flatMap((entry: unknown) => {
      const { id, label } = (entry ?? {}) as { id?: unknown; label?: unknown };
      return typeof id === 'string' ? [{ id, label: typeof label === 'string' ? label : id }] : [];
    });
    const current = typeof payload?.currentId === 'string' ? payload.currentId : null;
    this.state = { ...this.state, postures, current, angle: this.angleFor(postures.length > 0, current) };
  }

  turned(rotation: unknown): boolean {
    if (this.platform !== 'ios' || !DevicePose.ROTATIONS.includes(rotation) || rotation === this.state.rotation)
      return false;
    this.state = { ...this.state, rotation: rotation as MobileDeviceRotation };
    return true;
  }

  folding(): void {
    this.hingedAt = 0;
    this.hinged = undefined;
  }

  async bend(angle: number): Promise<boolean> {
    const from = this.state.angle;
    if (!this.hinge || from === null) throw new MobileDevicesError('refused', 'This device has no hinge to set.');
    if (!Number.isFinite(angle)) throw new MobileDevicesError('invalid', 'The hinge needs an angle in degrees.');
    const to = Math.round(Math.min(SimulatorHinge.FLAT, Math.max(0, angle)));
    if (to === from) return false;
    this.hingedAt = Date.now();
    await this.hinge.sweep(this.deviceId, from, to);
    this.hingedAt = Date.now();
    this.hinged = { angle: to, posture: this.state.current };
    this.state = { ...this.state, angle: to };
    return true;
  }

  framePoint(x: number, y: number): { x: number; y: number } {
    if (!Number.isFinite(x) || !Number.isFinite(y))
      throw new MobileDevicesError('invalid', 'A touch needs finite coordinates.');
    const across = Math.min(1, Math.max(0, x));
    const down = Math.min(1, Math.max(0, y));
    if (this.state.rotation === 90) return { x: down, y: 1 - across };
    if (this.state.rotation === 180) return { x: 1 - across, y: 1 - down };
    if (this.state.rotation === 270) return { x: 1 - down, y: across };
    return { x: across, y: down };
  }

  private angleFor(folds: boolean, current: string | null): number | null {
    if (!folds || !this.hinge?.has(this.deviceId)) return null;
    const own = Date.now() - this.hingedAt < DevicePose.OWN_HINGE_MS;
    if (this.hinged && (own || this.hinged.posture === current)) {
      this.hinged.posture = current;
      return this.hinged.angle;
    }
    const angle = current === 'closed' ? 0 : current === 'open' ? SimulatorHinge.FLAT : null;
    this.hinged = angle === null ? undefined : { angle, posture: current };
    return angle;
  }
}
