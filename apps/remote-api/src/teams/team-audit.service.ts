import { Inject, Injectable } from '@nestjs/common';
import { CloudDatabase, type CloudTransaction } from '../database/cloud-database';
import { TeamAuditRepository } from './team-audit.repository';

@Injectable()
export class TeamAudit {
  constructor(@Inject(CloudDatabase) private readonly database: CloudDatabase) {}

  async record(teamId: string, actor: string, action: string, target: string, tx?: CloudTransaction): Promise<void> {
    await this.database.query((db) => TeamAuditRepository.write(db, { teamId, actor, action, target }), tx);
  }
}
