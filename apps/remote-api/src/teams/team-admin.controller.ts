import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  RemoteHostPolicySchema,
  RemoteInstallableSkillNameSchema,
  RemoteMemberRoleSchema,
  RemoteNameSchema,
  RemoteOwnerTransferSchema,
  RemoteProviderSchema,
  RemoteSkillInstallSchema,
  RemoteSkillNamesSchema,
  RemoteSubjectSchema,
  RemoteTeamIdSchema,
} from '@pi-kit/remote-protocol';
import { z } from 'zod';
import { RequestInput } from '../app/request-input';
import { CloudAuthorization, type CloudCredentials } from '../identity/cloud-credentials';
import { RemotePrincipalService } from '../identity/remote-principal.service';
import { TeamsService } from './teams.service';

const Named = z.object({ name: RemoteNameSchema }).strict();
const Member = z.object({ subject: RemoteSubjectSchema, role: RemoteMemberRoleSchema }).strict();
const MemberMove = Member.extend({ destination: RemoteTeamIdSchema });
const SkillChange = z.object({ skills: RemoteSkillNamesSchema }).strict();
const KeyChange = z.object({ value: z.string().trim().min(1).max(4000) }).strict();
const AuditCursor = z
  .string()
  .refine((value) => /^[1-9][0-9]{0,18}$/.test(value) && (value.length < 19 || value <= '9223372036854775807'))
  .optional();

@Controller('api/remote/cloud')
export class TeamAdminController {
  constructor(
    @Inject(TeamsService) private readonly teams: TeamsService,
    @Inject(RemotePrincipalService) private readonly principal: RemotePrincipalService,
  ) {}

  @Post('teams')
  create(@CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const { subject } = this.principal.teamCreator(auth);
    return this.teams.create(this.parse(Named, body).name, subject);
  }

  @Put('teams/:id/host-policy')
  @HttpCode(204)
  saveHostPolicy(@Param('id') id: string, @CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const { subject } = this.principal.account(auth, true);
    return this.teams.setHostPolicy(this.team(id), subject, this.parse(RemoteHostPolicySchema, body));
  }

  @Put('teams/:id/members')
  @HttpCode(204)
  setMember(@Param('id') id: string, @CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const { subject } = this.principal.account(auth, true);
    return this.teams.setMember(this.team(id), subject, this.parse(Member, body));
  }

  @Post('teams/:id/members/move')
  @HttpCode(204)
  moveMember(@Param('id') id: string, @CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const { subject } = this.principal.account(auth, true);
    return this.teams.moveMember(this.team(id), subject, this.parse(MemberMove, body));
  }

  @Post('teams/:id/owner')
  @HttpCode(204)
  transferOwnership(@Param('id') id: string, @CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const { subject } = this.principal.account(auth, true);
    return this.teams.transferOwnership(this.team(id), subject, this.parse(RemoteOwnerTransferSchema, body).subject);
  }

  @Delete('teams/:id/members/:subject')
  @HttpCode(204)
  removeMember(
    @Param('id') id: string,
    @Param('subject') target: string,
    @CloudAuthorization() auth: CloudCredentials,
  ) {
    const { subject } = this.principal.account(auth, true);
    return this.teams.removeMember(this.team(id), subject, this.parse(RemoteSubjectSchema, target));
  }

  @Patch('teams/:id/skills')
  @HttpCode(204)
  setSkills(@Param('id') id: string, @CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const { subject } = this.principal.account(auth, true);
    return this.teams.setSkills(this.team(id), subject, this.parse(SkillChange, body).skills);
  }

  @Put('teams/:id/skill-installs')
  @HttpCode(204)
  saveSkillInstall(@Param('id') id: string, @CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const { subject } = this.principal.account(auth, true);
    return this.teams.setSkillInstall(this.team(id), subject, this.parse(RemoteSkillInstallSchema, body));
  }

  @Delete('teams/:id/skill-installs/:name')
  @HttpCode(204)
  removeSkillInstall(
    @Param('id') id: string,
    @Param('name') name: string,
    @CloudAuthorization() auth: CloudCredentials,
  ) {
    const { subject } = this.principal.account(auth, true);
    return this.teams.removeSkillInstall(this.team(id), subject, this.parse(RemoteInstallableSkillNameSchema, name));
  }

  @Get('teams/:id/audit')
  @Header('Cache-Control', 'no-store')
  audit(@Param('id') id: string, @CloudAuthorization() auth: CloudCredentials, @Query('before') before: unknown) {
    const { subject } = this.principal.account(auth);
    return this.teams.recentAudit(this.team(id), subject, this.parse(AuditCursor, before));
  }

  @Post('teams/:id/keys/rewrap')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  rewrapKeys(@Param('id') id: string, @CloudAuthorization() auth: CloudCredentials) {
    const { subject } = this.principal.account(auth, true);
    return this.teams.rewrapKeys(this.team(id), subject);
  }

  @Put('teams/:id/keys/:provider')
  @HttpCode(204)
  setKey(
    @Param('id') id: string,
    @Param('provider') provider: string,
    @CloudAuthorization() auth: CloudCredentials,
    @Body() body: unknown,
  ) {
    const { subject } = this.principal.account(auth, true);
    return this.teams.setKey(
      this.team(id),
      subject,
      this.parse(RemoteProviderSchema, provider),
      this.parse(KeyChange, body).value,
    );
  }

  @Delete('teams/:id/keys/:provider')
  @HttpCode(204)
  removeKey(
    @Param('id') id: string,
    @Param('provider') provider: string,
    @CloudAuthorization() auth: CloudCredentials,
  ) {
    const { subject } = this.principal.account(auth, true);
    return this.teams.removeKey(this.team(id), subject, this.parse(RemoteProviderSchema, provider));
  }

  private team(id: string): string {
    return this.parse(RemoteTeamIdSchema, id);
  }

  private parse<Value>(schema: z.ZodType<Value>, value: unknown): Value {
    return RequestInput.parse(schema, value, 'team.input-invalid', 'Check the values and try again.');
  }
}
