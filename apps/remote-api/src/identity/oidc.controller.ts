import { Body, Controller, Get, Header, Headers, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { RemoteCapabilityTokenSchema } from '@pi-kit/remote-protocol';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { CloudProblem } from '../app/cloud-problem';
import { RequestInput } from '../app/request-input';
import { BrowserCookies } from './browser-session';
import type { MobileLogin } from './oidc.service';
import { SignInService } from './sign-in.service';

const MobileLoginSchema = z.object({ state: RemoteCapabilityTokenSchema, challenge: RemoteCapabilityTokenSchema });
const MobileExchangeSchema = z
  .object({
    code: RemoteCapabilityTokenSchema,
    state: RemoteCapabilityTokenSchema,
    verifier: RemoteCapabilityTokenSchema,
  })
  .strict();

@Controller('api/remote/auth')
export class RemoteOidcController {
  constructor(@Inject(SignInService) private readonly signIn: SignInService) {}

  @Get('session')
  session(@Headers('cookie') cookies: string | undefined, @Res() response: Response): void {
    response
      .set('Cache-Control', 'no-store')
      .json(this.signIn.status(BrowserCookies.read(cookies, BrowserCookies.SESSION)));
  }

  @Get('login')
  login(@Req() request: Request, @Res() response: Response): Promise<void> {
    const signedOut = BrowserCookies.read(request.headers.cookie, BrowserCookies.REAUTHENTICATE) === '1';
    return this.begin(request, response, undefined, signedOut ? 'login' : undefined);
  }

  @Get('register')
  register(@Req() request: Request, @Res() response: Response): Promise<void> {
    if (!this.signIn.registrationEnabled) throw CloudProblem.notFound('identity.registration-disabled');
    return this.begin(request, response, undefined, 'create');
  }

  @Get('mobile/login')
  mobileLogin(@Req() request: Request, @Res() response: Response): Promise<void> {
    const mobile = RequestInput.parse(
      MobileLoginSchema,
      request.query,
      'identity.mobile-request-invalid',
      'Invalid mobile sign-in request.',
    );
    return this.begin(request, response, mobile);
  }

  @Get('callback')
  async callback(@Req() request: Request, @Res() response: Response): Promise<void> {
    this.signIn.requireEnabled();
    response.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    const cookies = request.headers.cookie;
    const queryStart = request.originalUrl.indexOf('?');
    const outcome = await this.signIn.complete({
      login: BrowserCookies.read(cookies, BrowserCookies.LOGIN),
      browserSession: BrowserCookies.read(cookies, BrowserCookies.SESSION),
      state: request.query['state'],
      query: queryStart < 0 ? '' : request.originalUrl.slice(queryStart + 1),
    });
    if (!outcome.keepLogin) response.clearCookie(BrowserCookies.LOGIN, BrowserCookies.OPTIONS);
    if (outcome.session)
      response
        .clearCookie(BrowserCookies.REAUTHENTICATE, BrowserCookies.OPTIONS)
        .cookie(BrowserCookies.SESSION, outcome.session.token, {
          ...BrowserCookies.OPTIONS,
          maxAge: outcome.session.maxAge,
        });
    response.redirect(303, outcome.redirect);
  }

  @Post('mobile/exchange')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  mobileExchange(@Body() body: unknown) {
    const { code, state, verifier } = RequestInput.parse(
      MobileExchangeSchema,
      body,
      'identity.mobile-result-invalid',
      'Invalid mobile sign-in result.',
    );
    return this.signIn.exchangeMobile(code, state, verifier);
  }

  @Post('mobile/renew')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  mobileRenew(@Headers('authorization') authorization: string | undefined) {
    return this.signIn.renewMobile(authorization);
  }

  @Post('mobile/logout')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  mobileLogout(@Headers('authorization') authorization: string | undefined) {
    return this.signIn.signOutMobile(authorization);
  }

  @Post('logout')
  @HttpCode(204)
  async logout(
    @Headers('origin') origin: string | undefined,
    @Headers('cookie') cookies: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    response.set('Cache-Control', 'no-store');
    await this.signIn.signOut(
      origin,
      BrowserCookies.read(cookies, BrowserCookies.LOGIN),
      BrowserCookies.read(cookies, BrowserCookies.SESSION),
    );
    response
      .clearCookie(BrowserCookies.SESSION, BrowserCookies.OPTIONS)
      .clearCookie(BrowserCookies.LOGIN, BrowserCookies.OPTIONS)
      .cookie(BrowserCookies.REAUTHENTICATE, '1', {
        ...BrowserCookies.OPTIONS,
        maxAge: BrowserCookies.REAUTHENTICATE_MAX_AGE,
      });
  }

  private async begin(
    request: Request,
    response: Response,
    mobile?: MobileLogin,
    prompt: 'login' | 'create' | undefined = request.query['switch'] === '1' ? 'login' : undefined,
  ): Promise<void> {
    this.signIn.requireEnabled();
    response.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    const start = await this.signIn.begin(
      BrowserCookies.read(request.headers.cookie, BrowserCookies.LOGIN),
      request.ip ?? request.socket.remoteAddress ?? '',
      prompt,
      mobile,
    );
    if (start.login)
      response.cookie(BrowserCookies.LOGIN, start.login.id, { ...BrowserCookies.OPTIONS, maxAge: start.login.maxAge });
    response.redirect(303, start.redirect);
  }
}
