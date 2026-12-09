import { BadRequestException, Body, ConflictException, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { ModelListSchema, type ModelList } from '@pi-kit/protocol';
import {
  CloudChatSupportSchema,
  RemoteModelsCommandSchema,
  RemoteSetModelCommandSchema,
  RemoteTeamPolicySchema,
} from '@pi-kit/remote-protocol';
import { z } from 'zod';
import { CONNECTOR_KEY_SECURITY, Fails, Responds } from '../contract';
import { PiSessionService } from '../pi/pi-session.service';
import { ThreadsService } from '../threads/threads.service';
import { CloudRunPolicy } from './cloud-run-policy';
import { ConnectorKeyGuard } from './connector-key.guard';

const CloudModelsRequest = z
  .object({
    policy: RemoteTeamPolicySchema,
    command: RemoteModelsCommandSchema.or(RemoteSetModelCommandSchema),
  })
  .strict();

@ApiTags('cloud-host')
@Controller('internal/cloud')
export class CloudModelsController {
  constructor(
    private readonly threads: ThreadsService,
    private readonly sessions: PiSessionService,
    private readonly policies: CloudRunPolicy,
  ) {}

  @Get('chat')
  @ApiOperation({
    summary: 'Check desktop chat support',
    description: 'Answers that this backend replays a desktop chat to the Cloud connector.',
  })
  @Responds(CloudChatSupportSchema)
  chatSupport(): z.infer<typeof CloudChatSupportSchema> {
    return { desktopChat: true };
  }

  @UseGuards(ConnectorKeyGuard)
  @Post('models')
  @ApiSecurity(CONNECTOR_KEY_SECURITY)
  @ApiOperation({
    summary: 'List or set the model under the team policy',
    description:
      "Lists the models the thread's session can use with the team's provider keys, after setting the model when the command asks for it.",
  })
  @Responds(ModelListSchema, { status: 201 })
  @Fails({
    400: 'The provider or the model is unavailable under the team policy.',
    404: 'The connector key is missing or wrong, or there is no such thread.',
    409: 'A run holds the thread.',
  })
  async models(
    @Body({ schema: CloudModelsRequest }) { policy, command }: z.infer<typeof CloudModelsRequest>,
  ): Promise<ModelList> {
    await this.threads.openSession(command.threadId);
    return this.policies.run(policy, async () => {
      if (command.type === 'setModel') {
        const available = await this.sessions.models(command.threadId);
        if (!this.policies.permits(policy, available, command.provider))
          throw new BadRequestException('This provider is unavailable under the team policy.');
        if (this.sessions.isStreaming(command.threadId) || this.sessions.pendingDialogs(command.threadId).length)
          throw new ConflictException('A run holds the thread: stop it first.');
        if (!available.models.some((model) => model.provider === command.provider && model.id === command.modelId))
          throw new BadRequestException('This model is unavailable.');
        await this.sessions.setModel(command.threadId, { provider: command.provider, modelId: command.modelId });
      }
      return this.policies.catalog(policy, await this.sessions.models(command.threadId));
    });
  }
}
