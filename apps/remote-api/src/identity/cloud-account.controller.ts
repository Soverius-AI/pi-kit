import { Body, Controller, HttpCode, Inject, Put } from '@nestjs/common';
import { CloudAccountLocaleSchema } from '@pi-kit/remote-protocol';
import { RequestInput } from '../app/request-input';
import { CloudAccountsService } from './cloud-accounts.service';
import { CloudAuthorization, type CloudCredentials } from './cloud-credentials';
import { RemotePrincipalService } from './remote-principal.service';

@Controller('api/remote/cloud/account')
export class CloudAccountController {
  constructor(
    @Inject(RemotePrincipalService) private readonly principal: RemotePrincipalService,
    @Inject(CloudAccountsService) private readonly accounts: CloudAccountsService,
  ) {}

  @Put('locale')
  @HttpCode(204)
  setLocale(@CloudAuthorization() auth: CloudCredentials, @Body() body: unknown): Promise<void> {
    const { subject } = this.principal.account(auth, true);
    const { locale } = RequestInput.parse(
      CloudAccountLocaleSchema,
      body,
      'identity.locale-invalid',
      'Choose a supported language.',
    );
    return this.accounts.setLocale(subject, locale);
  }
}
