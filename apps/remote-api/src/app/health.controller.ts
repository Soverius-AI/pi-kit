import { CloudProblem } from './cloud-problem';
import { Controller, Get, Inject } from '@nestjs/common';
import { CloudDatabase } from '../database/cloud-database';

@Controller()
export class HealthController {
  constructor(@Inject(CloudDatabase) private readonly database: CloudDatabase) {}

  @Get('healthz')
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get('readyz')
  async ready(): Promise<{ status: 'ready' }> {
    if (!(await this.database.ready()))
      throw CloudProblem.unavailable('team.database-unavailable', 'The team database is unavailable.');
    return { status: 'ready' };
  }
}
