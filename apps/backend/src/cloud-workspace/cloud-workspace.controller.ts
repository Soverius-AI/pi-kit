import { Body, Controller, Get, NotFoundException, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import {
  RemoteTeamPolicySchema,
  RemoteWorkspaceCommandSchema,
  RemoteWorkspaceSettingsCommandSchema,
  RemoteWorkspaceSettingsReplySchema,
  RemoteWorkspaceSelectionSchema,
  RemoteWorkspaceSetupSchema,
  RemoteWorkspaceTrustSchema,
  WorkspaceCloneCommandSchema,
  WorkspaceCommandReplySchema,
} from '@pi-kit/remote-protocol';
import * as z from 'zod';
import { CloudRefusal } from '../cloud-host/cloud-refusal';
import { ConnectorKeyGuard } from '../cloud-host/connector-key.guard';
import { CONNECTOR_KEY_SECURITY, Fails, Responds } from '../contract';
import { CloudWorkspaceEnabledGuard } from './cloud-workspace-enabled.guard';
import { CloudWorkspaceService } from './cloud-workspace.service';
import { WorkspaceConfigurationService } from './workspace-configuration.service';
import { WorkspaceCheckoutService } from './workspace-checkout.service';

const DispatchSchema = z
  .object({
    command: RemoteWorkspaceCommandSchema.or(WorkspaceCloneCommandSchema),
    policy: RemoteTeamPolicySchema.optional(),
  })
  .strict();

const SettingsSchema = z
  .object({ command: RemoteWorkspaceSettingsCommandSchema, policy: RemoteTeamPolicySchema.optional() })
  .strict();

const NOT_A_WORKSPACE = 'This backend is not a Cloud workspace, or the connector key is missing or wrong.';

@ApiTags('cloud-host')
@ApiSecurity(CONNECTOR_KEY_SECURITY)
@UseGuards(CloudWorkspaceEnabledGuard, ConnectorKeyGuard)
@Controller('internal/cloud/workspace')
export class CloudWorkspaceController {
  constructor(
    private readonly workspace: CloudWorkspaceService,
    private readonly checkouts: WorkspaceCheckoutService,
    private readonly configuration: WorkspaceConfigurationService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Read the workspace setup',
    description:
      'Lists the projects of this Cloud workspace that are ready or can be checked out, the checkout in progress and what the workspace lets a team configure.',
  })
  @Responds(RemoteWorkspaceSetupSchema)
  @Fails({ 404: NOT_A_WORKSPACE })
  setup(): Promise<z.infer<typeof RemoteWorkspaceSetupSchema>> {
    return this.workspace.setup();
  }

  @Post()
  @ApiOperation({
    summary: 'Run a workspace command',
    description:
      'Adds a project, starts or reports a checkout, checks a project against the team policy or creates a session in it.',
  })
  @Responds(WorkspaceCommandReplySchema, { status: 201 })
  @Fails({
    404: 'This backend is not a Cloud workspace, the connector key is missing or wrong, the project is not available or the command needs a team policy.',
    409: 'The project, its checkout or its session is not in a state that allows the command.',
  })
  async execute(
    @Body({ schema: DispatchSchema }) { command, policy }: z.infer<typeof DispatchSchema>,
  ): Promise<z.infer<typeof WorkspaceCommandReplySchema>> {
    if (command.type === 'workspaceClone')
      return {
        status: 'workspaceCloneState' as const,
        progress: await this.workspace.clone(command.input, command.origin),
      };
    if (command.type === 'workspaceCloneStatus')
      return { status: 'workspaceCloneState' as const, progress: this.checkouts.progress(command.input) };
    if (command.type === 'workspaceAddProject') {
      await this.workspace.addProject(command.project, command.empty);
      return { status: 'workspaceProjectAdded' as const, project: command.project };
    }
    if (!policy) throw new NotFoundException();
    if (command.type === 'workspaceCheck')
      return {
        status: 'workspaceCheck' as const,
        check: await this.workspace.check(command.project, policy, command.agentId),
      };
    return { status: 'workspaceCreated' as const, receipt: await this.workspace.create(command.input, policy) };
  }

  @Post('configuration')
  @ApiOperation({
    summary: 'Configure the workspace',
    description:
      'Runs one settings action of the workspace (models, provider sign-in, skills, local models) and answers with its result; an action that fails is answered as a `failure` result.',
  })
  @Responds(RemoteWorkspaceSettingsReplySchema, { status: 201 })
  @Fails({ 404: NOT_A_WORKSPACE })
  async configure(
    @Body({ schema: SettingsSchema }) { command, policy }: z.infer<typeof SettingsSchema>,
  ): Promise<z.infer<typeof RemoteWorkspaceSettingsReplySchema>> {
    try {
      return { status: 'workspaceSettings', result: await this.configuration.execute(command, policy) };
    } catch (error) {
      return {
        status: 'workspaceSettings',
        result: {
          kind: 'failure',
          message: error instanceof Error ? error.message.slice(0, 300) : 'The workspace could not apply the request.',
          code: CloudRefusal.codeOf(error),
        },
      };
    }
  }

  @Post('trust')
  @ApiOperation({
    summary: 'Trust a workspace project',
    description: 'Remembers the project of this Cloud workspace as trusted, so that sessions may start in it.',
  })
  @Responds(RemoteWorkspaceTrustSchema, { status: 201 })
  @Fails({
    404: 'This backend is not a Cloud workspace, the connector key is missing or wrong, or the project is not available.',
  })
  async trust(
    @Body({ schema: RemoteWorkspaceSelectionSchema }) { project }: z.infer<typeof RemoteWorkspaceSelectionSchema>,
  ): Promise<z.infer<typeof RemoteWorkspaceTrustSchema>> {
    await this.workspace.trustProject(project);
    return { trusted: true };
  }
}
