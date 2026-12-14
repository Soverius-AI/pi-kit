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
    tr: {
      subject: (team) => 'pi-kit Cloud’da {{team}} ekibine katılın'.replace('{{team}}', () => team),
      description: (team, role) =>
        '{{team}} ekibine davet edildiniz.'.replace('{{team}}', () => team) +
        ' (' +
        (role === 'operator' ? 'Operatör' : 'Görüntüleyici') +
        ') ' +
        'Bu daveti alan e-posta adresi ile giriş yapın.',
      review: 'Davetiyeyi gözden geçirin',
      expires: 'Bu bağlantı yedi gün içinde sona erer.',
    },
    'zh-Hans': {
      subject: (team) => '在 pi-kit Cloud 上加入 {{team}}'.replace('{{team}}', () => team),
      description: (team, role) =>
        '您已受邀加入 {{team}}。'.replace('{{team}}', () => team) +
        ' (' +
        (role === 'operator' ? '操作员' : '查看者') +
        ') ' +
        '使用收到这个邀请的电子邮件地址登录。',
      review: '审查邀请',
      expires: 'This link expires in seven days.',
    },
    ja: {
      subject: (team) => 'pi-kit Cloud で {{team}} に参加'.replace('{{team}}', () => team),
      description: (team, role) =>
        '{{team}} に招待されました。'.replace('{{team}}', () => team) +
        ' (' +
        (role === 'operator' ? 'オペレーター' : '閲覧者') +
        ') ' +
        'この招待状を受け取ったメールアドレスでログインします。',
      review: '招待のレビュー',
      expires: 'This link expires in seven days.',
    },
    fr: {
      subject: (team) => 'Rejoignez {{team}} sur pi-kit Cloud'.replace('{{team}}', () => team),
      description: (team, role) =>
        'Vous avez reçu une invitation à rejoindre {{team}}.'.replace('{{team}}', () => team) +
        ' (' +
        (role === 'operator' ? 'Opérateur' : 'Lecteur') +
        ') ' +
        "Connectez-vous avec l'adresse e-mail qui a reçu cette invitation.",
      review: 'Invitation de révision',
      expires: 'Ce lien expire dans sept jours.',
    },
    it: {
      subject: (team) => 'Unisciti a {{team}} su pi-kit Cloud'.replace('{{team}}', () => team),
      description: (team, role) =>
        'Hai ricevuto un invito a unirti a {{team}}.'.replace('{{team}}', () => team) +
        ' (' +
        (role === 'operator' ? 'Operatore' : 'Lettore') +
        ') ' +
        "Accedi con l'indirizzo email che ha ricevuto questo invito.",
      review: 'Invito a revisione',
      expires: 'Questo link scade tra sette giorni.',
    },
    es: {
      subject: (team) => 'Únete a {{team}} en pi-kit Cloud'.replace('{{team}}', () => team),
      description: (team, role) =>
        'Te han invitado a unirte a {{team}}.'.replace('{{team}}', () => team) +
        ' (' +
        (role === 'operator' ? 'Operador' : 'Lector') +
        ') ' +
        'Inicie sesión con la dirección de correo electrónico que recibió esta invitación.',
      review: 'Invitación de revisión',
      expires: 'Este enlace expira en siete días.',
    },
    sv: {
      subject: (team) => 'Gå med i {{team}} på pi-kit Cloud'.replace('{{team}}', () => team),
      description: (team, role) =>
        'Du har bjudits in till {{team}}.'.replace('{{team}}', () => team) +
        ' (' +
        (role === 'operator' ? 'Operatör' : 'Läsare') +
        ') ' +
        'Logga in med den e-postadress som fick inbjudan.',
      review: 'Granskningsinbjudan',
      expires: 'Denna länk löper ut om sju dagar.',
    },
    nb: {
      subject: (team) => 'Bli med i {{team}} på pi-kit Cloud'.replace('{{team}}', () => team),
      description: (team, role) =>
        'Du er invitert til å bli med i {{team}}.'.replace('{{team}}', () => team) +
        ' (' +
        (role === 'operator' ? 'Operatør' : 'Leser') +
        ') ' +
        'Logg på med e-postadressen som mottok denne invitasjonen.',
      review: 'Gjennomgang invitasjon',
      expires: 'Denne lenken utløper om syv dager.',
    },
    el: {
      subject: (team) => 'Γίνετε μέλος της ομάδας {{team}} στο pi-kit Cloud'.replace('{{team}}', () => team),
      description: (team, role) =>
        'Έχετε προσκληθεί στην ομάδα {{team}}.'.replace('{{team}}', () => team) +
        ' (' +
        (role === 'operator' ? 'Χειριστής' : 'Θεατής') +
        ') ' +
        'Σύνδεση με τη διεύθυνση ηλεκτρονικού ταχυδρομείου που έλαβε αυτή την πρόσκληση.',
      review: 'Πρόσκληση αναθεώρησης',
      expires: 'Αυτός ο σύνδεσμος λήγει σε επτά ημέρες.',
    },
    he: {
      subject: (team) => 'הצטרפות אל {{team}} ב־pi-kit Cloud'.replace('{{team}}', () => team),
      description: (team, role) =>
        'קיבלת הזמנה להצטרף אל {{team}}.'.replace('{{team}}', () => team) +
        ' (' +
        (role === 'operator' ? 'מפעיל' : 'צפייה') +
        ') ' +
        'רשום עם כתובת הדוא" ל שקיבלה הזמנה זו.',
      review: 'חזרה על ההזמנה',
      expires: 'הקישור הזה פג בעוד שבעה ימים.',
    },
    ru: {
      subject: (team) => 'Присоединяйтесь к команде {{team}} в pi-kit Cloud'.replace('{{team}}', () => team),
      description: (team, role) =>
        'Вас пригласили в команду {{team}}.'.replace('{{team}}', () => team) +
        ' (' +
        (role === 'operator' ? 'Оператор' : 'Наблюдатель') +
        ') ' +
        'Войдите с помощью адреса электронной почты, который получил это приглашение.',
      review: 'Приглашение на пересмотр',
      expires: 'Срок действия этой связи истекает через семь дней.',
    },
    uk: {
      subject: (team) => 'Приєднайтеся до команди {{team}} у pi-kit Cloud'.replace('{{team}}', () => team),
      description: (team, role) =>
        'Вас запрошено до команди {{team}}.'.replace('{{team}}', () => team) +
        ' (' +
        (role === 'operator' ? 'Оператор' : 'Спостерігач') +
        ') ' +
        'Увійдіть за адресою електронної пошти, яка отримала це запрошення.',
      review: 'Огляд запрошення',
      expires: "Цей зв'язок закінчується через сім днів.",
    },
    pl: {
      subject: (team) => 'Dołącz do zespołu {{team}} w pi-kit Cloud'.replace('{{team}}', () => team),
      description: (team, role) =>
        'Otrzymujesz zaproszenie do zespołu {{team}}.'.replace('{{team}}', () => team) +
        ' (' +
        (role === 'operator' ? 'Operator' : 'Obserwator') +
        ') ' +
        'Zaloguj się z adresem e-mail, który otrzymał to zaproszenie.',
      review: 'Przegląd zaproszenia',
      expires: 'This link expires in seven days.',
    },
  };

  static in(locale: CloudLocale = 'en'): InvitationSentences {
    return TeamInvitationTexts.sentences[locale];
  }
}
