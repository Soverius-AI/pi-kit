import type { Request } from 'express';
import { PeerProxy } from '../peers/peer-proxy';
import { PeersController } from '../peers/peers.controller';

export type MobileDevicesCallerKind = 'owner' | 'peer' | 'device';

export class MobileDevicesCaller {
  private constructor(
    readonly kind: MobileDevicesCallerKind,
    readonly id?: string,
  ) {}

  get remote(): boolean {
    return this.kind !== 'owner';
  }

  get label(): string {
    return this.kind === 'device' ? `paired device ${this.id}` : `paired instance ${this.id}`;
  }

  static of(request: Request): MobileDevicesCaller {
    const device = PeersController.device(request);
    if (device) return new MobileDevicesCaller('device', device);
    const peer = request.headers[PeerProxy.CALLER_HEADER];
    return typeof peer === 'string' && peer ? new MobileDevicesCaller('peer', peer) : new MobileDevicesCaller('owner');
  }
}
