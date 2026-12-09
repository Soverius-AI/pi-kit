import { Inject, Injectable } from '@nestjs/common';
import type { CloudErrorCode } from '@pi-kit/remote-protocol';
import { CloudConfig } from '../app/cloud-config';
import { CloudProblem } from '../app/cloud-problem';
import { TeamVault } from './team-vault';

export type { TeamVault };

@Injectable()
export class TeamVaultService {
  readonly current: TeamVault | undefined;

  constructor(@Inject(CloudConfig) config: CloudConfig) {
    const { keyring, previous } = config.teamKeys;
    this.current = TeamVault.configure(keyring, previous);
  }

  require(code: CloudErrorCode, unavailable: string): TeamVault {
    if (!this.current) throw CloudProblem.unavailable(code, unavailable);
    return this.current;
  }
}
