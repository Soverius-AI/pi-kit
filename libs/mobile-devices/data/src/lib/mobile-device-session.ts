import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import {
  ApiClient,
  errorMessage,
  mobileDevicesAcknowledge,
  mobileDevicesInput,
  mobileDevicesRelease,
  mobileDevicesStream,
  unwrap,
} from '@pi-kit/api';
import {
  MOBILE_DEVICE_MAX_BATCH,
  MOBILE_DEVICE_MAX_PACE_MS,
  type MobileDeviceBezel,
  type MobileDeviceDriver,
  type MobileDeviceInput,
  type MobileDevicePostures,
  type MobileDeviceStreamEvent,
  type MobileDeviceVideoFrame,
} from '@pi-kit/protocol';

export type MobileDeviceFrame = Omit<MobileDeviceVideoFrame, 'data' | 'capturedAt'> & { data: Uint8Array };

export type MobileDeviceSessionStatus = 'idle' | 'starting' | 'live' | 'ended';

@Injectable()
export class MobileDeviceSession {
  static readonly ACK_EVERY_MS = 120;
  static readonly NO_POSTURES: MobileDevicePostures = { postures: [], current: null, rotation: 0, angle: null };
  private readonly api = inject(ApiClient);
  readonly status = signal<MobileDeviceSessionStatus>('idle');
  readonly deviceId = signal<string | undefined>(undefined);
  readonly driver = signal<MobileDeviceDriver>(null);
  readonly error = signal<string | undefined>(undefined);
  readonly postures = signal<MobileDevicePostures>(MobileDeviceSession.NO_POSTURES);
  readonly bezel = signal<MobileDeviceBezel | undefined>(undefined);
  readonly pendingPosture = signal<string | undefined>(undefined);
  readonly pendingAngle = signal<number | undefined>(undefined);
  readonly live = computed(() => this.status() === 'live');
  readonly locked = computed(() => !this.live() || this.driver() === 'agent');
  private abort: AbortController | undefined;
  private viewer: string | undefined;
  private queue: MobileDeviceInput[] = [];
  private sending = false;
  private touching = false;
  private renderedSequence = 0;
  private acknowledgedSequence = 0;
  private acknowledging = false;
  private sentAngle: number | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.close());
  }

  open(deviceId: string, onFrame: (frame: MobileDeviceFrame) => void): void {
    this.close();
    const abort = new AbortController();
    this.abort = abort;
    this.deviceId.set(deviceId);
    this.status.set('starting');
    this.error.set(undefined);
    void this.api
      .stream<MobileDeviceStreamEvent>(
        mobileDevicesStream({
          client: this.api.client,
          path: { id: deviceId },
          signal: abort.signal,
          parseAs: 'stream',
        }),
        (event) => this.abort === abort && this.receive(event, onFrame),
      )
      .then(
        () => this.finish(abort),
        (error: unknown) => {
          if (!abort.signal.aborted) this.error.set(errorMessage(error));
          this.finish(abort);
        },
      );
  }

  rendered(sequence: number): void {
    if (sequence <= this.renderedSequence) return;
    this.renderedSequence = sequence;
    if (this.acknowledging) return;
    this.acknowledging = true;
    void this.acknowledge(this.abort);
  }

  send(...events: MobileDeviceInput[]): void {
    const deviceId = this.deviceId();
    if (!deviceId || !this.live()) return;
    for (const event of events) this.enqueue(event);
    if (this.sending) return;
    this.sending = true;
    void this.flush(deviceId);
  }

  fold(id: string): void {
    if (!this.live() || this.pendingPosture() !== undefined || this.pendingAngle() !== undefined) return;
    if (this.postures().current === id) return;
    this.pendingPosture.set(id);
    this.send({ kind: 'posture', id });
  }

  bend(angle: number): void {
    if (!this.live() || this.pendingPosture() !== undefined || this.postures().angle === null) return;
    if (this.pendingAngle() === undefined && this.postures().angle === angle) return;
    this.pendingAngle.set(angle);
    if (this.sentAngle !== undefined) return;
    this.sentAngle = angle;
    this.send({ kind: 'hinge', angle });
  }

  rotate(direction: 'clockwise' | 'counterclockwise'): void {
    if (this.locked()) return;
    this.send({ kind: 'rotate', direction });
  }

  async release(): Promise<void> {
    const deviceId = this.deviceId();
    this.close();
    if (!deviceId) return;
    try {
      await unwrap(mobileDevicesRelease({ client: this.api.client, path: { id: deviceId } }));
    } catch (error) {
      this.error.set(errorMessage(error));
    }
  }

  close(): void {
    const deviceId = this.deviceId();
    const abort = this.abort;
    if (deviceId && this.touching && this.live())
      void mobileDevicesInput({
        client: this.api.client,
        path: { id: deviceId },
        body: { events: [{ kind: 'touch', phase: 'cancel' }] },
      }).catch(() => undefined);
    this.renderedSequence = 0;
    this.acknowledgedSequence = 0;
    this.deviceId.set(undefined);
    this.reset('idle');
    abort?.abort();
  }

  private finish(abort: AbortController): void {
    if (this.abort === abort) this.reset('ended');
  }

  private reset(status: MobileDeviceSessionStatus): void {
    this.abort = undefined;
    this.viewer = undefined;
    this.queue = [];
    this.touching = false;
    this.sentAngle = undefined;
    this.driver.set(null);
    this.postures.set(MobileDeviceSession.NO_POSTURES);
    this.bezel.set(undefined);
    this.pendingPosture.set(undefined);
    this.pendingAngle.set(undefined);
    this.status.set(status);
  }

  private receive(event: MobileDeviceStreamEvent, onFrame: (frame: MobileDeviceFrame) => void): void {
    if (event.type === 'ready') this.viewer = event.viewer;
    else if (event.type === 'driver') this.driver.set(event.driver);
    else if (event.type === 'end') this.error.set(event.reason);
    else if (event.type === 'bezel') {
      const { type: _type, ...bezel } = event;
      this.bezel.set(bezel);
    } else if (event.type === 'postures') {
      const { type: _type, ...postures } = event;
      this.postures.set(postures);
    } else {
      this.status.set('live');
      onFrame({
        sequence: event.sequence,
        codec: event.codec,
        keyframe: event.keyframe,
        data: Uint8Array.from(atob(event.data), (character) => character.charCodeAt(0)),
      });
    }
  }

  private enqueue(event: MobileDeviceInput): void {
    if (event.kind === 'touch') this.touching = event.phase === 'start' || event.phase === 'move';
    const last = this.queue.at(-1);
    if (event.kind === 'touch' && event.phase === 'move' && last?.kind === 'touch' && last.phase === 'move') {
      this.queue[this.queue.length - 1] = {
        ...event,
        afterMs: Math.min(MOBILE_DEVICE_MAX_PACE_MS, (last.afterMs ?? 0) + (event.afterMs ?? 0)),
      };
      return;
    }
    this.queue.push(
      event.kind === 'touch' && event.afterMs !== undefined
        ? { ...event, afterMs: Math.min(MOBILE_DEVICE_MAX_PACE_MS, Math.max(0, event.afterMs)) }
        : event,
    );
  }

  private async flush(deviceId: string): Promise<void> {
    while (this.queue.length > 0 && this.deviceId() === deviceId) {
      const events = this.queue.splice(0, MOBILE_DEVICE_MAX_BATCH);
      try {
        await unwrap(mobileDevicesInput({ client: this.api.client, path: { id: deviceId }, body: { events } }));
      } catch (error) {
        this.error.set(errorMessage(error));
      }
      if (events.some((event) => event.kind === 'posture')) this.pendingPosture.set(undefined);
      if (events.some((event) => event.kind === 'hinge')) this.hingeSettled();
    }
    this.sending = false;
  }

  private hingeSettled(): void {
    const sent = this.sentAngle;
    const wanted = this.pendingAngle();
    this.sentAngle = undefined;
    if (wanted === undefined || wanted === sent) {
      this.pendingAngle.set(undefined);
      return;
    }
    this.sentAngle = wanted;
    this.enqueue({ kind: 'hinge', angle: wanted });
  }

  private async acknowledge(abort: AbortController | undefined): Promise<void> {
    while (this.abort === abort && abort && this.viewer && this.renderedSequence > this.acknowledgedSequence) {
      const deviceId = this.deviceId();
      if (!deviceId) break;
      this.acknowledgedSequence = this.renderedSequence;
      await mobileDevicesAcknowledge({
        client: this.api.client,
        path: { id: deviceId },
        body: { viewer: this.viewer, sequence: this.acknowledgedSequence },
      }).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, MobileDeviceSession.ACK_EVERY_MS));
    }
    this.acknowledging = false;
  }
}
