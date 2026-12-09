import { CloudProblem } from '../app/cloud-problem';
import { Body, Controller, Header, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { WorkspaceSettingsInputSchema } from '@pi-kit/remote-protocol';
import { CloudAuthorization, type CloudCredentials } from '../identity/cloud-credentials';
import { HostConfigurationService } from './host-configuration.service';

@Controller('api/remote/cloud/hosts/:host/workspace/configuration')
export class HostConfigurationController {
  constructor(@Inject(HostConfigurationService) private readonly configuration: HostConfigurationService) {}

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  execute(@Param('host') host: string, @CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const input = WorkspaceSettingsInputSchema.safeParse(body);
    if (!input.success)
      throw CloudProblem.badRequest('host.configuration-invalid', 'Check the workspace settings and try again.');
    return this.configuration.execute(host, auth, input.data);
  }
}
