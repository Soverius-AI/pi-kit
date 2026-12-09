import { Body, Controller, Put, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import {
  CloudHostPolicyAppliedSchema,
  CloudHostPolicyPushSchema,
  type CloudHostPolicyApplied,
  type CloudHostPolicyPush,
} from '@pi-kit/remote-protocol';
import { CONNECTOR_KEY_SECURITY, Fails, Responds } from '../contract';
import { CloudHostPolicy } from './cloud-host-policy.service';
import { ConnectorKeyGuard } from './connector-key.guard';

@ApiTags('cloud-host')
@ApiSecurity(CONNECTOR_KEY_SECURITY)
@UseGuards(ConnectorKeyGuard)
@Controller('internal/cloud/host-policy')
export class CloudHostPolicyController {
  constructor(private readonly policy: CloudHostPolicy) {}

  @Put()
  @ApiOperation({
    summary: 'Apply the team policy',
    description:
      'Stores the host policy the connector fetched from Cloud, installs the required team skills and answers whether anything changed, with a receipt once the revision is in effect.',
  })
  @Responds(CloudHostPolicyAppliedSchema)
  @Fails({
    404: 'The connector key is missing or wrong, or this computer is not linked to Cloud.',
    409: 'Cloud returned an older host policy.',
  })
  apply(@Body({ schema: CloudHostPolicyPushSchema }) next: CloudHostPolicyPush): Promise<CloudHostPolicyApplied> {
    return this.policy.apply(next);
  }
}
