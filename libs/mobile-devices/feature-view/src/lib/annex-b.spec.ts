import { AnnexB } from './annex-b';

describe('AnnexB', () => {
  it('reads the codec from the sequence parameter set, behind either start code', () => {
    expect(AnnexB.codec(Uint8Array.from([0, 0, 0, 1, 0x27, 0x42, 0x00, 0x1f, 0xab, 0xcd]))).toBe('avc1.42001f');
    expect(AnnexB.codec(Uint8Array.from([0, 0, 1, 0x67, 0x64, 0x00, 0x28, 0xac, 0x00]))).toBe('avc1.640028');
  });

  it('finds the parameter set after other units', () => {
    const data = Uint8Array.from([0, 0, 0, 1, 0x09, 0xf0, 0, 0, 0, 1, 0x27, 0x4d, 0x40, 0x29, 0xff, 0x00]);
    expect(AnnexB.codec(data)).toBe('avc1.4d4029');
  });

  it('answers nothing for a frame without one', () => {
    expect(AnnexB.codec(Uint8Array.from([0, 0, 0, 1, 0x21, 0x9a, 0x00, 0x10, 0x20, 0x30]))).toBeUndefined();
    expect(AnnexB.codec(Uint8Array.from([1, 2, 3]))).toBeUndefined();
  });
});
