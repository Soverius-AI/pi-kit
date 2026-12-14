import type { CloudLocale } from '@pi-kit/remote-protocol';

export type PushAlert = { title: string; body: string };

export class PushTexts {
  private static readonly sessionAttentions: Record<CloudLocale, PushAlert> = {
    en: { title: 'Session needs input', body: 'Open pi-kit to respond.' },
    de: { title: 'Sitzung braucht Eingabe', body: 'Öffne pi-kit, um zu antworten.' },
    tr: { title: 'Oturum yanıt bekliyor', body: 'Yanıtlamak için pi-kit’i açın.' },
    'zh-Hans': { title: '会话等待回复', body: '打开 pi-kit 回复。' },
    ja: { title: 'セッションが入力を待っています', body: 'pi-kit を開いて返信してください。' },
    fr: { title: 'La session attend une réponse', body: 'Ouvrez pi-kit pour répondre.' },
    it: { title: 'La sessione attende una risposta', body: 'Apri pi-kit per rispondere.' },
    es: { title: 'La sesión espera una respuesta', body: 'Abre pi-kit para responder.' },
    sv: { title: 'Sessionen väntar på svar', body: 'Öppna pi-kit för att svara.' },
    nb: { title: 'Økten venter på svar', body: 'Åpne pi-kit for å svare.' },
    el: { title: 'Η συνεδρία περιμένει απάντηση', body: 'Ανοίξτε το pi-kit για να απαντήσετε.' },
    he: { title: 'ההפעלה ממתינה לתגובה', body: 'יש לפתוח את pi-kit כדי להגיב.' },
    ru: { title: 'Сеанс ожидает ответа', body: 'Откройте pi-kit, чтобы ответить.' },
    uk: { title: 'Сеанс очікує на відповідь', body: 'Відкрийте pi-kit, щоб відповісти.' },
    pl: { title: 'Sesja oczekuje na odpowiedź', body: 'Otwórz pi-kit, aby odpowiedzieć.' },
  };

  static sessionAttention(locale: CloudLocale = 'en'): PushAlert {
    return PushTexts.sessionAttentions[locale];
  }
}
