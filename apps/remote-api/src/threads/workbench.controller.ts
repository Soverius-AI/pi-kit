import { All, Controller, Get, Header, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import {
  workbenchBody,
  REPLAY_CURSOR_HEADER,
  GENUI_SANDBOX_CSP,
  GENUI_SANDBOX_HTML,
  GENUI_SANDBOX_PATH,
} from '@pi-kit/protocol';
import type { WorkbenchReply } from '@pi-kit/remote-protocol';
import type { Request, Response } from 'express';
import { BrowserCookies } from '../identity/browser-session';
import { CloudAuthorization, type CloudCredentials } from '../identity/cloud-credentials';
import { WorkbenchTickets } from './workbench-tickets';
import { WorkbenchService } from './workbench.service';

@Controller()
export class WorkbenchController {
  constructor(@Inject(WorkbenchService) private readonly workbench: WorkbenchService) {}

  // The iframe loads from the workbench origin. Never proxy executable HTML from a connected host.
  @Get(GENUI_SANDBOX_PATH)
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('Content-Security-Policy', `${GENUI_SANDBOX_CSP}; sandbox allow-scripts; frame-ancestors 'self'`)
  sandboxFrame(): string {
    return GENUI_SANDBOX_HTML;
  }

  @Post('api/remote/cloud/hosts/:host/workbench-ticket')
  ticket(@Param('host') host: string, @CloudAuthorization() auth: CloudCredentials) {
    return this.workbench.ticket(host, auth);
  }

  @Get('workbench/:host')
  async page(
    @Param('host') host: string,
    @Query('thread') thread: unknown,
    @CloudAuthorization() auth: CloudCredentials,
    @Res() response: Response,
  ): Promise<void> {
    const key = this.workbench.exchange(host, auth);
    if (key) {
      auth = { ...auth, authorization: undefined, cookies: `${WorkbenchTickets.COOKIE}=${key}` };
      response.cookie(WorkbenchTickets.COOKIE, key, { ...BrowserCookies.OPTIONS, sameSite: 'strict' });
    }
    const page = await this.workbench.page(host, auth, thread);
    response
      .set({
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "frame-ancestors 'self'; object-src 'none'; base-uri 'self'; connect-src 'self' https://tiles.openfreemap.org",
        'Referrer-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
      })
      .type('html')
      .send(page);
  }

  @All('api/remote/workbench/:host/*path')
  async api(
    @Param('host') host: string,
    @CloudAuthorization() auth: CloudCredentials,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const prefix = `/api/remote/workbench/${host}`;
    const path = request.originalUrl.startsWith(prefix + '/') ? request.originalUrl.slice(prefix.length) : '';
    const client = new AbortController();
    const closed = () => client.abort();
    response.once('close', closed);
    const write = (frame: WorkbenchReply) => {
      if (frame.type === 'workbenchHeaders') {
        if (response.headersSent) return;
        response.status(frame.status).set({
          'Content-Type': frame.contentType,
          'Cache-Control': 'no-store, no-transform',
          'X-Accel-Buffering': 'no',
          'X-Content-Type-Options': 'nosniff',
        });
        response.flushHeaders();
      } else if (frame.type === 'workbenchChunk') {
        if (!response.headersSent || response.writableNeedDrain) response.destroy();
        else response.write(Buffer.from(frame.data, 'base64'));
      } else {
        response.off('close', closed);
        if (!response.headersSent)
          response
            .status(502)
            .json({ message: 'The host could not open this request.', code: 'host.workbench-failed' });
        else if (frame.failed) response.destroy();
        else response.end();
      }
    };
    const revoked = () => {
      response.off('close', closed);
      if (response.headersSent) response.end();
      else
        response
          .status(403)
          .json({ message: 'Your workbench access changed.', code: 'thread.workbench-access-changed' });
    };
    try {
      const body = workbenchBody(path, request.body, request.get(REPLAY_CURSOR_HEADER));
      await this.workbench.open(host, auth, { method: request.method, path, body }, client.signal, {
        write,
        revoked,
      });
    } catch (error) {
      response.off('close', closed);
      throw error;
    }
  }
}
