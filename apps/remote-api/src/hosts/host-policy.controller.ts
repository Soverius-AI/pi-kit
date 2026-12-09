import { Body, Controller, Get, Header, Headers, HttpCode, Inject, Param, Put, Query } from '@nestjs/common';
import { RemoteHostPolicyReceiptSchema } from '@pi-kit/remote-protocol';
import { RequestInput } from '../app/request-input';
import { HostPolicyService, type HostPolicyRequest } from './host-policy.service';

@Controller('api/remote/cloud/hosts/:id')
export class HostPolicyController {
  constructor(@Inject(HostPolicyService) private readonly policies: HostPolicyService) {}

  @Get('policy')
  @Header('Cache-Control', 'no-store')
  read(
    @Param('id') id: string,
    @Headers('authorization') authorization: string | undefined,
    @Query() request: HostPolicyRequest,
  ) {
    return this.policies.deliver(id, authorization, request);
  }

  @Put('policy-receipt')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  confirm(@Param('id') id: string, @Headers('authorization') authorization: string | undefined, @Body() body: unknown) {
    const receipt = RequestInput.parse(
      RemoteHostPolicyReceiptSchema,
      body,
      'host.receipt-invalid',
      'Check the values and try again.',
    );
    return this.policies.confirm(id, authorization, receipt);
  }
}
