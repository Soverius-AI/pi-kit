import { type CanActivate, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { CloudLink } from '../cloud-host/cloud-link';

@Injectable()
export class CloudWorkspaceEnabledGuard implements CanActivate {
  constructor(@Inject(CloudLink) private readonly link: Pick<CloudLink, 'current'>) {}

  canActivate(): boolean {
    if (!this.link.current.workspace) throw new NotFoundException();
    return true;
  }
}
