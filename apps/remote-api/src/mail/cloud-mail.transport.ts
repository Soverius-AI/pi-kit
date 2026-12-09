import { CloudProblem } from '../app/cloud-problem';
import { MailTransport, SmtpTransport, type MailMessage, type MailTransportSendOptions } from '@nestjs/mail';
import { readFileSync } from 'node:fs';
import type { MailSettings } from '../app/cloud-config';

export class CloudMailTransport extends MailTransport {
  private readonly smtp?: SmtpTransport;
  readonly from?: string;

  constructor(settings: MailSettings | undefined) {
    super();
    if (!settings) return;
    this.from = settings.from;
    this.smtp = new SmtpTransport({
      url: settings.url,
      startTls: 'required',
      ...(settings.caFile ? { tls: { ca: readFileSync(settings.caFile) } } : {}),
      timeouts: { connect: '5s', greeting: '5s', command: '5s', data: '10s' },
    });
  }

  send(message: MailMessage, options: MailTransportSendOptions) {
    if (!this.smtp) throw CloudProblem.unavailable('usage.email-unavailable', 'Cloud email is unavailable.');
    return this.smtp.send(message, options);
  }
}
