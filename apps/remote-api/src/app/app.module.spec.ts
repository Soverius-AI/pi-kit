import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { expect, it } from 'vitest';
import { HostConnectionsService } from '../hosts/host-connections.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RunnerAgentService } from '../runners/runner-agent.service';
import { RunnersService } from '../runners/runners.service';
import { TeamsService } from '../teams/teams.service';
import { WorkbenchService } from '../threads/workbench.service';
import { UsageLedger } from '../usage/usage-ledger';
import { AppModule } from './app.module';
import { CloudConfig } from './cloud-config';

it('wires every feature of the relay without a team database', async () => {
  const relay = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CloudConfig)
    .useValue(new CloudConfig({}))
    .compile();
  await relay.init();
  for (const service of [
    HostConnectionsService,
    NotificationsService,
    RunnerAgentService,
    RunnersService,
    TeamsService,
    WorkbenchService,
    UsageLedger,
  ])
    expect(relay.get(service, { strict: false })).toBeInstanceOf(service);
  await relay.close();
});
