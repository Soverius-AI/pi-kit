import { randomUUID } from 'node:crypto';
import { FrameEnvelope } from '../frame-envelope.js';
import {
  MobileDevicesError,
  type MobileDeviceBezel,
  type MobileDeviceBoot,
  type MobileDeviceElement,
  type MobileDeviceFrame,
  type MobileDeviceInput,
  type MobileDeviceKeyModifier,
  type MobileDevicePlatform,
  type MobileDevicePostures,
  type MobileDeviceScreenshot,
  type MobileDeviceScreenshotFormat,
} from '../protocol.js';
import { DeviceBezel } from './device-bezel.js';
import { DevicePose } from './device-pose.js';
import type { SimulatorHinge } from './simulator-hinge.js';
import { SimulatorPanel } from './simulator-panel.js';
import type { TapflowConnection, TapflowMessage } from './tapflow-connection.js';
import type { TapflowRelay } from './tapflow-relay.js';

export interface DeviceApps {
  launch(deviceId: string, app: string): Promise<void>;
}

export class DeviceSession {
  private static readonly JOIN_MS = 10_000;
  private static readonly BOOT_MS = 180_000;
  private static readonly INPUT_MS = 15_000;
  private static readonly SHUTDOWN_MS = 30_000;
  private static readonly POSTURE_MS = 30_000;
  private static readonly MAX_PACE_MS = 250;
  private static readonly MODIFIER_BITS: Record<MobileDeviceKeyModifier, number> = {
    ctrl: 0x01,
    shift: 0x02,
    alt: 0x04,
    meta: 0x08,
  };
  private sequence = 0;
  private touching = false;
  private booting: Promise<MobileDeviceBoot> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly pose: DevicePose;
  private readonly postured = new Set<() => void>();
  private framed: MobileDeviceBezel | undefined;
  cold = false;
  onFrame: ((frame: MobileDeviceFrame) => void) | undefined;
  onBezel: ((bezel: MobileDeviceBezel) => void) | undefined;
  onPostures: ((postures: MobileDevicePostures) => void) | undefined;
  onEnd: ((reason: string) => void) | undefined;

  constructor(
    readonly deviceId: string,
    readonly sessionId: string,
    private readonly connection: TapflowConnection,
    private readonly relay: TapflowRelay,
    platform: MobileDevicePlatform,
    hinge?: SimulatorHinge,
    private readonly apps?: DeviceApps,
  ) {
    this.pose = new DevicePose(deviceId, platform, hinge);
    connection.onFrame = (data) => this.frame(data);
    connection.onMessage = (message) => this.message(message);
    connection.onClose = (reason) => {
      for (const settle of [...this.postured]) settle();
      this.onEnd?.(reason);
    };
  }

  get postures(): MobileDevicePostures {
    return this.pose.postures;
  }

  get bezel(): MobileDeviceBezel | undefined {
    return this.framed;
  }

  boot(): Promise<MobileDeviceBoot> {
    this.booting ??= this.start().catch((error: unknown) => {
      this.booting = undefined;
      throw error;
    });
    return this.booting;
  }

