import type { MobileDeviceFrame } from '@pi-kit/mobile-devices/data';
import { DeviceScreenRenderer } from './device-screen-renderer';

interface FakeOutput {
  displayWidth: number;
  displayHeight: number;
  timestamp: number;
  close: () => void;
}

class FakeDecoder {
  static instances: FakeDecoder[] = [];
  state: 'unconfigured' | 'configured' | 'closed' = 'unconfigured';
  decodeQueueSize = 0;
  configured: { codec: string; optimizeForLatency?: boolean } | undefined;
  readonly decoded: { type: string; timestamp: number }[] = [];

  constructor(readonly init: { output: (frame: FakeOutput) => void; error: (error: Error) => void }) {
    FakeDecoder.instances.push(this);
  }

  configure(config: { codec: string; optimizeForLatency?: boolean }): void {
    this.configured = config;
    this.state = 'configured';
  }

  decode(chunk: { type: string; timestamp: number }): void {
    this.decoded.push({ type: chunk.type, timestamp: chunk.timestamp });
  }

  close(): void {
    this.state = 'closed';
  }
}

describe('DeviceScreenRenderer', () => {
  const key = Uint8Array.from([0, 0, 0, 1, 0x27, 0x42, 0x00, 0x1f, 0xaa, 0xbb]);
  const delta = Uint8Array.from([0, 0, 0, 1, 0x21, 0x10, 0x20, 0x30, 0x40, 0x50]);
  const frame = (sequence: number, keyframe: boolean): MobileDeviceFrame => ({
    sequence,
    codec: 'h264',
    keyframe,
    capturedAt: sequence,
    data: keyframe ? key : delta,
  });
  let rendered: number[];
  let errors: string[];
  let canvas: HTMLCanvasElement;

  const renderer = (): DeviceScreenRenderer =>
    new DeviceScreenRenderer(
      canvas,
      (sequence) => rendered.push(sequence),
      (message) => errors.push(message),
    );
  const decoder = (): FakeDecoder => FakeDecoder.instances.at(-1) as FakeDecoder;

  beforeEach(() => {
    FakeDecoder.instances = [];
    rendered = [];
    errors = [];
    canvas = document.createElement('canvas');
    vi.stubGlobal('VideoDecoder', FakeDecoder);
    vi.stubGlobal(
      'EncodedVideoChunk',
      class {
        readonly type: string;
        readonly timestamp: number;
        constructor(init: { type: string; timestamp: number }) {
          this.type = init.type;
          this.timestamp = init.timestamp;
        }
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('knows whether this window can decode video', () => {
    expect(DeviceScreenRenderer.supported()).toBe(true);
    vi.stubGlobal('VideoDecoder', undefined);
    expect(DeviceScreenRenderer.supported()).toBe(false);
  });

  it('waits for a keyframe, configures the decoder from it and decodes what follows', () => {
    const screen = renderer();
    screen.push(frame(1, false));
    expect(FakeDecoder.instances).toHaveLength(0);
    screen.push(frame(2, true));
    screen.push(frame(3, false));
    expect(decoder().configured).toEqual({ codec: 'avc1.42001f', optimizeForLatency: true });
    expect(decoder().decoded).toEqual([
      { type: 'key', timestamp: 2 },
      { type: 'delta', timestamp: 3 },
    ]);
  });

  it('sizes the canvas to the picture and reports the frame it drew', () => {
    const screen = renderer();
    screen.push(frame(7, true));
    const close = vi.fn();
    decoder().init.output({ displayWidth: 1206, displayHeight: 2622, timestamp: 7, close });
    expect([canvas.width, canvas.height]).toEqual([1206, 2622]);
    expect(rendered).toEqual([7]);
    expect(close).toHaveBeenCalled();
  });

  it('draws a turned picture upright', () => {
    const transforms: number[][] = [];
    const context = {
      setTransform: (...matrix: number[]) => transforms.push(matrix),
      drawImage: vi.fn(),
      clearRect: vi.fn(),
    };
    vi.spyOn(canvas, 'getContext').mockReturnValue(context as never);
    const screen = renderer();
    screen.rotation = 90;
    screen.push(frame(1, true));
    const output = { displayWidth: 896, displayHeight: 1280, timestamp: 1, close: vi.fn() };
    decoder().init.output(output);
    expect([canvas.width, canvas.height]).toEqual([1280, 896]);
    expect(transforms[1]).toEqual([0, 1, -1, 0, 1280, 0]);
    expect(context.drawImage).toHaveBeenCalledWith(output, 0, 0, 896, 1280);
    screen.rotation = 0;
    decoder().init.output({ ...output, timestamp: 2 });
    expect([canvas.width, canvas.height]).toEqual([896, 1280]);
    expect(rendered).toEqual([1, 2]);
  });

  it('skips ahead to the next keyframe when the decoder falls behind', () => {
    const screen = renderer();
    screen.push(frame(1, true));
    decoder().decodeQueueSize = DeviceScreenRenderer.MAX_QUEUE + 1;
    screen.push(frame(2, false));
    decoder().decodeQueueSize = 0;
    screen.push(frame(3, false));
    screen.push(frame(4, true));
    expect(decoder().decoded.map((chunk) => chunk.timestamp)).toEqual([1, 4]);
    expect(FakeDecoder.instances).toHaveLength(1);
  });

  it('starts over with a new decoder after an error, at the next keyframe', () => {
    const screen = renderer();
    screen.push(frame(1, true));
    const first = decoder();
    first.init.error(new Error('decode failed'));
    expect(errors).toEqual(['decode failed']);
    screen.push(frame(2, false));
    screen.push(frame(3, true));
    expect(FakeDecoder.instances).toHaveLength(2);
    expect(decoder().decoded).toEqual([{ type: 'key', timestamp: 3 }]);
  });

  it('closes the decoder on reset and when disposed, and draws nothing afterwards', () => {
    const screen = renderer();
    screen.push(frame(1, true));
    const first = decoder();
    screen.reset();
    expect(first.state).toBe('closed');
    screen.push(frame(2, false));
    screen.push(frame(3, true));
    const second = decoder();
    screen.dispose();
    expect(second.state).toBe('closed');
    const close = vi.fn();
    second.init.output({ displayWidth: 10, displayHeight: 10, timestamp: 3, close });
    expect(rendered).toEqual([]);
    expect(close).toHaveBeenCalled();
    screen.push(frame(4, true));
    expect(FakeDecoder.instances).toHaveLength(2);
  });
});
