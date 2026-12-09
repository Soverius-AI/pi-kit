import type { CloudLocale, RemoteTeamInviteRequest } from '@pi-kit/remote-protocol';

type InvitationRole = RemoteTeamInviteRequest['role'];
type InvitationSentences = {
  subject(team: string): string;
  description(team: string, role: InvitationRole): string;
  review: string;
  expires: string;
};

export class TeamInvitationTexts {
  private static readonly germanRoles: Record<InvitationRole, string> = { viewer: 'Viewer', operator: 'Operator' };
  private static readonly sentences: Record<CloudLocale, InvitationSentences> = {
    en: {
      subject: (team) => `Join ${team} on pi-kit Cloud`,
      description: (team, role) =>
        `You’ve been invited to join ${team} as ${role === 'operator' ? 'an' : 'a'} ${role}. Sign in with the email address that received this invitation.`,
      review: 'Review invitation',
      expires: 'This link expires in seven days.',
    },
    de: {
      subject: (team) => `${team} bei pi-kit Cloud beitreten`,
      description: (team, role) =>
        `Du wurdest eingeladen, ${team} als ${TeamInvitationTexts.germanRoles[role]} beizutreten. Melde dich mit der E-Mail-Adresse an, an die diese Einladung ging.`,
      review: 'Einladung prüfen',
      expires: 'Dieser Link läuft in sieben Tagen ab.',
    },
  };

  static in(locale: CloudLocale = 'en'): InvitationSentences {
    return TeamInvitationTexts.sentences[locale];
  }
}