  input(events: MobileDeviceInput[]): Promise<void> {
    const run = this.queue.then(async () => {
      for (const event of events) await this.apply(event);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  screenshot(format: MobileDeviceScreenshotFormat): Promise<MobileDeviceScreenshot> {
    const panel = this.pose.panel;
    return panel
      ? SimulatorPanel.screenshot(this.deviceId, panel, format)
      : this.relay.screenshot(this.sessionId, format);
  }

  async launch(app: string): Promise<void> {
    if (!this.apps) throw new MobileDevicesError('refused', 'This device has nothing to launch an app with.');
    await this.apps.launch(this.deviceId, app);
  }

  async elements(): Promise<MobileDeviceElement[]> {
    const { elements } = await this.relay.elements(this.sessionId);
    return elements.flatMap((entry) => {
      const element = (entry ?? {}) as Record<string, unknown>;
      const frame = (element['frame'] ?? {}) as Record<string, unknown>;
      const [x, y, width, height] = [frame['x'], frame['y'], frame['width'], frame['height']];
      if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number')
        return [];
      return [
        {
          role: typeof element['role'] === 'string' ? element['role'] : 'other',
          label: typeof element['label'] === 'string' ? element['label'] : '',
          ...(typeof element['identifier'] === 'string' ? { identifier: element['identifier'] } : {}),
          ...(typeof element['placeholder'] === 'string' ? { placeholder: element['placeholder'] } : {}),
          enabled: element['enabled'] !== false,
          focused: element['focused'] === true,
          checked: element['checked'] === true,
          x,
          y,
          width,
          height,
        },
      ];
    });
  }

  async shutdown(): Promise<void> {
    const requestId = randomUUID();
    const reply = await this.connection.request(
      { type: 'device:shutdown', sessionId: this.sessionId, requestId, payload: { deviceId: this.deviceId } },
      (message) =>
        (message.type === 'device:shutdown-done' || message.type === 'device:shutdown-error') &&
        message.sessionId === this.sessionId,
      DeviceSession.SHUTDOWN_MS,
      'The device shutdown',
    );
    if (reply.type === 'device:shutdown-error')
      throw new MobileDevicesError('failed', this.detail(reply, 'The device could not be shut down.'));
    this.cold = false;
  }

  leave(): void {
    if (!this.connection.open) return;
    if (this.touching) this.connection.send({ type: 'input:touch:cancel', sessionId: this.sessionId });
    this.touching = false;
    this.connection.send({ type: 'session:leave', sessionId: this.sessionId });
    this.connection.close();
  }

  private async start(): Promise<MobileDeviceBoot> {
    const joined = await this.connection.request(
      { type: 'session:start', sessionId: this.sessionId, clientKind: 'dashboard' },
      (message) => (message.type === 'session:joined' || message.type === 'error') && this.mine(message),
      DeviceSession.JOIN_MS,
      'The device session',
    );
    if (joined.type === 'error')
      throw new MobileDevicesError('refused', this.detail(joined, 'The device session was refused.'));
    const requestId = randomUUID();
    const ready = await this.connection.request(
      {
        type: 'device:boot',
        sessionId: this.sessionId,
        requestId,
        payload: { deviceId: this.deviceId, acceptH264: true },
      },
      (message) =>
        (message.type === 'device:ready' || message.type === 'device:boot-error') &&
        this.mine(message) &&
        (message.requestId === undefined || message.requestId === requestId),
      DeviceSession.BOOT_MS,
      'The device boot',
    );
    if (ready.type === 'device:boot-error')
      throw new MobileDevicesError('failed', this.detail(ready, 'The device could not be started.'));
    const payload = ready['payload'] as { cold?: boolean } | undefined;
    this.cold ||= payload?.cold === true;
    return { cold: payload?.cold === true };
  }

  private async apply(event: MobileDeviceInput): Promise<void> {
    if (event.kind === 'touch') {
      if (event.phase === 'cancel') {
        this.touching = false;
        this.connection.send({ type: 'input:touch:cancel', sessionId: this.sessionId });
        return;
      }
      const payload = this.pose.framePoint(event.x, event.y);
      const pace = Math.min(DeviceSession.MAX_PACE_MS, Math.max(0, event.afterMs ?? 0));
      if (pace > 0) await new Promise((resolve) => setTimeout(resolve, pace));
      if (event.phase === 'end') {
        this.touching = false;
        await this.acknowledged({ type: 'input:touch:end', sessionId: this.sessionId, payload }, 'The touch');
        return;
      }
      this.touching = true;
      this.connection.send({ type: `input:touch:${event.phase}`, sessionId: this.sessionId, payload });
      return;
    }
    if (event.kind === 'text') {
      await this.acknowledged(
        { type: 'input:type', sessionId: this.sessionId, payload: { text: event.text } },
        'The typed text',
        'input:type-done',
        'input:type-error',
      );
      return;
    }
    if (event.kind === 'key') {
      const modifiers = (event.modifiers ?? []).reduce((bits, name) => bits | DeviceSession.MODIFIER_BITS[name], 0);
      await this.acknowledged(
        { type: 'input:key', sessionId: this.sessionId, payload: { code: event.code, modifiers } },
        'The key press',
      );
      return;
    }
    if (event.kind === 'posture') {
      await this.fold(event.id);
      return;
    }
    if (event.kind === 'hinge') {
      if (await this.pose.bend(event.angle)) this.onPostures?.(this.postures);
      return;
    }
    if (event.kind === 'rotate') {
      this.connection.send({
        type: 'input:rotate',
        sessionId: this.sessionId,
        payload: { direction: event.direction },
      });
      return;
    }
    await this.acknowledged(
      { type: 'input:button', sessionId: this.sessionId, payload: { name: event.name } },
      'The button press',
    );
  }

  private async fold(id: string): Promise<void> {
    const known = this.postures.postures;
    if (known.length === 0) throw new MobileDevicesError('refused', 'This device does not fold.');
    if (!known.some((posture) => posture.id === id))
      throw new MobileDevicesError(
        'invalid',
        `This device has no posture ${id}. It has ${known.map((posture) => posture.id).join(', ')}.`,
      );
    if (this.postures.current === id) return;
    this.pose.folding();
    this.connection.send({ type: 'input:posture', sessionId: this.sessionId, payload: { postureId: id } });
    const deadline = Date.now() + DeviceSession.POSTURE_MS;
    while (this.postures.current !== id) {
      const left = deadline - Date.now();
      if (left <= 0 || !this.connection.open)
        throw new MobileDevicesError('timeout', `The device did not report the posture ${id} in time.`);
      const reported = await new Promise<boolean>((resolve) => {
        const settle = (): void => {
          clearTimeout(timer);
          this.postured.delete(settle);
          resolve(true);
        };
        const timer = setTimeout(() => {
          this.postured.delete(settle);
          resolve(false);
        }, left);
        this.postured.add(settle);
      });
      if (reported && this.postures.postures.length > 0 && this.postures.current !== id)
        throw new MobileDevicesError('refused', `The device did not take the posture ${id}.`);
    }
  }

  private message(message: TapflowMessage): void {
    if (!this.mine(message)) return;
    if (message.type === 'session:chrome') {
      const chrome = message['payload'] as { streamRotation?: unknown } | undefined;
      const bezel = DeviceBezel.read(chrome);
      if (bezel && !DeviceBezel.same(bezel, this.framed)) {
        this.framed = bezel;
        this.onBezel?.(bezel);
      }
      if (this.pose.turned(chrome?.streamRotation)) this.onPostures?.(this.postures);
      return;
    }
    if (message.type !== 'device:postures') return;
    this.pose.reported(message['payload'] as { postures?: unknown; currentId?: unknown } | undefined);
    this.onPostures?.(this.postures);
    for (const settle of [...this.postured]) settle();
  }

  private async acknowledged(
    message: TapflowMessage,
    what: string,
    done = 'input:done',
    failed = 'input:error',
  ): Promise<void> {
    const requestId = randomUUID();
    const reply = await this.connection.request(
      { ...message, requestId },
      (answer) =>
        (answer.type === done || answer.type === failed) && this.mine(answer) && answer.requestId === requestId,
      DeviceSession.INPUT_MS,
      what,
    );
    if (reply.type === failed)
      throw new MobileDevicesError('refused', this.detail(reply, `${what} was refused by the device.`));
  }

  private frame(data: Buffer): void {
    const parsed = FrameEnvelope.parse(data);
    if (!parsed) return;
    this.sequence += 1;
    this.onFrame?.({
      deviceId: this.deviceId,
      sequence: this.sequence,
      codec: parsed.codec,
      keyframe: parsed.keyframe,
      capturedAt: parsed.capturedAt,
      data: parsed.payload,
    });
  }

  private mine(message: TapflowMessage): boolean {
    return message.sessionId === this.sessionId;
  }

  private detail(message: TapflowMessage, fallback: string): string {
    const text = message['message'];
    const reason = message['reason'];
    if (typeof text === 'string' && text) return text;
    return typeof reason === 'string' && reason ? `${fallback} (${reason})` : fallback;
  }
}
