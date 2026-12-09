import { CloudProblem } from '../app/cloud-problem';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Mailer, MailTransport } from '@nestjs/mail';
import type { CloudMailTransport } from '../mail/cloud-mail.transport';
import { UsageSummaryEmail, type UsageEmailData } from './usage-email';

const COOLDOWN_MS = 60_000;
const COOLDOWN_LIMIT = 1024;
const SEND_LIMIT = 8;

@Injectable()
export class UsageEmailService {
  private readonly logger = new Logger(UsageEmailService.name);
  private readonly cooldowns = new Map<string, number>();
  private inFlight = 0;

  constructor(
    @Inject(Mailer) private readonly mailer: Mailer,
    @Inject(MailTransport) private readonly transport: CloudMailTransport,
  ) {}

  get enabled(): boolean {
    return !!this.transport.from;
  }

  async send(subject: string, prepare: () => Promise<{ to: string; data: UsageEmailData }>): Promise<void> {
    const from = this.transport.from;
    if (!from) throw CloudProblem.unavailable('usage.email-unavailable', 'Cloud email is unavailable.');
    const now = Date.now();
    for (const [actor, expires] of this.cooldowns) if (expires <= now) this.cooldowns.delete(actor);
    if (this.cooldowns.has(subject) || this.cooldowns.size >= COOLDOWN_LIMIT || this.inFlight >= SEND_LIMIT) {
      throw CloudProblem.tooManyRequests(
        'usage.email-rate-limited',
        'Wait a minute before requesting another usage email.',
      );
    }
    this.cooldowns.set(subject, now + COOLDOWN_MS);
    this.inFlight++;
    try {
      const { to, data } = await prepare();
      try {
        await this.mailer.send(UsageSummaryEmail, {
          from: { name: 'pi-kit Cloud', address: from },
          to,
          data,
          signal: AbortSignal.timeout(20_000),
        });
      } catch (error) {
        const name = error instanceof Error ? error.constructor.name : 'UnknownError';
        const cause =
          error instanceof Error && error.cause instanceof Error
            ? (error.cause as NodeJS.ErrnoException).code
            : undefined;
        this.logger.warn(
          `Usage email delivery failed (${name}${cause && /^[A-Z0-9_]+$/.test(cause) ? `/${cause}` : ''}).`,
        );
        throw CloudProblem.unavailable('usage.email-failed', 'Cloud could not send the usage email.');
      }
    } finally {
      this.inFlight--;
    }
  }
}
