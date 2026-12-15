import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { RemoteNameSchema, RemoteTeamIdSchema } from '@pi-kit/remote-protocol';
import { z } from 'zod';
import { RequestInput } from '../app/request-input';
import { CloudAccountsService } from '../identity/cloud-accounts.service';
import { CloudAuthorization, type CloudCredentials } from '../identity/cloud-credentials';
import { RemotePrincipalService } from '../identity/remote-principal.service';
import { FleetService } from './fleet.service';

const Named = z.object({ name: RemoteNameSchema }).strict();

@Controller('api/remote/cloud')
export class FleetController {
  constructor(
    @Inject(RemotePrincipalService) private readonly principal: RemotePrincipalService,
    @Inject(FleetService) private readonly fleet: FleetService,
    @Inject(CloudAccountsService) private readonly accounts: CloudAccountsService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CloudAuthorization() auth: CloudCredentials) {
    const identity = this.principal.account(auth);
    const [inventory, [profile]] = await Promise.all([
      this.fleet.inventory(identity),
      this.accounts.profiles([identity.subject]),
    ]);
    return { ...inventory, displayName: profile?.name?.trim() || profile?.email?.split('@')[0] };
  }

  @Get('directory')
  @Header('Cache-Control', 'no-store')
  directory(@CloudAuthorization() auth: CloudCredentials) {
    return this.fleet.directory(this.principal.account(auth).subject);
  }

  @Delete('teams/:id')
  @HttpCode(204)
  deleteTeam(@Param('id') id: string, @CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const { subject } = this.principal.account(auth, true);
    return this.fleet.deleteTeam(this.parse(RemoteTeamIdSchema, id), subject, this.parse(Named, body).name);
  }

  @Get('teams/:id')
  @Header('Cache-Control', 'no-store')
  detail(@Param('id') id: string, @CloudAuthorization() auth: CloudCredentials) {
    const { subject } = this.principal.account(auth);
    return this.fleet.detail(this.parse(RemoteTeamIdSchema, id), subject);
  }

  @Post('teams/:id/remotes')
  @Header('Cache-Control', 'no-store')
  enroll(@Param('id') id: string, @CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const { subject } = this.principal.account(auth, true);
    return this.fleet.enroll(this.parse(RemoteTeamIdSchema, id), subject, this.parse(Named, body).name);
  }

  @Delete('teams/:id/remotes/:host')
  @HttpCode(204)
  revoke(@Param('id') id: string, @Param('host') host: string, @CloudAuthorization() auth: CloudCredentials) {
    const { subject } = this.principal.account(auth, true);
    return this.fleet.revoke(this.parse(RemoteTeamIdSchema, id), subject, this.parse(RemoteTeamIdSchema, host));
  }

  private parse<Value>(schema: z.ZodType<Value>, value: unknown): Value {
    return RequestInput.parse(schema, value, 'team.input-invalid', 'Check the values and try again.');
  }
}
