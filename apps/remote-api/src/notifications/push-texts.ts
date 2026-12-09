import type { CloudLocale } from '@pi-kit/remote-protocol';

export type PushAlert = { title: string; body: string };

export class PushTexts {
  private static readonly sessionAttentions: Record<CloudLocale, PushAlert> = {
    en: { title: 'Session needs input', body: 'Open pi-kit to respond.' },
    de: { title: 'Sitzung braucht Eingabe', body: 'Öffne pi-kit, um zu antworten.' },
  };

  static sessionAttention(locale: CloudLocale = 'en'): PushAlert {
    return PushTexts.sessionAttentions[locale];
  }
}
