import type { MobileDeviceCodec } from './protocol.js';

export interface EnvelopedFrame {
  codec: MobileDeviceCodec;
  keyframe: boolean;
  capturedAt: number;
  payload: Uint8Array;
}

export class FrameEnvelope {
  static readonly HEADER_BYTES = 22;
  private static readonly MAGIC = [0x54, 0x46, 0x46, 0x45];
  private static readonly VERSION = 1;
  private static readonly H264 = 0b001;
  private static readonly KEYFRAME = 0b010;
  private static readonly AUDIO = 0b100;

  static parse(data: Uint8Array): EnvelopedFrame | undefined {
    if (data.length <= FrameEnvelope.HEADER_BYTES) return undefined;
    if (FrameEnvelope.MAGIC.some((byte, index) => data[index] !== byte)) return undefined;
    if (data[4] !== FrameEnvelope.VERSION) return undefined;
    const flags = data[5] ?? 0;
    if (flags & FrameEnvelope.AUDIO) return undefined;
    const h264 = (flags & FrameEnvelope.H264) !== 0;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return {
      codec: h264 ? 'h264' : 'jpeg',
      keyframe: h264 ? (flags & FrameEnvelope.KEYFRAME) !== 0 : true,
      capturedAt: Number(view.getBigUint64(6)),
      payload: data.subarray(FrameEnvelope.HEADER_BYTES),
    };
  }

  static wrap(frame: EnvelopedFrame): Uint8Array {
    const data = new Uint8Array(FrameEnvelope.HEADER_BYTES + frame.payload.length);
    data.set(FrameEnvelope.MAGIC, 0);
    data[4] = FrameEnvelope.VERSION;
    data[5] = frame.codec === 'h264' ? FrameEnvelope.H264 | (frame.keyframe ? FrameEnvelope.KEYFRAME : 0) : 0;
    const view = new DataView(data.buffer);
    view.setBigUint64(6, BigInt(frame.capturedAt));
    view.setBigUint64(14, BigInt(frame.capturedAt));
    data.set(frame.payload, FrameEnvelope.HEADER_BYTES);
    return data;
  }
}
