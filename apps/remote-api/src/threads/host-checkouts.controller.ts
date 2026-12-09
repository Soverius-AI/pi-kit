import { CloudProblem } from '../app/cloud-problem';
import { CloudAuthorization, type CloudCredentials } from '../identity/cloud-credentials';
import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { WorkspaceCloneIdSchema, WorkspaceCloneRequestSchema } from '@pi-kit/remote-protocol';
import { HostCheckoutsService } from './host-checkouts.service';

@Controller('api/remote/cloud/hosts/:host/workspace/checkout')
export class HostCheckoutsController {
  constructor(@Inject(HostCheckoutsService) private readonly checkouts: HostCheckoutsService) {}

  @Post()
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  start(@Param('host') host: string, @CloudAuthorization() auth: CloudCredentials, @Body() input: unknown) {
    const request = WorkspaceCloneRequestSchema.safeParse(input);
    if (!request.success)
      throw CloudProblem.badRequest(
        'thread.checkout-input-invalid',
        'Enter a GitHub repository and a fine-grained token if it needs one.',
      );
    return this.checkouts.start(host, auth, request.data);
  }

  @Get(':operationId')
  @Header('Cache-Control', 'no-store')
  progress(
    @Param('host') host: string,
    @CloudAuthorization() auth: CloudCredentials,
    @Param('operationId') operationId: string,
    @Query('project') project: unknown,
  ) {
    const request = WorkspaceCloneIdSchema.safeParse({ project, operationId });
    if (!request.success) throw CloudProblem.badRequest('thread.checkout-id-invalid', 'Invalid workspace checkout.');
    return this.checkouts.progress(host, auth, request.data);
  }
}
