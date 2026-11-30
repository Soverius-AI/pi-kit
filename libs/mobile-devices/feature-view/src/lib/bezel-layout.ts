import type { MobileDeviceBezel, MobileDeviceRotation } from '@pi-kit/protocol';

export interface BezelBox {
  width: number;
  height: number;
}

export class BezelLayout {
  private constructor(
    readonly image: string,
    readonly width: number,
    readonly height: number,
    readonly art: BezelBox,
    readonly screen: BezelBox & { left: number; top: number },
    readonly corners: string,
  ) {}

  static of(bezel: MobileDeviceBezel, rotation: MobileDeviceRotation, box: BezelBox): BezelLayout | undefined {
    const hole = bezel.screen;
    const sizes = [box.width, box.height, bezel.width, bezel.height, hole.width, hole.height];
    if (!sizes.every((size) => Number.isFinite(size) && size > 0)) return undefined;
    const quarters = rotation / 90;
    const turned = quarters % 2 === 1;
    const width = turned ? bezel.height : bezel.width;
    const height = turned ? bezel.width : bezel.height;
    const right = bezel.width - hole.x - hole.width;
    const bottom = bezel.height - hole.y - hole.height;
    const [left, top] = (
      [
        [hole.x, hole.y],
        [bottom, hole.x],
        [right, bottom],
        [hole.y, right],
      ] as const
    )[quarters] ?? [hole.x, hole.y];
    const across = turned ? hole.height : hole.width;
    const down = turned ? hole.width : hole.height;
    const radii = [0, 1, 2, 3].map((corner) => bezel.radii[(corner + 4 - quarters) % 4] ?? 0);
    const scale = Math.min(
      box.width / width,
      box.height / height,
      bezel.basis ? Math.min(box.width, box.height) / bezel.basis : Number.POSITIVE_INFINITY,
    );
    const share = (part: number, whole: number): number => Math.round((part / whole) * 100_000) / 1000;
    return new BezelLayout(
      `data:image/png;base64,${bezel.image}`,
      Math.floor(width * scale),
      Math.floor(height * scale),
      { width: share(bezel.width, width), height: share(bezel.height, height) },
      { left: share(left, width), top: share(top, height), width: share(across, width), height: share(down, height) },
      `${radii.map((radius) => `${share(radius, across)}%`).join(' ')} / ${radii.map((radius) => `${share(radius, down)}%`).join(' ')}`,
    );
  }
}
