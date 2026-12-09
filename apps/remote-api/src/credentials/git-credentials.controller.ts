import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Put, Query } from '@nestjs/common';
import {
  RemoteTeamIdSchema,
  WorkspaceGitRepositorySchema,
  WorkspaceRepositoryTokenInputSchema,
} from '@pi-kit/remote-protocol';
import { RequestInput } from '../app/request-input';
import { CloudAuthorization, type CloudCredentials } from '../identity/cloud-credentials';
import { RemotePrincipalService } from '../identity/remote-principal.service';
import { GitCredentialsService } from './git-credentials.service';

@Controller('api/remote/cloud/teams/:team/repository-tokens')
export class GitCredentialsController {
  constructor(
    @Inject(RemotePrincipalService) private readonly principal: RemotePrincipalService,
    @Inject(GitCredentialsService) private readonly credentials: GitCredentialsService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Param('team') id: string, @CloudAuthorization() auth: CloudCredentials) {
    const { subject } = this.principal.account(auth);
    return this.credentials.list(this.team(id), subject);
  }

  @Put()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  save(@Param('team') id: string, @CloudAuthorization() auth: CloudCredentials, @Body() input: unknown) {
    const { subject } = this.principal.account(auth, true);
    const request = RequestInput.parse(
      WorkspaceRepositoryTokenInputSchema,
      input,
      'credential.input-invalid',
      'Enter a GitHub repository and a fine-grained token.',
    );
    return this.credentials.save(this.team(id), subject, request);
  }

  @Delete()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  remove(@Param('team') id: string, @CloudAuthorization() auth: CloudCredentials, @Query('repository') input: unknown) {
    const { subject } = this.principal.account(auth, true);
    const repository = RequestInput.parse(
      WorkspaceGitRepositorySchema,
      input,
      'credential.repository-required',
      'Choose a GitHub repository.',
    );
    return this.credentials.discard(this.team(id), subject, repository);
  }

  private team(id: string): string {
    return RequestInput.parse(RemoteTeamIdSchema, id, 'credential.team-invalid', 'Choose a team.');
  }
}
