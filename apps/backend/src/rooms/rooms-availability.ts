import { Injectable } from '@nestjs/common';
import { ROOMS_SETTING_KEY } from '@pi-kit/protocol';
import { MetaRepository } from '../db/meta.repository';

@Injectable()
export class RoomsAvailability {
  constructor(private readonly meta: MetaRepository) {}

  async enabled(): Promise<boolean> {
    return (await this.meta.getSetting(ROOMS_SETTING_KEY)) === true;
  }
}
