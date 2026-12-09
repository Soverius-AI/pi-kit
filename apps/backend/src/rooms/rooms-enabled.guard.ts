import { type CanActivate, Injectable, NotFoundException } from '@nestjs/common';
import { RoomsAvailability } from './rooms-availability';

export const ROOMS_OFF = 'Rooms are off on this environment.';

@Injectable()
export class RoomsEnabledGuard implements CanActivate {
  constructor(private readonly availability: RoomsAvailability) {}

  async canActivate(): Promise<boolean> {
    if (await this.availability.enabled()) return true;
    throw new NotFoundException(ROOMS_OFF);
  }
}
