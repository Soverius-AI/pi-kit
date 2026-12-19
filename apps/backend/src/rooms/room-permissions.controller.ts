import { Body, Controller, Get, Param, Post, HttpCode, Put, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import {
  RoomPermissionChangeSchema,
  RoomPermissionsSchema,
  RoomOperationSchema,
  RoomOperationPreviewSchema,
  type RoomOperation,
  type RoomOperationPreview,
  type RoomPermissionChange,
  type RoomPermissions,
} from '@pi-kit/protocol';
import { Fails, Remote, Responds } from '../contract';
import { RoomsEnabledGuard, ROOMS_OFF } from './rooms-enabled.guard';
import { RoomPermissionsService } from './room-permissions.service';

@ApiTags('rooms')
@Controller('rooms/:roomId/permissions')
@ApiParam({ name: 'roomId', description: 'The hosted room id.' })
@UseGuards(RoomsEnabledGuard)
export class RoomPermissionsController {
  constructor(private readonly permissions: RoomPermissionsService) {}

  @Remote()
  @Get()
  @Responds(RoomPermissionsSchema)
  @ApiOperation({
    summary: 'List the approved reads and blocked operations in this room',
    description: 'Returns operation names and available servers without connection URLs, arguments or credentials.',
  })
  @Fails({ 404: ROOMS_OFF })
  list(@Param('roomId') id: string): Promise<RoomPermissions> {
    return this.permissions.list(id);
  }

  @Remote()
  @Post('preview')
  @HttpCode(200)
  @Responds(RoomOperationPreviewSchema)
  @ApiOperation({
    summary: 'Review one operation before granting room access',
    description:
      'Uses the signed-in MCP server to describe the operation and its fields. Does not execute it or save a grant.',
  })
  @Fails({
    400: 'This operation cannot be preapproved.',
    403: 'Only the owner can review operations.',
    404: ROOMS_OFF,
    502: 'Could not retrieve the operation schema.',
  })
  preview(
    @Param('roomId') id: string,
    @Body({ schema: RoomOperationSchema }) read: RoomOperation,
  ): Promise<RoomOperationPreview> {
    return this.permissions.preview(id, read);
  }

  @Remote()
  @Put()
  @Responds(RoomPermissionsSchema)
  @ApiOperation({
    summary: 'Preapprove a read, block an operation or remove a rule in this room',
    description: 'Changes a single permission for manual and unattended turns of this room’s lead.',
  })
  @Fails({
    400: 'Invalid read operation.',
    403: 'Only the owner can change approvals.',
    404: ROOMS_OFF,
    409: 'Room permissions changed. Reload and try again.',
  })
  change(
    @Param('roomId') id: string,
    @Body({ schema: RoomPermissionChangeSchema }) body: RoomPermissionChange,
  ): Promise<RoomPermissions> {
    return this.permissions.change(id, body);
  }
}
