import type { MobileDeviceFrame } from '@pi-kit/mobile-devices/data';
import type { MobileDeviceRotation } from '@pi-kit/protocol';
import { AnnexB } from './annex-b';

export class DeviceScreenRenderer {
  static readonly MAX_QUEUE = 12;
  private readonly context: CanvasRenderingContext2D | null;
  private decoder: VideoDecoder | undefined;
  private codec: string | undefined;
  private waitingForKeyframe = true;
  private disposed = false;
  rotation: MobileDeviceRotation = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly onRendered: (sequence: number) => void,
    private readonly onError: (message: string) => void,
  ) {
    this.context = canvas.getContext('2d');
  }

  static supported(): boolean {
    return typeof VideoDecoder === 'function' && typeof EncodedVideoChunk === 'function';
  }

  push(frame: MobileDeviceFrame): void {
    if (this.disposed) return;
    if (frame.codec === 'jpeg') {
      void this.image(frame);
      return;
    }
    if (frame.keyframe) {
      const codec = AnnexB.codec(frame.data) ?? this.codec;
      if (!codec) return;
      if (codec !== this.codec || this.decoder?.state !== 'configured') this.configure(codec);
      this.waitingForKeyframe = false;
    }
    const decoder = this.decoder;
    if (this.waitingForKeyframe || decoder?.state !== 'configured') return;
    if (decoder.decodeQueueSize > DeviceScreenRenderer.MAX_QUEUE) {
      this.waitingForKeyframe = true;
      return;
    }
    decoder.decode(
      new EncodedVideoChunk({ type: frame.keyframe ? 'key' : 'delta', timestamp: frame.sequence, data: frame.data }),
    );
  }

  reset(): void {
    this.close();
    this.waitingForKeyframe = true;
    this.context?.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  dispose(): void {
    this.disposed = true;
    this.close();
  }

  private configure(codec: string): void {
    this.close();
    const decoder = new VideoDecoder({
      output: (video) => this.draw(video, video.displayWidth, video.displayHeight, video.timestamp),
      error: (error) => {
        if (this.decoder !== decoder) return;
        this.decoder = undefined;
        this.waitingForKeyframe = true;
        this.onError(error.message);
      },
    });
    decoder.configure({ codec, optimizeForLatency: true });
    this.decoder = decoder;
    this.codec = codec;
  }

  private async image(frame: MobileDeviceFrame): Promise<void> {
    const bitmap = await createImageBitmap(new Blob([frame.data.slice()], { type: 'image/jpeg' }));
    if (!this.disposed) this.draw(bitmap, bitmap.width, bitmap.height, frame.sequence);
  }

  private draw(picture: VideoFrame | ImageBitmap, width: number, height: number, sequence: number): void {
    if (!this.disposed) {
      const turned = this.rotation === 90 || this.rotation === 270;
      const across = turned ? height : width;
      const down = turned ? width : height;
      if (this.canvas.width !== across || this.canvas.height !== down) {
        this.canvas.width = across;
        this.canvas.height = down;
      }
      const context = this.context;
      if (context) {
        context.setTransform(1, 0, 0, 1, 0, 0);
        if (this.rotation === 90) context.setTransform(0, 1, -1, 0, across, 0);
        else if (this.rotation === 180) context.setTransform(-1, 0, 0, -1, across, down);
        else if (this.rotation === 270) context.setTransform(0, -1, 1, 0, 0, down);
        context.drawImage(picture, 0, 0, width, height);
        context.setTransform(1, 0, 0, 1, 0, 0);
      }
      this.onRendered(sequence);
    }
    picture.close();
  }

  private close(): void {
    const decoder = this.decoder;
    this.decoder = undefined;
    if (decoder && decoder.state !== 'closed') decoder.close();
  }
}
