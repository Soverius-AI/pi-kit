import { Body, Controller, Header, Headers, HttpCode, Inject, Post } from '@nestjs/common';
import { RemotePairingSchema, type RemoteSession } from '@pi-kit/remote-protocol';
import { RequestInput } from '../app/request-input';
import { RemoteAccessService } from './access.service';
import { SignInService } from './sign-in.service';

@Controller('api/remote')
export class PairingController {
  constructor(
    @Inject(SignInService) private readonly signIn: SignInService,
    @Inject(RemoteAccessService) private readonly access: RemoteAccessService,
  ) {}

  @Post('pair')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  pair(@Body() body: unknown): RemoteSession {
    const { code } = RequestInput.parse(
      RemotePairingSchema,
      body,
      'identity.pairing-code-required',
      'Enter the pairing code shown on the host.',
    );
    return this.signIn.pair(code);
  }

  @Post('pair/disconnect')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  unpair(@Headers('authorization') authorization: string | undefined): void {
    this.access.revokePairedSession(authorization);
  }
}
