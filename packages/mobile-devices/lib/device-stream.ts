import {
  MobileDevicePose,
  type MobileDeviceBezel,
  type MobileDeviceFrame,
  type MobileDevicePostures,
} from './protocol.js';

export interface DeviceStreamViewerOptions {
  maxLag?: number;
}

export class DeviceStreamViewer {
  private readonly unacknowledged: number[] = [];
  private skipping = true;
  private open = true;
  private asked = false;
  dropped = 0;

  constructor(
    private readonly sink: (frame: MobileDeviceFrame) => void,
    private readonly maxLag: number,
    private readonly detach: (viewer: DeviceStreamViewer) => void,
    private readonly starved: () => void,
  ) {}

  get closed(): boolean {
    return !this.open;
  }

  get lag(): number {
    return this.unacknowledged.length;
  }

  acknowledge(sequence: number): void {
    while (this.unacknowledged.length > 0 && (this.unacknowledged[0] as number) <= sequence)
      this.unacknowledged.shift();
    if (this.open && this.skipping && !this.asked && this.unacknowledged.length < this.maxLag) {
      this.asked = true;
      this.starved();
    }
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.unacknowledged.length = 0;
    this.detach(this);
  }

  offer(frame: MobileDeviceFrame): void {
    if (!this.open) return;
    const lagging = this.unacknowledged.length >= this.maxLag;
    if (!lagging && this.skipping && !frame.keyframe && !this.asked) {
      this.asked = true;
      this.starved();
    }
    if (lagging) {
      this.skipping = true;
      this.asked = false;
    }
    if (this.skipping && (lagging || !frame.keyframe)) {
      this.dropped += 1;
      return;
    }
    this.skipping = false;
    this.asked = false;
    if (Number.isFinite(this.maxLag)) this.unacknowledged.push(frame.sequence);
    this.sink(frame);
  }

  replay(frames: readonly MobileDeviceFrame[]): void {
    for (const frame of frames) this.sink(frame);
    this.skipping = frames.length === 0;
    this.asked = this.skipping;
    if (this.skipping) this.starved();
  }
}

export class DeviceStream {
  static readonly GROUP_FRAMES = 900;
  static readonly GROUP_BYTES = 24 * 1024 * 1024;
  private group: MobileDeviceFrame[] = [];
  private groupBytes = 0;
  private readonly viewers = new Set<DeviceStreamViewer>();
  private ended = false;
  private readonly endListeners = new Set<(reason: string) => void>();
  private readonly postureListeners = new Set<(postures: MobileDevicePostures) => void>();
  private readonly bezelListeners = new Set<(bezel: MobileDeviceBezel) => void>();
  onStarved: (() => void) | undefined;
  private currentPostures: MobileDevicePostures = MobileDevicePose.NONE;
  private currentBezel: MobileDeviceBezel | undefined;

  constructor(readonly deviceId: string) {}

  get postures(): MobileDevicePostures {
    return this.currentPostures;
  }

  setPostures(postures: MobileDevicePostures): void {
    if (this.ended) return;
    this.currentPostures = postures;
    for (const listener of this.postureListeners) listener(postures);
  }

  onPostures(listener: (postures: MobileDevicePostures) => void): () => void {
    this.postureListeners.add(listener);
    return () => this.postureListeners.delete(listener);
  }

  get bezel(): MobileDeviceBezel | undefined {
    return this.currentBezel;
  }

  setBezel(bezel: MobileDeviceBezel): void {
    if (this.ended || JSON.stringify(bezel) === JSON.stringify(this.currentBezel)) return;
    this.currentBezel = bezel;
    for (const listener of this.bezelListeners) listener(bezel);
  }

  onBezel(listener: (bezel: MobileDeviceBezel) => void): () => void {
    this.bezelListeners.add(listener);
    return () => this.bezelListeners.delete(listener);
  }

  get viewerCount(): number {
    return this.viewers.size;
  }

  get closed(): boolean {
    return this.ended;
  }

  push(frame: MobileDeviceFrame): void {
    if (this.ended) return;
    if (frame.keyframe) {
      this.group = [];
      this.groupBytes = 0;
    }
    if (this.group.length > 0 || frame.keyframe) {
      this.group.push(frame);
      this.groupBytes += frame.data.length;
      if (this.group.length > DeviceStream.GROUP_FRAMES || this.groupBytes > DeviceStream.GROUP_BYTES) {
        this.group = [];
        this.groupBytes = 0;
      }
    }
    for (const viewer of this.viewers) viewer.offer(frame);
  }

  view(sink: (frame: MobileDeviceFrame) => void, options: DeviceStreamViewerOptions = {}): DeviceStreamViewer {
    const viewer = new DeviceStreamViewer(
      sink,
      options.maxLag ?? Number.POSITIVE_INFINITY,
      (gone) => this.viewers.delete(gone),
      () => this.onStarved?.(),
    );
    if (this.ended) {
      viewer.close();
      return viewer;
    }
    this.viewers.add(viewer);
    viewer.replay(this.group);
    return viewer;
  }

  onEnd(listener: (reason: string) => void): () => void {
    this.endListeners.add(listener);
    return () => this.endListeners.delete(listener);
  }

  end(reason: string): void {
    if (this.ended) return;
    this.ended = true;
    for (const viewer of [...this.viewers]) viewer.close();
    this.group = [];
    this.groupBytes = 0;
    for (const listener of this.endListeners) listener(reason);
    this.endListeners.clear();
    this.postureListeners.clear();
    this.bezelListeners.clear();
  }
}
