import { Inject, Injectable } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import { CONNECTOR_KEY_HEADER } from '../contract';
import { CloudLink } from './cloud-link';

@Injectable()
export class ConnectorKey {
  static readonly HEADER = CONNECTOR_KEY_HEADER;

  constructor(@Inject(CloudLink) private readonly link: Pick<CloudLink, 'current'>) {}

  matches(given: string | undefined): boolean {
    const expected = this.link.current.host?.key;
    return !!expected && !!given && timingSafeEqual(ConnectorKey.digest(given), ConnectorKey.digest(expected));
  }

  private static digest(value: string): Buffer {
    return createHash('sha256').update(value).digest();
  }
}
