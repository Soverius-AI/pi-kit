export class CloudOrigin {
  static readonly hosted = 'https://cloud.pi-kit.dev';

  static parse(this: void, value: unknown): string | undefined {
    if (typeof value !== 'string' || value.length > 2048) return undefined;
    const input = value.trim();
    if (!/^https:\/\/[^\s/@?#\\]+\/?$/i.test(input)) return undefined;
    try {
      return new URL(input).origin;
    } catch {
      return undefined;
    }
  }
}

export const parseCloudOrigin = CloudOrigin.parse;
