import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import {
  RemoteTransferCommandSchema,
  RemoteTransferResultSchema,
  type RemoteTransferCommand,
  type RemoteTransferResult,
} from '@pi-kit/remote-protocol';
import { ConnectorKeyGuard } from '../cloud-host/connector-key.guard';
import { CONNECTOR_KEY_SECURITY, Fails, Responds } from '../contract';
import { SessionTransferService } from './session-transfer.service';

@ApiTags('cloud-host')
@ApiSecurity(CONNECTOR_KEY_SECURITY)
@UseGuards(ConnectorKeyGuard)
@Controller('internal/cloud/session-transfer')
export class SessionTransferController {
  constructor(private readonly transfers: SessionTransferService) {}

  @Post()
  @ApiOperation({
    summary: 'Run a session transfer step',
    description:
      'Inspects or reads the source session, finds the matching checkout on the destination, or imports the copied history as a new thread.',
  })
  @Responds(RemoteTransferResultSchema, { status: 201 })
  @Fails({
    404: 'The connector key is missing or wrong, or the source session is unavailable.',
    409: 'The source session or the destination checkout is not ready to be copied.',
  })
  execute(
    @Body({ schema: RemoteTransferCommandSchema }) command: RemoteTransferCommand,
  ): Promise<RemoteTransferResult> {
    return this.transfers.execute(command);
  }
}
