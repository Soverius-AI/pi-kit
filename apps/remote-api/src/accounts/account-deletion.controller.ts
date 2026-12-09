import { Body, Controller, Get, Header, HttpCode, Inject, Post } from '@nestjs/common';
import { AccountDeletionRequestSchema } from '@pi-kit/remote-protocol';
import { RequestInput } from '../app/request-input';
import { CloudAuthorization, type CloudCredentials } from '../identity/cloud-credentials';
import { AccountDeletionService } from './account-deletion.service';

@Controller('api/remote/cloud/account/deletion')
export class AccountDeletionController {
  constructor(@Inject(AccountDeletionService) private readonly deletion: AccountDeletionService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  preview(@CloudAuthorization() auth: CloudCredentials) {
    return this.deletion.preview(auth);
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  delete(@CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const confirmation = RequestInput.parse(
      AccountDeletionRequestSchema,
      body,
      'identity.deletion-confirmation-invalid',
      'Enter the email address of this account to confirm.',
    );
    return this.deletion.delete(auth, confirmation);
  }
}
