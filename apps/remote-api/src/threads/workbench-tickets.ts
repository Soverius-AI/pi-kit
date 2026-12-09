import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { CloudProblem } from '../app/cloud-problem';
import type { AccessSession } from '../identity/access.service';

type Ticket = { host: string; session: AccessSession; expiresAt: number };

@Injectable()
export class WorkbenchTickets {
  static readonly COOKIE = '__Host-pi-kit-workbench';
  private static readonly EXCHANGE_MS = 30_000;

  private readonly pending = new Map<string, Ticket>();
  private readonly open = new Map<string, Ticket>();

  issue(host: string, session: AccessSession): string {
    for (const [id, ticket] of this.pending) if (!this.valid(ticket)) this.pending.delete(id);
    for (const [id, ticket] of this.open) if (!this.valid(ticket)) this.open.delete(id);
    if (this.open.size + this.pending.size >= 512)
      throw CloudProblem.unavailable('thread.workbench-limit', 'Too many active workbenches.');
    const token = randomBytes(32).toString('base64url');
    this.pending.set(token, { host, session, expiresAt: Date.now() + WorkbenchTickets.EXCHANGE_MS });
    return token;
  }

  exchange(host: string, token: string): string | undefined {
    const ticket = this.pending.get(token);
    this.pending.delete(token);
    if (ticket?.host !== host || !this.valid(ticket)) return;
    const context = randomBytes(32).toString('base64url');
    this.open.set(context, { ...ticket, expiresAt: ticket.session.renewUntil ?? ticket.session.expiresAt });
    return context;
  }

  session(host: string, cookie: string | undefined): AccessSession | undefined {
    const context = cookie && this.open.get(cookie);
    return context && context.host === host && this.valid(context) ? context.session : undefined;
  }

  private valid(ticket: Ticket): boolean {
    const now = Date.now();
    return ticket.expiresAt > now && ticket.session.expiresAt > now && !ticket.session.revoked.signal.aborted;
  }
}
