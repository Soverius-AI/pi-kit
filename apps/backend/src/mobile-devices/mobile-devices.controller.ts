import { Body, Controller, Get, HttpCode, Logger, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  MobileDeviceAckSchema,
  MobileDeviceBootSchema,
  MobileDeviceInputBatchSchema,
  MobileDeviceSchema,
  MobileDeviceScreenshotSchema,
  MobileDeviceStreamEventSchema,
  type MobileDevice,
  type MobileDeviceAck,
  type MobileDeviceBoot,
  type MobileDeviceInputBatch,
  type MobileDeviceScreenshot,
} from '@pi-kit/protocol';
import type { Request, Response } from 'express';
import { Fails, Remote, Responds, Streams } from '../contract';
import { MobileDevicesAccessGuard } from './mobile-devices-access.guard';
import { MobileDevicesCaller } from './mobile-devices-caller';
import {
  DEVICE_NOT_STARTED,
  MOBILE_DEVICES_INSTALLING,
  MOBILE_DEVICES_OFF,
  MobileDevicesService,
  TOO_MANY_VIEWERS,
} from './mobile-devices.service';

const KEEPALIVE_MS = 20_000;
const NO_DEVICE = 'No device has this id.';

@ApiTags('mobile-devices')
@UseGuards(MobileDevicesAccessGuard)
@Controller('mobile-devices/devices')
export class MobileDevicesController {
  private readonly logger = new Logger('MobileDevices');

  constructor(private readonly devices: MobileDevicesService) {}

  @Remote()
  @Get()
  @ApiOperation({
    summary: 'List the devices',
    description:
      'The iOS Simulators and Android Emulators of this computer, with which of them pi-kit holds and who operates each. Starts the device host when it is not running.',
  })
  @Responds(MobileDeviceSchema, { array: true })
  @Fails({ 404: MOBILE_DEVICES_OFF, 503: MOBILE_DEVICES_INSTALLING })
  list(): Promise<MobileDevice[]> {
    return this.devices.list();
  }

  @Remote()
  @Post(':id/boot')
  @HttpCode(200)
  @ApiParam({ name: 'id', description: 'The device id.' })
  @ApiOperation({
    summary: 'Start a device',
    description:
      'Starts the device if it is off and holds it: its screen streams and it takes input. A device that was already running is held as it is and never shut down by pi-kit.',
  })
  @Responds(MobileDeviceBootSchema)
  @Fails({
    404: `${MOBILE_DEVICES_OFF} Or: ${NO_DEVICE}`,
    502: 'The device could not be started.',
    503: MOBILE_DEVICES_INSTALLING,
  })
  boot(@Param('id') id: string, @Req() request: Request): Promise<MobileDeviceBoot> {
    const caller = MobileDevicesCaller.of(request);
    if (caller.remote) this.logger.log(`The ${caller.label} starts the device ${id}.`);
    return this.devices.boot(id);
  }

  @Remote()
  @Post(':id/release')
  @HttpCode(204)
  @ApiParam({ name: 'id', description: 'The device id.' })
  @ApiOperation({
    summary: 'Let go of a device',
    description:
      'Ends its stream and shuts the device down if pi-kit started it. A device pi-kit does not hold is left alone.',
  })
  @ApiNoContentResponse({ description: 'The device is released.' })
  @Fails({ 404: MOBILE_DEVICES_OFF })
  async release(@Param('id') id: string): Promise<void> {
    await this.devices.release(id);
  }

  @Remote()
  @Post(':id/input')
  @HttpCode(204)
  @ApiParam({ name: 'id', description: 'The device id.' })
  @ApiOperation({
    summary: 'Send input',
    description:
      'Touches, text, keys, hardware buttons, a posture to take and a hinge angle, in order. Positions are fractions of the screen as it is shown, upright. Input sent while pi operates the device is dropped.',
  })
  @ApiNoContentResponse({ description: 'The input is sent.' })
  @Fails({ 400: 'A touch needs x and y.', 404: MOBILE_DEVICES_OFF, 409: DEVICE_NOT_STARTED })
  async input(
    @Param('id') id: string,
    @Body({ schema: MobileDeviceInputBatchSchema }) body: MobileDeviceInputBatch,
  ): Promise<void> {
    await this.devices.input(id, body.events);
  }

