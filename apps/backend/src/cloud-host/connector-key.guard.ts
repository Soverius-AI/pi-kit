import { type CanActivate, type ExecutionContext, Injectable, NotFoundException } from '@nestjs/common';
import type { Request } from 'express';
import { ConnectorKey } from './connector-key';

@Injectable()
export class ConnectorKeyGuard implements CanActivate {
  constructor(private readonly key: ConnectorKey) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.key.matches(context.switchToHttp().getRequest<Request>().get(ConnectorKey.HEADER)))
      throw new NotFoundException();
    return true;
  }
}
