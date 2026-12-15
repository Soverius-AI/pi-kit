import { Body, Controller, Header, Headers, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { LOCAL_USAGE_DAYS, LocalUsageBatchSchema, RemoteTeamIdSchema, UsageDateRange } from '@pi-kit/remote-protocol';
import { BearerToken } from '../app/bearer-token';
import { CloudProblem } from '../app/cloud-problem';
import { TeamHosts } from '../teams/team-hosts.service';
import { UsageLedger } from '../usage/usage-ledger';

@Controller('api/remote/cloud/hosts/:id')
export class HostUsageController {
  constructor(
    @Inject(TeamHosts) private readonly hosts: TeamHosts,
    @Inject(UsageLedger) private readonly ledger: UsageLedger,
  ) {}

  @Post('local-usage')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async record(
    @Param('id') id: string,
    @Headers('authorization') authorization: string | undefined,
    @Body() body: unknown,
  ) {
    const key = BearerToken.capability(authorization);
    const host = key && RemoteTeamIdSchema.safeParse(id).success && (await this.hosts.authenticate(id, key));
    if (!host) throw CloudProblem.unauthorized('host.key-invalid');
    const batch = LocalUsageBatchSchema.safeParse(body);
    const today = UsageDateRange.dayAt(Date.now());
    const earliest = UsageDateRange.offset(today, 1 - LOCAL_USAGE_DAYS);
    if (!batch.success || batch.data.some((row) => row.day < earliest || row.day > today))
      throw CloudProblem.badRequest('host.receipt-invalid', 'Invalid local usage report.');
    await this.ledger.recordLocal(host, batch.data);
  }
}
