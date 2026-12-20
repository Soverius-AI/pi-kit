import { Body, Controller, Header, Headers, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { RemoteCapabilityTokenSchema, RemoteNameSchema, RemoteTeamIdSchema } from '@pi-kit/remote-protocol';
import { z } from 'zod';
import { BearerToken } from '../app/bearer-token';
import { CloudProblem } from '../app/cloud-problem';
import { CloudAuthorization, type CloudCredentials } from '../identity/cloud-credentials';
import { RemotePrincipalService } from '../identity/remote-principal.service';
import { HostEnrollmentService } from './host-enrollment.service';

const RequestGrant = z
  .object({
    name: RemoteNameSchema,
    renew: z.uuid().optional(),
    mode: z.enum(['desktop', 'headless', 'docker']).optional(),
  })
  .strict();
const RedeemGrant = z.object({ connectorKey: RemoteCapabilityTokenSchema }).strict();

@Controller('api/remote/cloud')
export class HostEnrollmentController {
  constructor(
    @Inject(RemotePrincipalService) private readonly principal: RemotePrincipalService,
    @Inject(HostEnrollmentService) private readonly enrollments: HostEnrollmentService,
  ) {}

  @Post('teams/:team/workspace-enrollments')
  @Header('Cache-Control', 'no-store')
  issue(@Param('team') team: string, @CloudAuthorization() auth: CloudCredentials, @Body() input: unknown) {
    const { subject } = this.principal.account(auth, true);
    const id = RemoteTeamIdSchema.safeParse(team);
    const request = RequestGrant.safeParse(input);
    if (!id.success || !request.success) throw CloudProblem.badRequest('host.enrollment-invalid');
    return this.enrollments.issue(id.data, subject, request.data.name, request.data.renew, request.data.mode);
  }

  @Post('workspace-enrollments/redeem')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  redeem(@Headers('authorization') authorization: string | undefined, @Body() input: unknown) {
    const code = BearerToken.capability(authorization);
    if (!code) throw CloudProblem.unauthorized('host.setup-code-missing');
    const request = RedeemGrant.safeParse(input);
    if (!request.success) throw CloudProblem.badRequest('host.enrollment-invalid');
    return this.enrollments.redeem(code, request.data.connectorKey);
  }
}
