import { Body, Controller, Get, Header, Headers, HttpCode, Inject, Param, Post, Res } from '@nestjs/common';
import {
  RemoteTeamIdSchema,
  RunnerAttemptInput,
  RunnerCompletionInput,
  RunnerEnrollmentInput,
  RunnerGroupInput,
  RunnerJobInput,
  RunnerRegistrationInput,
  RunnerReleaseInput,
} from '@pi-kit/remote-protocol';
import type { Response } from 'express';
import { z } from 'zod';
import { BearerToken } from '../app/bearer-token';
import { CloudProblem } from '../app/cloud-problem';
import { RequestInput } from '../app/request-input';
import { CloudAuthorization, type CloudCredentials } from '../identity/cloud-credentials';
import { RunnerAgentService } from './runner-agent.service';
import { RunnersService } from './runners.service';

const Control = z.enum(['drain', 'resume', 'revoke']);
const Claim = z
  .object({
    provider: z
      .string()
      .regex(/^[\w.-]{1,63}$/)
      .optional(),
  })
  .strict();

class RunnerInput {
  static parse<Value>(schema: z.ZodType<Value>, input: unknown): Value {
    return RequestInput.parse(schema, input, 'runner.request-invalid', 'Invalid runner request.');
  }

  static id(value: string): string {
    return RunnerInput.parse(RemoteTeamIdSchema, value);
  }
}

@Controller('api/remote/cloud/teams/:team/runners')
export class RunnerAdminController {
  constructor(@Inject(RunnersService) private readonly runners: RunnersService) {}

  @Get()
  async dashboard(@Param('team') team: string, @CloudAuthorization() auth: CloudCredentials) {
    await this.runners.actor(RunnerInput.id(team), auth);
    return this.runners.dashboard(team);
  }

  @Post('groups')
  async group(@Param('team') team: string, @CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    return this.runners.createGroup(
      team,
      await this.runners.actor(RunnerInput.id(team), auth, 'owner'),
      RunnerInput.parse(RunnerGroupInput, body),
    );
  }

  @Post('groups/:group/enrollment')
  @Header('Cache-Control', 'no-store')
  async grant(
    @Param('team') team: string,
    @Param('group') group: string,
    @CloudAuthorization() auth: CloudCredentials,
    @Body() body: unknown,
  ) {
    return this.runners.grant(
      team,
      await this.runners.actor(RunnerInput.id(team), auth, 'owner'),
      RunnerInput.id(group),
      RunnerInput.parse(RunnerEnrollmentInput, body),
    );
  }

  @Post('groups/:group/pool-credentials')
  @Header('Cache-Control', 'no-store')
  async credentials(
    @Param('team') team: string,
    @Param('group') group: string,
    @CloudAuthorization() auth: CloudCredentials,
  ) {
    return this.runners.poolCredentials(
      team,
      await this.runners.actor(RunnerInput.id(team), auth, 'owner'),
      RunnerInput.id(group),
    );
  }

  @Post('machines/:runner/:action')
  @HttpCode(204)
  async control(
    @Param('team') team: string,
    @Param('runner') runner: string,
    @Param('action') action: string,
    @CloudAuthorization() auth: CloudCredentials,
  ) {
    return this.runners.control(
      team,
      await this.runners.actor(RunnerInput.id(team), auth, 'owner'),
      RunnerInput.id(runner),
      RunnerInput.parse(Control, action),
    );
  }

  @Post('jobs')
  async submit(@Param('team') team: string, @CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    return this.runners.enqueue(
      team,
      await this.runners.actor(RunnerInput.id(team), auth, 'operator'),
      RunnerInput.parse(RunnerJobInput, body),
    );
  }

  @Get('jobs/:job')
  async job(@Param('team') team: string, @Param('job') job: string, @CloudAuthorization() auth: CloudCredentials) {
    await this.runners.actor(RunnerInput.id(team), auth);
    return this.runners.detail(team, RunnerInput.id(job));
  }

  @Post('jobs/:job/cancel')
  @HttpCode(204)
  async cancel(@Param('team') team: string, @Param('job') job: string, @CloudAuthorization() auth: CloudCredentials) {
    return this.runners.cancel(
      team,
      await this.runners.actor(RunnerInput.id(team), auth, 'operator'),
      RunnerInput.id(job),
    );
  }

  @Post('jobs/:job/publish')
  @HttpCode(200)
  async publish(@Param('team') team: string, @Param('job') job: string, @CloudAuthorization() auth: CloudCredentials) {
    return this.runners.publish(
      team,
      await this.runners.actor(RunnerInput.id(team), auth, 'owner'),
      RunnerInput.id(job),
    );
  }
}

@Controller('api/remote/runners')
export class RunnerAgentController {
  constructor(@Inject(RunnerAgentService) private readonly runners: RunnerAgentService) {}

  @Post('enroll')
  @Header('Cache-Control', 'no-store')
  enroll(@Headers('authorization') authorization: string, @Body() body: unknown) {
    return this.runners.enroll(this.bearer(authorization), RunnerInput.parse(RunnerRegistrationInput, body));
  }

  @Post('pools/:group/enroll')
  @Header('Cache-Control', 'no-store')
  pool(@Param('group') group: string, @Headers('authorization') authorization: string, @Body() body: unknown) {
    return this.runners.enroll(
      this.bearer(authorization),
      RunnerInput.parse(RunnerRegistrationInput, body),
      RunnerInput.id(group),
    );
  }

  @Get('pools/:group/queue')
  @Header('Cache-Control', 'no-store')
  queue(@Param('group') group: string, @Headers('authorization') authorization: string) {
    return this.runners.queue(RunnerInput.id(group), this.bearer(authorization));
  }

  @Post('claim')
  @Header('Cache-Control', 'no-store')
  async claim(
    @Headers('authorization') authorization: string,
    @Headers('x-pi-kit-team-skills') skillSupport: string | undefined,
    @Body() body: unknown,
    @Res() response: Response,
  ): Promise<void> {
    const { provider } = RunnerInput.parse(Claim, body ?? {});
    const work = await this.runners.claim(this.bearer(authorization), {
      skillInstalls: skillSupport === '1',
      provider,
    });
    if (work) response.status(200).json(work);
    else response.status(204).end();
  }

  @Post('jobs/:job/heartbeat')
  @HttpCode(204)
  heartbeat(@Param('job') job: string, @Headers('authorization') authorization: string, @Body() body: unknown) {
    return this.runners.heartbeat(
      this.bearer(authorization),
      RunnerInput.id(job),
      RunnerInput.parse(RunnerAttemptInput, body).attempt,
    );
  }

  @Post('jobs/:job/complete')
  @HttpCode(204)
  complete(@Param('job') job: string, @Headers('authorization') authorization: string, @Body() body: unknown) {
    return this.runners.complete(
      this.bearer(authorization),
      RunnerInput.id(job),
      RunnerInput.parse(RunnerCompletionInput, body),
    );
  }

  @Post('release')
  @HttpCode(204)
  release(@Headers('authorization') authorization: string, @Body() body: unknown) {
    return this.runners.release(this.bearer(authorization), RunnerInput.parse(RunnerReleaseInput, body ?? {}).lease);
  }

  private bearer(authorization: string | undefined): string {
    const token = BearerToken.capability(authorization);
    if (!token) throw CloudProblem.unauthorized('runner.credential-invalid');
    return token;
  }
}
