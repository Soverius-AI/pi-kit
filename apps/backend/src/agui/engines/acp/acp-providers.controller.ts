import { Body, Controller, Get, Inject, Param, Post, HttpCode } from '@nestjs/common';
import { ApiOperation, ApiTags, ApiParam } from '@nestjs/swagger';
import { customAcpAgents } from '@pi-kit/service-host';
import { AcpSessions } from './acp-agent';
import {
  AcpActivitySchema,
  type AcpActivity,
  AcpTaskActionSchema,
  type AcpTaskAction,
  HarnessOptionSchema,
  type HarnessOption,
  acpProviderRegistry,
  AcpProviderStatusSchema,
  type AcpProviderStatus,
} from '@pi-kit/protocol';
import type { BackendConfig } from '../../../app/config';
import { CONFIG } from '../../../app/config.token';
import { Responds } from '../../../contract';
import { RunPolicyScope } from '../../../pi/run-policy';
import { acpExecutable } from './acp-process';

@ApiTags('settings')
@Controller('acp')
export class AcpProvidersController {
  constructor(
    @Inject(CONFIG) private readonly config: BackendConfig,
    private readonly sessions: AcpSessions,
  ) {}

  @Post('threads/:id/options')
  @HttpCode(200)
  @ApiParam({ name: 'id', type: String })
  @ApiOperation({
    summary: 'Read local agent options',
    description:
      'Opens the selected, trusted ACP session and returns its advertised composer options without sending a prompt.',
  })
  @Responds(HarnessOptionSchema, { array: true })
  options(@Param('id') id: string): Promise<HarnessOption[]> {
    return this.sessions.options(id);
  }

  @Get('threads/:id/activity')
  @ApiParam({ name: 'id', type: String })
  @ApiOperation({
    summary: 'Read local ACP activity',
    description: 'The current session’s slash commands and announced subagents, without launching an agent.',
  })
  @Responds(AcpActivitySchema)
  activity(@Param('id') id: string): AcpActivity {
    return this.sessions.activity(id);
  }

  @Post('threads/:id/activity/:task')
  @HttpCode(200)
  @ApiParam({ name: 'id', type: String })
  @ApiParam({ name: 'task', type: String })
  @ApiOperation({
    summary: 'Act on a background ACP task',
    description: 'Stop cancellable work or answer a pending permission request on the local host.',
  })
  @Responds(AcpActivitySchema)
  async taskAction(
    @Param('id') id: string,
    @Param('task') task: string,
    @Body({ schema: AcpTaskActionSchema }) action: AcpTaskAction,
  ): Promise<AcpActivity> {
    await this.sessions.act(id, task, action);
    return this.sessions.activity(id);
  }

  @Get('providers')
  @ApiOperation({
    summary: 'Detect local ACP adapters',
    description:
      'Checks the host for known adapter executables without launching them, reading credentials or exposing paths.',
  })
  @Responds(AcpProviderStatusSchema, { array: true })
  list(): AcpProviderStatus[] {
    RunPolicyScope.assertLocal(this.config);
    return [...acpProviderRegistry.list(), ...customAcpAgents(this.config.dataDir)].map((provider) => ({
      id: provider.id,
      installed: !!acpExecutable(provider),
    }));
  }
}