  @Remote()
  @Post(':id/ack')
  @HttpCode(204)
  @ApiParam({ name: 'id', description: 'The device id.' })
  @ApiOperation({
    summary: 'Acknowledge frames',
    description:
      'A viewer says which frame it has rendered. A viewer with 90 frames unacknowledged gets no more until it acknowledges, and then continues at the next keyframe.',
  })
  @ApiNoContentResponse({ description: 'Noted.' })
  @Fails({ 404: MOBILE_DEVICES_OFF })
  acknowledge(@Param('id') id: string, @Body({ schema: MobileDeviceAckSchema }) body: MobileDeviceAck): void {
    this.devices.acknowledge(id, body.viewer, body.sequence);
  }

  @Remote()
  @Get(':id/screenshot')
  @ApiParam({ name: 'id', description: 'The device id.' })
  @ApiQuery({ name: 'format', required: false, enum: ['png', 'jpeg'], description: '`png` when omitted.' })
  @ApiOperation({
    summary: 'Take a screenshot',
    description: 'The screen of the device as an image, base64. Starts the device when it is off.',
  })
  @Responds(MobileDeviceScreenshotSchema)
  @Fails({
    404: `${MOBILE_DEVICES_OFF} Or: ${NO_DEVICE}`,
    502: 'The screenshot could not be taken.',
    503: MOBILE_DEVICES_INSTALLING,
  })
  screenshot(@Param('id') id: string, @Query('format') format?: string): Promise<MobileDeviceScreenshot> {
    return this.devices.screenshot(id, format === 'jpeg' ? 'jpeg' : 'png');
  }

  @Remote()
  @Get(':id/stream')
  @ApiParam({ name: 'id', description: 'The device id.' })
  @ApiOperation({
    summary: 'Stream the screen',
    description:
      'Starts the device when it is off, then keeps the connection open and sends newline-delimited JSON: `ready` with the viewer id, video `frame` lines beginning at a keyframe, ' +
      '`driver` when a person or pi takes or leaves the device, `bezel` with the picture of the body of the device and where its screen sits in it, `postures` with how the device is folded, how far it is turned and its hinge angle, and `end`. A blank line every 20 seconds keeps the connection alive.',
  })
  @Streams(MobileDeviceStreamEventSchema, 'The stream ends when the device is released or the client closes it.')
  @Fails({
    404: `${MOBILE_DEVICES_OFF} Or: ${NO_DEVICE}`,
    409: TOO_MANY_VIEWERS,
    502: 'The device could not be started.',
    503: MOBILE_DEVICES_INSTALLING,
  })
  async stream(@Param('id') id: string, @Req() request: Request, @Res() res: Response): Promise<void> {
    const caller = MobileDevicesCaller.of(request);
    if (caller.remote) this.logger.log(`The ${caller.label} watches the device ${id}.`);
    let streaming = false;
    let ended = false;
    const pending: string[] = [];
    const watch = await this.devices.watch(
      id,
      (event) => {
        if (res.writableEnded || res.destroyed) return;
        const line = `${JSON.stringify(event)}\n`;
        ended ||= event.type === 'end';
        if (!streaming) pending.push(line);
        else res.write(line);
        if (ended && streaming) res.end();
      },
      caller.remote,
    );
    if (res.destroyed) {
      watch.close();
      return;
    }
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Cache-Control', 'no-cache');
    res.flushHeaders();
    streaming = true;
    for (const line of pending) res.write(line);
    if (ended) {
      res.end();
      watch.close();
      return;
    }
    const keepalive = setInterval(() => !res.writableEnded && res.write('\n'), KEEPALIVE_MS);
    res.on('close', () => {
      clearInterval(keepalive);
      watch.close();
    });
  }
}
