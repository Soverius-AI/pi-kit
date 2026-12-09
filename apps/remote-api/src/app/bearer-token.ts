import { RemoteCapabilityTokenSchema } from '@pi-kit/remote-protocol';

export class BearerToken {
  static read(authorization: string | undefined): string | undefined {
    return authorization?.match(/^Bearer (\S+)$/)?.[1];
  }

  static capability(authorization: string | undefined): string | undefined {
    const token = RemoteCapabilityTokenSchema.safeParse(BearerToken.read(authorization));
    return token.success ? token.data : undefined;
  }
}
