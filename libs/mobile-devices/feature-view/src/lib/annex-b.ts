export class AnnexB {
  private static readonly SPS = 7;

  static codec(data: Uint8Array): string | undefined {
    for (let index = 0; index + 6 < data.length; index += 1) {
      if (data[index] !== 0 || data[index + 1] !== 0) continue;
      const header =
        data[index + 2] === 1 ? index + 3 : data[index + 2] === 0 && data[index + 3] === 1 ? index + 4 : -1;
      if (header === -1 || ((data[header] as number) & 0x1f) !== AnnexB.SPS) continue;
      return `avc1.${[data[header + 1], data[header + 2], data[header + 3]]
        .map((byte) => (byte as number).toString(16).padStart(2, '0'))
        .join('')}`;
    }
    return undefined;
  }
}
