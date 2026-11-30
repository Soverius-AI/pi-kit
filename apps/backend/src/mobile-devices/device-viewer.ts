import { randomUUID } from 'node:crypto';
import type { MobileDeviceStreamEvent } from '@pi-kit/protocol';
import type { DeviceControl } from './device-control';
import type { MobileDevicesHost } from './mobile-devices.service';

type DeviceStream = Awaited<ReturnType<MobileDevicesHost['watch']>>;

export class DeviceViewer {
  readonly id = randomUUID();
  private open = true;
  private readonly subscriptions: (() => void)[];
  private readonly frames: ReturnType<DeviceStream['view']>;

  constructor(
    stream: DeviceStream,
    control: DeviceControl,
    private readonly write: (event: MobileDeviceStreamEvent) => void,
    readonly remote: boolean,
    maxLag: number,
    private readonly closed: () => void,
  ) {
    write({ type: 'ready', viewer: this.id });
    write({ type: 'driver', driver: control.driver });
    if (stream.bezel) write({ type: 'bezel', ...stream.bezel });
    write({ type: 'postures', ...stream.postures });
    this.subscriptions = [
      stream.onBezel((bezel) => this.open && write({ type: 'bezel', ...bezel })),
      control.onChange((driver) => this.open && write({ type: 'driver', driver })),
      stream.onPostures((postures) => this.open && write({ type: 'postures', ...postures })),
      stream.onEnd((reason) => this.end(reason)),
    ];
    this.frames = stream.view(
      (frame) =>
        this.open &&
        write({
          type: 'frame',
          sequence: frame.sequence,
          codec: frame.codec,
          keyframe: frame.keyframe,
          capturedAt: frame.capturedAt,
          data: Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength).toString('base64'),
        }),
      { maxLag },
    );
  }

  acknowledge(sequence: number): void {
    this.frames.acknowledge(sequence);
  }

  stopFrames(): void {
    this.frames.close();
  }

  end(reason: string): void {
    if (!this.open) return;
    this.write({ type: 'end', reason });
    this.close();
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    for (const unsubscribe of this.subscriptions) unsubscribe();
    this.frames.close();
    this.closed();
  }
}
