import test from 'node:test';
import assert from 'node:assert/strict';
import { DeviceStream } from '../lib/device-stream.js';
import type { MobileDeviceFrame } from '../lib/protocol.js';

class Frames {
  private sequence = 0;

  next(keyframe = false): MobileDeviceFrame {
    this.sequence += 1;
    return {
      deviceId: 'device',
      sequence: this.sequence,
      codec: 'h264',
      keyframe,
      capturedAt: this.sequence,
      data: Uint8Array.from([this.sequence]),
    };
  }
}

test('a viewer that joins mid-stream starts from the last keyframe', () => {
  const stream = new DeviceStream('device');
  const frames = new Frames();
  stream.push(frames.next(true));
  stream.push(frames.next());
  stream.push(frames.next(true));
  stream.push(frames.next());
  const seen: number[] = [];
  stream.view((frame) => seen.push(frame.sequence));
  stream.push(frames.next());
  assert.deepEqual(seen, [3, 4, 5]);
});

test('a viewer with nothing to replay waits for a keyframe', () => {
  const stream = new DeviceStream('device');
  const frames = new Frames();
  stream.push(frames.next());
  const seen: number[] = [];
  const viewer = stream.view((frame) => seen.push(frame.sequence));
  stream.push(frames.next());
  stream.push(frames.next(true));
  stream.push(frames.next());
  assert.deepEqual(seen, [3, 4]);
  assert.equal(viewer.dropped, 1);
});

test('a lagging viewer skips to the next keyframe once it has caught up', () => {
  const stream = new DeviceStream('device');
  const frames = new Frames();
  stream.push(frames.next(true));
  const seen: number[] = [];
  const viewer = stream.view((frame) => seen.push(frame.sequence), { maxLag: 2 });
  stream.push(frames.next());
  stream.push(frames.next());
  stream.push(frames.next());
  stream.push(frames.next(true));
  assert.deepEqual(seen, [1, 2, 3]);
  assert.equal(viewer.lag, 2);
  viewer.acknowledge(3);
  stream.push(frames.next());
  assert.deepEqual(seen, [1, 2, 3]);
  stream.push(frames.next(true));
  stream.push(frames.next());
  assert.deepEqual(seen, [1, 2, 3, 7, 8]);
  assert.equal(viewer.dropped, 3);
});

test('a slow viewer does not hold back the others', () => {
  const stream = new DeviceStream('device');
  const frames = new Frames();
  stream.push(frames.next(true));
  const slow: number[] = [];
  const fast: number[] = [];
  stream.view((frame) => slow.push(frame.sequence), { maxLag: 1 });
  stream.view((frame) => fast.push(frame.sequence));
  for (let index = 0; index < 4; index += 1) stream.push(frames.next());
  assert.deepEqual(slow, [1, 2]);
  assert.deepEqual(fast, [1, 2, 3, 4, 5]);
});

test('ending a stream closes its viewers and reports why', () => {
  const stream = new DeviceStream('device');
  const frames = new Frames();
  const seen: number[] = [];
  const reasons: string[] = [];
  const viewer = stream.view((frame) => seen.push(frame.sequence));
  stream.onEnd((reason) => reasons.push(reason));
  stream.end('released');
  stream.end('again');
  stream.push(frames.next(true));
  assert.deepEqual(seen, []);
  assert.deepEqual(reasons, ['released']);
  assert.equal(viewer.closed, true);
  assert.equal(stream.view(() => undefined).closed, true);
});

test('a closed viewer leaves the stream', () => {
  const stream = new DeviceStream('device');
  const viewer = stream.view(() => undefined);
  assert.equal(stream.viewerCount, 1);
  viewer.close();
  assert.equal(stream.viewerCount, 0);
});

test('a group that never ends is not kept for replay', () => {
  const stream = new DeviceStream('device');
  const frames = new Frames();
  stream.push(frames.next(true));
  for (let index = 0; index <= DeviceStream.GROUP_FRAMES; index += 1) stream.push(frames.next());
  const seen: number[] = [];
  stream.view((frame) => seen.push(frame.sequence));
  assert.deepEqual(seen, []);
});

test('a viewer with nothing to start from asks for a keyframe, once until it has one', () => {
  const stream = new DeviceStream('device');
  const frames = new Frames();
  let asked = 0;
  stream.onStarved = () => {
    asked += 1;
  };
  stream.push(frames.next());
  const seen: number[] = [];
  const viewer = stream.view((frame) => seen.push(frame.sequence), { maxLag: 2 });
  assert.equal(asked, 1);
  stream.push(frames.next());
  assert.equal(asked, 1);
  stream.push(frames.next(true));
  stream.push(frames.next());
  stream.push(frames.next());
  stream.push(frames.next());
  assert.deepEqual(seen, [3, 4]);
  assert.equal(asked, 1);
  viewer.acknowledge(4);
  assert.equal(asked, 2);
  viewer.acknowledge(4);
  stream.push(frames.next());
  assert.equal(asked, 2);
  stream.push(frames.next(true));
  assert.deepEqual(seen, [3, 4, 8]);

  const late: number[] = [];
  stream.view((frame) => late.push(frame.sequence));
  assert.deepEqual(late, [8]);
  assert.equal(asked, 2);
});

test('the body of a device is kept for late listeners and told once per change', () => {
  const stream = new DeviceStream('device');
  const body = {
    image: 'iVBORw0KGgoBODY',
    width: 1040,
    height: 1424,
    screen: { x: 52, y: 40, width: 932, height: 1356 },
    radii: [16, 118, 118, 16],
    basis: 1856,
  };
  const told: number[][] = [];
  const stop = stream.onBezel((bezel) => told.push(bezel.radii));
  stream.setBezel(body);
  stream.setBezel({ ...body, screen: { ...body.screen }, radii: [...body.radii] });
  stream.setBezel({ ...body, radii: [118, 118, 118, 118] });
  assert.deepEqual(told, [
    [16, 118, 118, 16],
    [118, 118, 118, 118],
  ]);
  assert.deepEqual(stream.bezel?.radii, [118, 118, 118, 118]);
  stop();
  stream.setBezel(body);
  assert.equal(told.length, 2);
  stream.end('gone');
  stream.setBezel({ ...body, basis: null });
  assert.equal(stream.bezel?.basis, 1856);
});
