import { CloudProblem } from '../app/cloud-problem';
import { CloudAuthorization, type CloudCredentials } from '../identity/cloud-credentials';
import { Body, Controller, Header, HttpCode, Inject, Param, Post } from '@nestjs/common';
import {
  RemoteWorkspaceAddProjectSchema,
  RemoteWorkspaceEngineSchema,
  RemoteWorkspaceSessionSchema,
} from '@pi-kit/remote-protocol';
import { HostThreadsService } from './host-threads.service';

@Controller('api/remote/cloud/hosts/:host/workspace')
export class HostThreadsController {
  constructor(@Inject(HostThreadsService) private readonly threads: HostThreadsService) {}

  @Post('check')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  check(@Param('host') host: string, @CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const input = RemoteWorkspaceEngineSchema.safeParse(body);
    if (!input.success) throw CloudProblem.badRequest('thread.project-required', 'Select a workspace project.');
    return this.threads.check(host, auth, input.data.project, input.data.agentId);
  }

  @Post('projects')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  addProject(@Param('host') host: string, @CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const input = RemoteWorkspaceAddProjectSchema.safeParse(body);
    if (!input.success)
      throw CloudProblem.badRequest(
        'thread.project-name-invalid',
        'Enter a project name using letters, numbers, dots, underscores or hyphens.',
      );
    return this.threads.addProject(host, auth, input.data);
  }

  @Post('sessions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  create(@Param('host') host: string, @CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const input = RemoteWorkspaceSessionSchema.safeParse(body);
    if (!input.success)
      throw CloudProblem.badRequest('thread.session-input-invalid', 'Select a project and enter a session title.');
    return this.threads.create(host, auth, input.data);
  }
}
