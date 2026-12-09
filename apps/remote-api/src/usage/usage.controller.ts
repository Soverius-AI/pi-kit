import { CloudAuthorization, type CloudCredentials } from '../identity/cloud-credentials';
import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { UsageReportsService } from './usage-reports.service';

@Controller('api/remote/cloud/teams/:team/usage')
export class UsageController {
  constructor(@Inject(UsageReportsService) private readonly usage: UsageReportsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  report(
    @Param('team') team: string,
    @Query() query: Record<string, unknown>,
    @CloudAuthorization() auth: CloudCredentials,
  ) {
    return this.usage.report(team, query, auth);
  }

  @Get('email')
  @Header('Cache-Control', 'no-store')
  emailAvailability(@Param('team') team: string, @CloudAuthorization() auth: CloudCredentials) {
    return this.usage.emailAvailability(team, auth);
  }

  @Post('email')
  @HttpCode(204)
  sendEmail(
    @Param('team') team: string,
    @Body() input: unknown,
    @CloudAuthorization() auth: CloudCredentials,
  ): Promise<void> {
    return this.usage.sendEmail(team, input, auth);
  }

  @Get('export.csv')
  async export(
    @Param('team') team: string,
    @Query() query: Record<string, unknown>,
    @Res() response: Response,
    @CloudAuthorization() auth: CloudCredentials,
  ): Promise<void> {
    const { filename, contents } = await this.usage.export(team, query, auth);
    response
      .status(200)
      .setHeader('Cache-Control', 'no-store')
      .setHeader('Content-Type', 'text/csv; charset=utf-8')
      .setHeader('X-Content-Type-Options', 'nosniff')
      .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
      .send(contents);
  }
}
