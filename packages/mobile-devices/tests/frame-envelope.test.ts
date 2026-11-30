import test from 'node:test';
import assert from 'node:assert/strict';
import { FrameEnvelope } from '../lib/frame-envelope.js';

test('an H.264 keyframe round-trips through the envelope', () => {
  const payload = Uint8Array.from([0, 0, 0, 1, 0x27, 0x42]);
  const parsed = FrameEnvelope.parse(
    FrameEnvelope.wrap({ codec: 'h264', keyframe: true, capturedAt: 1_700_000_000_123, payload }),
  );
  assert.deepEqual(parsed, { codec: 'h264', keyframe: true, capturedAt: 1_700_000_000_123, payload });
});

test('a delta frame is not a keyframe and a JPEG always is', () => {
  const payload = Uint8Array.from([1, 2, 3]);
  const delta = FrameEnvelope.parse(FrameEnvelope.wrap({ codec: 'h264', keyframe: false, capturedAt: 5, payload }));
  const jpeg = FrameEnvelope.parse(FrameEnvelope.wrap({ codec: 'jpeg', keyframe: false, capturedAt: 5, payload }));
  assert.equal(delta?.keyframe, false);
  assert.equal(jpeg?.codec, 'jpeg');
  assert.equal(jpeg?.keyframe, true);
});

test('audio, foreign and truncated frames are ignored', () => {
  const frame = FrameEnvelope.wrap({ codec: 'h264', keyframe: true, capturedAt: 1, payload: Uint8Array.from([1]) });
  const audio = Uint8Array.from(frame);
  audio[5] = 0b100;
  const foreign = Uint8Array.from(frame);
  foreign[0] = 0x58;
  const versioned = Uint8Array.from(frame);
  versioned[4] = 2;
  assert.equal(FrameEnvelope.parse(audio), undefined);
  assert.equal(FrameEnvelope.parse(foreign), undefined);
  assert.equal(FrameEnvelope.parse(versioned), undefined);
  assert.equal(FrameEnvelope.parse(frame.subarray(0, FrameEnvelope.HEADER_BYTES)), undefined);
});

test('the payload is read from a view with an offset', () => {
  const frame = FrameEnvelope.wrap({ codec: 'h264', keyframe: true, capturedAt: 77, payload: Uint8Array.from([4, 5]) });
  const shifted = new Uint8Array(frame.length + 3);
  shifted.set(frame, 3);
  const parsed = FrameEnvelope.parse(shifted.subarray(3));
  assert.equal(parsed?.capturedAt, 77);
  assert.deepEqual([...(parsed?.payload ?? [])], [4, 5]);
});
