import type { MobileDeviceBezel } from '@pi-kit/protocol';
import { BezelLayout } from './bezel-layout';

describe('BezelLayout', () => {
  const cover: MobileDeviceBezel = {
    image: 'iVBORw0KGgoBODY',
    width: 1000,
    height: 1400,
    screen: { x: 50, y: 40, width: 900, height: 1300 },
    radii: [10, 100, 100, 10],
    basis: null,
  };

  it('fits an upright device into the space it has and places the screen inside the body', () => {
    const layout = BezelLayout.of(cover, 0, { width: 500, height: 1400 });
    expect(layout).toMatchObject({
      image: 'data:image/png;base64,iVBORw0KGgoBODY',
      width: 500,
      height: 700,
      art: { width: 100, height: 100 },
      screen: { left: 5, top: 2.857, width: 90, height: 92.857 },
    });
    expect(layout?.corners).toBe('1.111% 11.111% 11.111% 1.111% / 0.769% 7.692% 7.692% 0.769%');
  });

  it('turns the body, the place of the screen and its corners together', () => {
    const quarter = BezelLayout.of(cover, 90, { width: 1400, height: 1000 });
    expect(quarter).toMatchObject({
      width: 1400,
      height: 1000,
      art: { width: 71.429, height: 140 },
      screen: { left: 4.286, top: 5, width: 92.857, height: 90 },
    });
    expect(quarter?.corners.split(' / ')[0]).toBe('0.769% 0.769% 7.692% 7.692%');
    expect(BezelLayout.of(cover, 180, { width: 1000, height: 1400 })?.screen).toEqual({
      left: 5,
      top: 4.286,
      width: 90,
      height: 92.857,
    });
    expect(BezelLayout.of(cover, 270, { width: 1400, height: 1000 })?.screen).toEqual({
      left: 2.857,
      top: 5,
      width: 92.857,
      height: 90,
    });
  });

  it('draws every screen of a device that folds at one scale', () => {
    const folded = BezelLayout.of({ ...cover, basis: 2000 }, 0, { width: 400, height: 800 });
    expect(folded).toMatchObject({ width: 200, height: 280 });
    const unfolded = BezelLayout.of({ ...cover, width: 1400, height: 2000, basis: 2000 }, 90, {
      width: 400,
      height: 800,
    });
    expect(unfolded).toMatchObject({ width: 400, height: 280 });
  });

  it('waits for a space to draw in, and draws no body it cannot measure', () => {
    expect(BezelLayout.of(cover, 0, { width: 0, height: 300 })).toBeUndefined();
    expect(BezelLayout.of({ ...cover, width: 0 }, 0, { width: 300, height: 300 })).toBeUndefined();
    expect(
      BezelLayout.of({ ...cover, screen: { ...cover.screen, height: Number.NaN } }, 0, { width: 300, height: 300 }),
    ).toBeUndefined();
  });
});
