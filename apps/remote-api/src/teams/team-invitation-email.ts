import { html, type Mailable } from '@nestjs/mail';
import type { CloudLocale } from '@pi-kit/remote-protocol';
import { TeamInvitationTexts } from './team-invitation-texts';

type InvitationEmailData = { team: string; role: 'viewer' | 'operator'; url: string; locale?: CloudLocale };

export class TeamInvitationEmail implements Mailable<InvitationEmailData> {
  render({ team, role, url, locale }: InvitationEmailData) {
    const texts = TeamInvitationTexts.in(locale);
    const subject = texts.subject(team);
    const description = texts.description(team, role);
    const message = {
      subject,
      text: `${description}\n\n${texts.review}: ${url}\n\n${texts.expires}`,
      html: html`
        <main style="font-family:system-ui,sans-serif;color:#20242a;max-width:38rem;margin:2rem auto">
          <h1>${subject}</h1>
          <p>${description}</p>
          <p><a href="${url}">${texts.review}</a></p>
          <p>${texts.expires}</p>
        </main>
      `,
    };
    if (locale === 'he') message.html = html`<div dir="rtl">${message.html}</div>`;
    return message;
  }
}
