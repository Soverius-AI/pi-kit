import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import {
  ApiClient,
  errorMessage,
  mobileDevicesAcknowledge,
  mobileDevicesInput,
  mobileDevicesRelease,
  mobileDevicesStream,
  unwrap,
} from '@pi-kit/api';
import type { MobileDeviceInput, MobileDevicePosture, MobileDeviceStreamEvent } from '@pi-kit/protocol';

export interface MobileDeviceFrame {
  sequence: number;
  codec: 'h264' | 'jpeg';
  keyframe: boolean;
  capturedAt: number;
  data: Uint8Array;
}

export type MobileDeviceRotation = 0 | 90 | 180 | 270;

export interface MobileDevicePostures {
  postures: MobileDevicePosture[];
  current: string | null;
  rotation: MobileDeviceRotation;
  angle: number | null;
}

export type MobileDeviceSessionStatus = 'idle' | 'starting' | 'live' | 'ended';

@Injectable()
export class MobileDeviceSession {
  static readonly MAX_BATCH = 240;
  static readonly MAX_PACE_MS = 1000;
  private static readonly NO_POSTURES: MobileDevicePostures = { postures: [], current: null, rotation: 0, angle: null };
  private readonly api = inject(ApiClient);
  readonly status = signal<MobileDeviceSessionStatus>('idle');
  readonly deviceId = signal<string | undefined>(undefined);
  readonly driver = signal<'person' | 'agent' | null>(null);
  readonly error = signal<string | undefined>(undefined);
  readonly postures = signal<MobileDevicePostures>(MobileDeviceSession.NO_POSTURES);
  readonly folding = signal<string | undefined>(undefined);
  readonly bending = signal<number | undefined>(undefined);
  ackEveryMs = 120;
  private abort: AbortController | undefined;
  private viewer: string | undefined;
  private queue: MobileDeviceInput[] = [];
  private sending = false;
  private touching = false;
  private renderedSequence = 0;
  private acknowledgedSequence = 0;
  private acknowledging = false;
  private hingeSent: number | undefined;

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
        (event) => {
          if (this.abort !== abort) return;
          if (event.type === 'ready') this.viewer = event.viewer;
          else if (event.type === 'driver') this.driver.set(event.driver);
          else if (event.type === 'postures')
            this.postures.set({
              postures: event.postures,
              current: event.current,
              rotation: event.rotation,
              angle: event.angle,
            });
          else if (event.type === 'end') this.error.set(event.reason);
          else {
            this.status.set('live');
            onFrame({
              sequence: event.sequence,
              codec: event.codec,
              keyframe: event.keyframe,
              capturedAt: event.capturedAt,
              data: Uint8Array.from(atob(event.data), (character) => character.charCodeAt(0)),
            });
          }
        },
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
    if (!deviceId || this.status() !== 'live') return;
    for (const event of events) this.enqueue(event);
    if (this.sending) return;
    this.sending = true;
    void this.flush(deviceId);
  }

  fold(id: string): void {
    if (this.status() !== 'live' || this.folding() !== undefined || this.bending() !== undefined) return;
    if (this.postures().current === id) return;
    this.folding.set(id);
    this.send({ kind: 'posture', id });
  }

  bend(angle: number): void {
    if (this.status() !== 'live' || this.folding() !== undefined || this.postures().angle === null) return;
    if (this.bending() === undefined && this.postures().angle === angle) return;
    this.bending.set(angle);
    if (this.hingeSent !== undefined) return;
    this.hingeSent = angle;
    this.send({ kind: 'hinge', angle });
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
    if (deviceId && this.touching && this.status() === 'live')
      void mobileDevicesInput({
        client: this.api.client,
        path: { id: deviceId },
        body: { events: [{ kind: 'touch', phase: 'cancel' }] },
      }).catch(() => undefined);
    this.abort = undefined;
    this.viewer = undefined;
    this.queue = [];
    this.touching = false;
    this.renderedSequence = 0;
    this.acknowledgedSequence = 0;
    this.deviceId.set(undefined);
    this.driver.set(null);
    this.postures.set(MobileDeviceSession.NO_POSTURES);
    this.folding.set(undefined);
    this.bending.set(undefined);
    this.hingeSent = undefined;
    this.status.set('idle');
    abort?.abort();
  }

  private finish(abort: AbortController): void {
    if (this.abort !== abort) return;
    this.abort = undefined;
    this.viewer = undefined;
    this.queue = [];
    this.touching = false;
    this.driver.set(null);
    this.postures.set(MobileDeviceSession.NO_POSTURES);
    this.folding.set(undefined);
    this.bending.set(undefined);
    this.hingeSent = undefined;
    this.status.set('ended');
  }

  private enqueue(event: MobileDeviceInput): void {
    if (event.kind === 'touch') this.touching = event.phase === 'start' || event.phase === 'move';
    const last = this.queue.at(-1);
    if (event.kind === 'touch' && event.phase === 'move' && last?.kind === 'touch' && last.phase === 'move') {
      this.queue[this.queue.length - 1] = {
        ...event,
        afterMs: Math.min(MobileDeviceSession.MAX_PACE_MS, (last.afterMs ?? 0) + (event.afterMs ?? 0)),
      };
      return;
    }
    this.queue.push(
      event.kind === 'touch' && event.afterMs !== undefined
        ? { ...event, afterMs: Math.min(MobileDeviceSession.MAX_PACE_MS, Math.max(0, event.afterMs)) }
        : event,
    );
  }

  private async flush(deviceId: string): Promise<void> {
    while (this.queue.length > 0 && this.deviceId() === deviceId) {
      const events = this.queue.splice(0, MobileDeviceSession.MAX_BATCH);
      try {
        await unwrap(mobileDevicesInput({ client: this.api.client, path: { id: deviceId }, body: { events } }));
      } catch (error) {
        this.error.set(errorMessage(error));
      }
      if (events.some((event) => event.kind === 'posture')) this.folding.set(undefined);
      if (events.some((event) => event.kind === 'hinge')) this.bent();
    }
    this.sending = false;
  }

  private bent(): void {
    const sent = this.hingeSent;
    const wanted = this.bending();
    this.hingeSent = undefined;
    if (wanted === undefined || wanted === sent) {
      this.bending.set(undefined);
      return;
    }
    this.hingeSent = wanted;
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
      await new Promise((resolve) => setTimeout(resolve, this.ackEveryMs));
    }
    this.acknowledging = false;
  }
}
