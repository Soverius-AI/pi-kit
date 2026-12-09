import { CloudProblem } from '../app/cloud-problem';
import { CloudAuthorization, type CloudCredentials } from '../identity/cloud-credentials';
import { Body, Controller, Header, HttpCode, Inject, Post } from '@nestjs/common';
import { RemoteTransferAddressSchema, RemoteTransferConfirmationSchema } from '@pi-kit/remote-protocol';
import { ThreadTransfersService } from './thread-transfers.service';

@Controller('api/remote/cloud/session-transfers')
export class ThreadTransfersController {
  constructor(@Inject(ThreadTransfersService) private readonly transfers: ThreadTransfersService) {}

  @Post('preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  preview(@CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const input = RemoteTransferAddressSchema.safeParse(body);
    if (!input.success)
      throw CloudProblem.badRequest('thread.transfer-address-invalid', 'Select a valid source and destination.');
    return this.transfers.preview(input.data, auth);
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  confirm(@CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const input = RemoteTransferConfirmationSchema.safeParse(body);
    if (!input.success)
      throw CloudProblem.badRequest('thread.transfer-confirmation-invalid', 'Check the transfer before confirming.');
    return this.transfers.confirm(input.data, auth);
  }
}
