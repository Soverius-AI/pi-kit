import { CloudProblem } from '../app/cloud-problem';
import { Body, Controller, Get, Header, Headers, HttpCode, Inject, Param, Post, Query, Res } from '@nestjs/common';
import {
  RemoteActivityDaysSchema,
  RemoteCommandSchema,
  RemoteThreadIdSchema,
  type RemoteChatUpdate,
  type RemoteOverview,
} from '@pi-kit/remote-protocol';
import type { Response } from 'express';
import { CloudAuthorization, type CloudCredentials } from '../identity/cloud-credentials';
import { ThreadsService } from './threads.service';
import { PERSONAL_HOST } from '../hosts/host-connections.service';

@Controller('api/remote')
export class ThreadsController {
  constructor(@Inject(ThreadsService) private readonly threads: ThreadsService) {}

  @Get(['overview', 'hosts/:host/overview'])
  async stream(
    @Param('host') host: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Headers('cookie') cookies: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    return this.ndjson<RemoteOverview>(response, async (send, end, signal) => {
      const initial = await this.threads.open(host ?? PERSONAL_HOST, { authorization, cookies }, send, end, signal);
      return initial && { initial };
    });
  }

  @Get('hosts/:host/chat/:thread')
  async chat(
    @Param('host') host: string,
    @Param('thread') thread: string,
    @CloudAuthorization() auth: CloudCredentials,
    @Res() response: Response,
  ): Promise<void> {
    const threadId = RemoteThreadIdSchema.safeParse(thread);
    if (!threadId.success) throw CloudProblem.badRequest('thread.id-invalid', 'Invalid thread.');
    return this.ndjson<RemoteChatUpdate>(response, async (send, end, signal) => {
      const opened = await this.threads.openChat(host, threadId.data, auth, send, end, signal);
      return opened ? {} : undefined;
    });
  }

  private async ndjson<T>(
    response: Response,
    open: (send: (frame: T) => void, end: () => void, signal: AbortSignal) => Promise<{ initial?: T } | undefined>,
  ): Promise<void> {
    const client = new AbortController();
    const closed = () => client.abort();
    response.once('close', closed);
    let started = false;
    let revoked = false;
    const write = (line: string) => {
      if (!started || revoked || response.destroyed || response.writableEnded) return;
      if (response.writableNeedDrain) response.destroy();
      else response.write(line);
    };
    const send = (frame: T) => write(JSON.stringify(frame) + '\n');
    try {
      const stream = await open(
        send,
        () => {
          revoked = true;
          if (started) response.end();
        },
        client.signal,
      );
      if (!stream || client.signal.aborted) return;
      if (revoked) throw CloudProblem.forbidden('thread.grant-changed');
      response.status(200).set({
        'Content-Type': 'application/x-ndjson',
        'Cache-Control': 'no-store, no-transform',
        'X-Accel-Buffering': 'no',
      });
      const heartbeat = setInterval(() => write('\n'), 15_000);
      response.once('close', () => clearInterval(heartbeat));
      started = true;
      response.flushHeaders();
      if (stream.initial !== undefined) send(stream.initial);
    } finally {
      if (!started) {
        client.abort();
        response.off('close', closed);
      }
    }
  }

  @Get('cloud/hosts/:host/session-activity')
  @Header('Cache-Control', 'no-store')
  sessionActivity(
    @Param('host') host: string,
    @CloudAuthorization() auth: CloudCredentials,
    @Query('days') days: unknown,
  ) {
    const result = RemoteActivityDaysSchema.safeParse(
      days === '7' || days === undefined ? 7 : days === '30' ? 30 : days,
    );
    if (!result.success)
      throw CloudProblem.badRequest('thread.activity-window-invalid', 'Choose a 7-day or 30-day activity window.');
    return this.threads.sessionActivity(host, auth, result.data);
  }

  @Post('hosts/:host/command')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  command(
    @Param('host') host: string,
    @Headers('authorization') authorization: string | undefined,
    @Headers('cookie') cookies: string | undefined,
    @Headers('origin') origin: string | undefined,
    @Body() body: unknown,
  ) {
    const input = RemoteCommandSchema.safeParse(body);
    if (!input.success) throw CloudProblem.badRequest('thread.command-invalid', 'Invalid remote command.');
    return this.threads.command(host, { authorization, cookies }, origin, input.data);
  }
}
