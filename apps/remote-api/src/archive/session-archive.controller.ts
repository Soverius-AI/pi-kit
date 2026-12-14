import { Body, Controller, Delete, Get, Header, Headers, HttpCode, Inject, Param, Post, Put } from '@nestjs/common';
import { ArchivePolicy, ArchiveThreadId, RemoteTeamIdSchema } from '@pi-kit/remote-protocol';
import type { z } from 'zod';
import { BearerToken } from '../app/bearer-token';
import { CloudProblem } from '../app/cloud-problem';
import { Digest } from '../app/digest';
import { RequestInput } from '../app/request-input';
import { CloudAuthorization, type CloudCredentials } from '../identity/cloud-credentials';
import { RemotePrincipalService } from '../identity/remote-principal.service';
import { SessionArchiveService } from './session-archive.service';

@Controller('api/remote/cloud')
export class SessionArchiveController {
  constructor(
    @Inject(RemotePrincipalService) private readonly principal: RemotePrincipalService,
    @Inject(SessionArchiveService) private readonly archive: SessionArchiveService,
  ) {}

  @Get('hosts/:host/session-archive')
  @Header('Cache-Control', 'no-store')
  async active(@Param('host') host: string, @Headers('authorization') authorization: string | undefined) {
    const { enabled } = await this.archive.policyForHost(this.id(RemoteTeamIdSchema, host), this.key(authorization));
    return { enabled };
  }

  @Post('hosts/:host/session-archive')
  @HttpCode(204)
  submit(
    @Param('host') host: string,
    @Headers('authorization') authorization: string | undefined,
    @Body() body: unknown,
  ) {
    return this.archive.submit(this.id(RemoteTeamIdSchema, host), this.key(authorization), body);
  }

  @Get('teams/:team/session-archive')
  @Header('Cache-Control', 'no-store')
  list(@Param('team') team: string, @CloudAuthorization() auth: CloudCredentials) {
    return this.archive.list(this.id(RemoteTeamIdSchema, team), this.principal.account(auth).subject);
  }

  @Put('teams/:team/session-archive')
  @HttpCode(204)
  set(@Param('team') team: string, @CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const { enabled } = RequestInput.parse(
      ArchivePolicy,
      body,
      'thread.archive-policy-invalid',
      'Invalid recording policy.',
    );
    return this.archive.enable(this.id(RemoteTeamIdSchema, team), this.principal.account(auth, true).subject, enabled);
  }

  @Get('teams/:team/session-archive/:host/:thread')
  @Header('Cache-Control', 'no-store')
  detail(
    @Param('team') team: string,
    @Param('host') host: string,
    @Param('thread') thread: string,
    @CloudAuthorization() auth: CloudCredentials,
  ) {
    const address = [
      this.id(RemoteTeamIdSchema, team),
      this.id(RemoteTeamIdSchema, host),
      this.id(ArchiveThreadId, thread),
    ] as const;
    return this.archive.read(address[0], this.principal.account(auth).subject, address[1], address[2]);
  }

  @Delete('teams/:team/session-archive/:host/:thread')
  @HttpCode(204)
  remove(
    @Param('team') team: string,
    @Param('host') host: string,
    @Param('thread') thread: string,
    @CloudAuthorization() auth: CloudCredentials,
  ) {
    return this.archive.erase(this.id(RemoteTeamIdSchema, team), this.principal.account(auth, true).subject, {
      host: this.id(RemoteTeamIdSchema, host),
      thread: this.id(ArchiveThreadId, thread),
    });
  }

  @Delete('teams/:team/session-archive')
  @HttpCode(204)
  clear(@Param('team') team: string, @CloudAuthorization() auth: CloudCredentials) {
    return this.archive.erase(this.id(RemoteTeamIdSchema, team), this.principal.account(auth, true).subject, 'all');
  }

  private key(authorization: string | undefined): string {
    const key = BearerToken.capability(authorization);
    if (!key) throw CloudProblem.unauthorized('host.key-invalid');
    return Digest.sha256(key);
  }

  private id<Value>(schema: z.ZodType<Value>, value: unknown): Value {
    return RequestInput.parse(schema, value, 'thread.archive-address-invalid', 'Invalid address.');
  }
}
