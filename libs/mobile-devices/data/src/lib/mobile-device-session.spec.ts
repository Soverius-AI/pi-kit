import { TestBed } from '@angular/core/testing';
import { mobileDevicesAcknowledge, mobileDevicesInput, mobileDevicesRelease, provideMockApi } from '@pi-kit/api';
import type { MobileDeviceInput, MobileDeviceStreamEvent } from '@pi-kit/protocol';
import { MobileDeviceSession, type MobileDeviceFrame } from './mobile-device-session';

describe('MobileDeviceSession', () => {
  let onLine: ((event: MobileDeviceStreamEvent) => void) | undefined;
  let endStream: { resolve: () => void; reject: (error: Error) => void } | undefined;
  let streamSignal: AbortSignal | undefined;
  let releaseInput: (() => void) | undefined;
  const stream = vi.fn((deviceId: string, handler: (event: MobileDeviceStreamEvent) => void, signal: AbortSignal) => {
    void deviceId;
    onLine = handler;
    streamSignal = signal;
    return new Promise<void>((resolve, reject) => {
      endStream = { resolve, reject };
      signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
  });
  const input = vi.fn(
    (deviceId: string, events: MobileDeviceInput[]) =>
      new Promise<void>((resolve) => {
        void [deviceId, events];
        releaseInput = resolve;
      }),
  );
  const acknowledge = vi.fn(async (deviceId: string, body: { viewer: string; sequence: number }) => {
    void [deviceId, body];
  });
  const release = vi.fn(async (deviceId: string) => {
    void deviceId;
  });
  const frames: MobileDeviceFrame[] = [];

  const opened = async (): Promise<MobileDeviceSession> => {
    const session = TestBed.inject(MobileDeviceSession);
    session.open('A', (frame) => frames.push(frame));
    await vi.advanceTimersByTimeAsync(0);
    return session;
  };
  const emit = async (...events: MobileDeviceStreamEvent[]): Promise<void> => {
    for (const event of events) onLine?.(event);
    await vi.advanceTimersByTimeAsync(0);
  };
  const live = async (): Promise<MobileDeviceSession> => {
    const session = await opened();
    await emit(
      { type: 'ready', viewer: 'v1' },
      { type: 'frame', sequence: 1, codec: 'h264', keyframe: true, capturedAt: 5, data: 'AQID' },
    );
    return session;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    frames.length = 0;
    onLine = undefined;
    endStream = undefined;
    releaseInput = undefined;
    for (const mock of [stream, input, acknowledge, release]) mock.mockClear();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        MobileDeviceSession,
        ...provideMockApi(
          [
            [mobileDevicesInput, input, (o) => [o.path?.['id'], o.body?.['events']]],
            [mobileDevicesAcknowledge, acknowledge, (o) => [o.path?.['id'], o.body]],
            [mobileDevicesRelease, release, (o) => [o.path?.['id']]],
          ],
          [
            [
              /^\/api\/mobile-devices\/devices\/[^/]+\/stream$/,
              stream,
              (path, handler, signal) => [decodeURIComponent(path.split('/')[4]), handler, signal],
            ],
          ],
        ),
      ],
    });
  });
  afterEach(() => vi.useRealTimers());

  it('goes live with the first frame, decodes it and follows who drives', async () => {
    const session = await opened();
    expect(stream).toHaveBeenCalledWith('A', expect.any(Function), expect.any(AbortSignal));
    expect(session.status()).toBe('starting');
    await emit({ type: 'ready', viewer: 'v1' }, { type: 'driver', driver: 'agent' });
    expect(session.status()).toBe('starting');
    expect(session.driver()).toBe('agent');
    await emit({ type: 'frame', sequence: 1, codec: 'h264', keyframe: true, capturedAt: 5, data: 'AQID' });
    expect(session.status()).toBe('live');
    expect(frames).toEqual([{ sequence: 1, codec: 'h264', keyframe: true, data: Uint8Array.from([1, 2, 3]) }]);
  });

  it('acknowledges the first rendered frame at once, then the newest at a steady pace', async () => {
    const session = await live();
    session.rendered(1);
    session.rendered(2);
    session.rendered(3);
    await vi.advanceTimersByTimeAsync(0);
    expect(acknowledge).toHaveBeenCalledTimes(1);
    expect(acknowledge).toHaveBeenLastCalledWith('A', { viewer: 'v1', sequence: 1 });
    await vi.advanceTimersByTimeAsync(MobileDeviceSession.ACK_EVERY_MS);
    expect(acknowledge).toHaveBeenCalledTimes(2);
    expect(acknowledge).toHaveBeenLastCalledWith('A', { viewer: 'v1', sequence: 3 });
    session.rendered(4);
    session.rendered(5);
    session.rendered(2);
    await vi.advanceTimersByTimeAsync(MobileDeviceSession.ACK_EVERY_MS);
    expect(acknowledge).toHaveBeenCalledTimes(3);
    expect(acknowledge).toHaveBeenLastCalledWith('A', { viewer: 'v1', sequence: 5 });
    await vi.advanceTimersByTimeAsync(MobileDeviceSession.ACK_EVERY_MS * 3);
    expect(acknowledge).toHaveBeenCalledTimes(3);
  });

  it('sends input one request at a time and merges the moves that pile up meanwhile', async () => {
    const session = await live();
    session.send({ kind: 'touch', phase: 'start', x: 0.1, y: 0.1 });
    session.send({ kind: 'touch', phase: 'move', x: 0.2, y: 0.2, afterMs: 10 });
    session.send({ kind: 'touch', phase: 'move', x: 0.3, y: 0.3, afterMs: 12 });
    session.send({ kind: 'touch', phase: 'move', x: 0.4, y: 0.4, afterMs: 5000 });
    session.send({ kind: 'touch', phase: 'end', x: 0.4, y: 0.4, afterMs: 8 });
    expect(input).toHaveBeenCalledTimes(1);
    expect(input).toHaveBeenLastCalledWith('A', [{ kind: 'touch', phase: 'start', x: 0.1, y: 0.1 }]);
    releaseInput?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(input).toHaveBeenCalledTimes(2);
    expect(input).toHaveBeenLastCalledWith('A', [
      { kind: 'touch', phase: 'move', x: 0.4, y: 0.4, afterMs: 1000 },
      { kind: 'touch', phase: 'end', x: 0.4, y: 0.4, afterMs: 8 },
    ]);
    releaseInput?.();
    await vi.advanceTimersByTimeAsync(0);
    session.send({ kind: 'button', name: 'home' });
    expect(input).toHaveBeenLastCalledWith('A', [{ kind: 'button', name: 'home' }]);
  });

  it('keeps the body of the device until the device is left', async () => {
    const session = await live();
    const bezel = {
      image: 'iVBORw0KGgoBODY',
      width: 1040,
      height: 1424,
      screen: { x: 52, y: 40, width: 932, height: 1356 },
      radii: [16, 118, 118, 16],
      basis: 1856,
    };
    expect(session.bezel()).toBeUndefined();
    await emit({ type: 'bezel', ...bezel });
    expect(session.bezel()).toEqual(bezel);
    expect(session.live()).toBe(true);
    session.close();
    expect(session.bezel()).toBeUndefined();
  });

  it('follows how the device is folded and folds it once at a time', async () => {
    const session = await live();
    const postures = [
      { id: 'closed', label: 'Folded' },
      { id: 'open', label: 'Unfolded' },
    ];
    expect(session.postures()).toEqual(MobileDeviceSession.NO_POSTURES);
    await emit({ type: 'postures', postures, current: 'open', rotation: 90, angle: null });
    expect(session.postures()).toEqual({ postures, current: 'open', rotation: 90, angle: null });
    session.fold('open');
    expect(input).not.toHaveBeenCalled();
    session.fold('closed');
    session.fold('open');
    expect(session.pendingPosture()).toBe('closed');
    expect(input).toHaveBeenCalledTimes(1);
    expect(input).toHaveBeenLastCalledWith('A', [{ kind: 'posture', id: 'closed' }]);
    await emit({ type: 'postures', postures, current: 'closed', rotation: 0, angle: null });
    releaseInput?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.pendingPosture()).toBeUndefined();
    expect(session.postures().current).toBe('closed');
    session.close();
    expect(session.postures()).toEqual(MobileDeviceSession.NO_POSTURES);
  });

  it('turns the device a quarter at a time while it is live', async () => {
    const session = await live();
    session.rotate('clockwise');
    expect(input).toHaveBeenLastCalledWith('A', [{ kind: 'rotate', direction: 'clockwise' }]);
    session.close();
    input.mockClear();
    session.rotate('counterclockwise');
    expect(input).not.toHaveBeenCalled();
  });

  it('moves the hinge to where the slider is, one request at a time, and ends on the last position', async () => {
    const session = await live();
    session.bend(90);
    expect(input).not.toHaveBeenCalled();
    await emit({ type: 'postures', postures: [], current: 'open', rotation: 90, angle: 180 });
    session.bend(180);
    expect(input).not.toHaveBeenCalled();
    session.bend(150);
    session.bend(120);
    session.bend(60);
    expect(session.pendingAngle()).toBe(60);
    expect(input).toHaveBeenCalledTimes(1);
    expect(input).toHaveBeenLastCalledWith('A', [{ kind: 'hinge', angle: 150 }]);
    releaseInput?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(input).toHaveBeenCalledTimes(2);
    expect(input).toHaveBeenLastCalledWith('A', [{ kind: 'hinge', angle: 60 }]);
    expect(session.pendingAngle()).toBe(60);
    releaseInput?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.pendingAngle()).toBeUndefined();
    expect(input).toHaveBeenCalledTimes(2);
  });

  it('takes no input before the screen is live', async () => {
    const session = await opened();
    session.send({ kind: 'button', name: 'home' });
    expect(input).not.toHaveBeenCalled();
  });

  it('lifts a finger that is down when it closes, and stops the stream', async () => {
    const session = await live();
    session.send({ kind: 'touch', phase: 'start', x: 0.5, y: 0.5 });
    session.close();
    expect(input).toHaveBeenLastCalledWith('A', [{ kind: 'touch', phase: 'cancel' }]);
    expect(streamSignal?.aborted).toBe(true);
    expect(session.status()).toBe('idle');
    expect(session.deviceId()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.error()).toBeUndefined();
  });

  it('stops the stream when the view that owns it goes away', async () => {
    await live();
    TestBed.resetTestingModule();
    expect(streamSignal?.aborted).toBe(true);
  });

  it('releases the device on the backend', async () => {
    const session = await live();
    await session.release();
    expect(release).toHaveBeenCalledWith('A');
    expect(session.status()).toBe('idle');
  });

  it('ends with the reason when the device goes away, and with the error when the stream breaks', async () => {
    const session = await live();
    await emit({ type: 'end', reason: 'released' });
    endStream?.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.status()).toBe('ended');
    expect(session.error()).toBe('released');
    session.open('A', () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    endStream?.reject(new Error('The device host stopped.'));
    await vi.advanceTimersByTimeAsync(0);
    expect(session.status()).toBe('ended');
    expect(session.error()).toBe('The device host stopped.');
  });

  it('ignores the lines of a stream it has left', async () => {
    const session = await live();
    const stale = onLine;
    session.open('B', () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    stale?.({ type: 'driver', driver: 'agent' });
    await vi.advanceTimersByTimeAsync(0);
    expect(session.driver()).toBeNull();
    expect(session.deviceId()).toBe('B');
  });
});
