import type { MobileDeviceBezel } from '../protocol.js';

export class DeviceBezel {
  private static readonly PNG = 'iVBORw0KGgo';
  private static readonly MAX_IMAGE_CHARS = 4_000_000;
  private static readonly CORNERS = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'] as const;

  static read(payload: unknown): MobileDeviceBezel | undefined {
    const chrome = (payload ?? {}) as Record<string, unknown>;
    const hole = (chrome['screenRect'] ?? {}) as Record<string, unknown>;
    const image = chrome['framePng'];
    const sizes = [chrome['compositeWidth'], chrome['compositeHeight'], hole['width'], hole['height']];
    const offsets = [hole['x'], hole['y']];
    if (typeof image !== 'string' || !image.startsWith(DeviceBezel.PNG)) return undefined;
    if (image.length > DeviceBezel.MAX_IMAGE_CHARS) return undefined;
    if (
      !sizes.every((size) => DeviceBezel.length(size) > 0) ||
      !offsets.every((offset) => DeviceBezel.length(offset) >= 0)
    )
      return undefined;
    const [width, height, across, down] = sizes as [number, number, number, number];
    const [x, y] = offsets as [number, number];
    if (x + across > width || y + down > height) return undefined;
    const radius = Math.max(0, DeviceBezel.length(chrome['screenCornerRadius']));
    const corners = (chrome['screenCornerRadii'] ?? {}) as Record<string, unknown>;
    const basis = DeviceBezel.length(chrome['scaleBasis']);
    return {
      image,
      width,
      height,
      screen: { x, y, width: across, height: down },
      radii: DeviceBezel.CORNERS.map((corner) => {
        const own = DeviceBezel.length(corners[corner]);
        return own >= 0 ? own : radius;
      }),
      basis: basis > 0 ? basis : null,
    };
  }

  static same(one: MobileDeviceBezel | undefined, other: MobileDeviceBezel | undefined): boolean {
    return JSON.stringify(one) === JSON.stringify(other);
  }

  private static length(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : -1;
  }
}
