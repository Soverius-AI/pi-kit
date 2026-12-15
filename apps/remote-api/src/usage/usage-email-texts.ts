import { INTERFACE_LOCALES } from '@pi-kit/i18n/locales';
import {
  UsageDateRange,
  UsageSpend,
  type CloudLocale,
  type UsageCoverage,
  type UsageScope,
  type UsageSource,
  type UsageSpendKind,
  type UsageTotals,
} from '@pi-kit/remote-protocol';

type UsageEmailSentences = {
  subject: Record<UsageScope, string>;
  period(from: string, to: string): string;
  sources: Record<UsageSource, string>;
  requests: string;
  input: string;
  output: string;
  cacheRead: string;
  cacheWrite: string;
  cost: string;
  measured: string;
  measuredOf(measured: string, operations: string): string;
  pending(count: string): string;
  missing(count: string): string;
  unpriced(count: string): string;
  estimates: Record<UsageSpendKind, string>;
  unknown: string;
  lessThan(amount: string): string;
  open: string;
};

export class UsageEmailTexts {
  private static readonly sentences: Record<CloudLocale, UsageEmailSentences> = {
    en: {
      subject: { team: 'Your pi-kit Cloud team usage summary', mine: 'Your pi-kit Cloud usage summary' },
      period: (from, to) => `${from} to ${to} (UTC)`,
      sources: { local: 'Local turns', runner: 'Runner jobs', interactive: 'Interactive prompts' },
      requests: 'Model requests',
      input: 'Input tokens',
      output: 'Output tokens',
      cacheRead: 'Cache read tokens',
      cacheWrite: 'Cache write tokens',
      cost: 'Estimated cost',
      measured: 'Measured operations',
      measuredOf: (measured, operations) => `${measured} of ${operations}`,
      pending: (count) => `${count} operations awaiting a report`,
      missing: (count) => `${count} operations without measurements`,
      unpriced: (count) => `${count} measurements without prices`,
      estimates: {
        estimated: 'Estimated',
        partial: 'Partial estimate',
        unknown: 'Incomplete cost data',
        free: 'No model requests',
        unmeasured: 'No measured cost',
      },
      unknown: 'Unknown',
      lessThan: (amount) => `Less than ${amount}`,
      open: 'Open pi-kit Cloud',
    },
    de: {
      subject: {
        team: 'Nutzungsbericht deines Teams bei pi-kit Cloud',
        mine: 'Dein Nutzungsbericht bei pi-kit Cloud',
      },
      period: (from, to) => `${from} bis ${to} (UTC)`,
      sources: { local: 'Lokale Dialogrunden', runner: 'Runner-Jobs', interactive: 'Interaktive Prompts' },
      requests: 'Modellanfragen',
      input: 'Eingabe-Token',
      output: 'Ausgabe-Token',
      cacheRead: 'Cache-Lesezugriffe',
      cacheWrite: 'Cache-Schreibzugriffe',
      cost: 'Geschätzte Kosten',
      measured: 'Gemessene Vorgänge',
      measuredOf: (measured, operations) => `${measured} von ${operations}`,
      pending: (count) => `${count} Vorgänge warten auf einen Bericht`,
      missing: (count) => `${count} Vorgänge ohne Messwerte`,
      unpriced: (count) => `${count} Messwerte ohne Preis`,
      estimates: {
        estimated: 'Geschätzt',
        partial: 'Teilschätzung',
        unknown: 'Unvollständige Kostendaten',
        free: 'Keine Modellanfragen',
        unmeasured: 'Keine gemessenen Kosten',
      },
      unknown: 'Unbekannt',
      lessThan: (amount) => `Weniger als ${amount}`,
      open: 'pi-kit Cloud öffnen',
    },
    tr: {
      subject: { team: 'pi-kit Cloud takım kullanım özetiniz', mine: 'pi-kit Cloud kullanım özetiniz' },
      period: (from, to) => from + ' – ' + to + ' (UTC)',
      sources: { local: 'Yerel turlar', runner: 'Runner işleri', interactive: 'Etkileşimli istemler' },
      requests: 'Model istekleri',
      input: 'Giriş jetonları',
      output: 'Çıkış jetonları',
      cacheRead: 'Önbellek okuma',
      cacheWrite: 'Önbellek yazıyor',
      cost: 'Tahmini maliyet',
      measured: 'Ölçülen işlemler',
      measuredOf: (measured, operations) => measured + ' / ' + operations,
      pending: (count) => '{{count}} operasyon raporu bekliyor'.replace('{{count}}', () => count),
      missing: (count) => '{{count}} ölçümsüz işlem'.replace('{{count}}', () => count),
      unpriced: (count) => '{{count}} Ölçüler Fiyatsız'.replace('{{count}}', () => count),
      estimates: {
        estimated: 'Tahmini',
        partial: 'Kısmi tahmin',
        unknown: 'Eksik maliyet verileri',
        free: 'Model istekleri yok',
        unmeasured: 'Ölçülen maliyet yok',
      },
      unknown: 'Bilinmeyen',
      lessThan: (amount) => "{{amount}}'ten az".replace('{{amount}}', () => amount),
      open: 'pi-kit Cloud’u aç',
    },
    'zh-Hans': {
      subject: { team: '您的 pi-kit Cloud 团队使用总结', mine: '您的pi-kit Cloud使用概述' },
      period: (from, to) => from + ' – ' + to + ' (UTC)',
      sources: { local: '本地对话轮次', runner: '跑步工作', interactive: '互动快递' },
      requests: '模型请求',
      input: '入口 代币',
      output: '出售代币',
      cacheRead: '藏书阅读',
      cacheWrite: '藏书写',
      cost: '估计成本',
      measured: '测量操作',
      measuredOf: (measured, operations) => measured + ' / ' + operations,
      pending: (count) => '{{count}} 操作等待报告'.replace('{{count}}', () => count),
      missing: (count) => '{{count}} 操作无测量'.replace('{{count}}', () => count),
      unpriced: (count) => '{{count}} 测量无价格'.replace('{{count}}', () => count),
      estimates: {
        estimated: '估计',
        partial: '部分估计',
        unknown: '成本数据不完整',
        free: '没有模型请求',
        unmeasured: '无计价',
      },
      unknown: '未知',
      lessThan: (amount) => '比{{amount}}小'.replace('{{amount}}', () => amount),
      open: '打开 pi-kit Cloud',
    },
    ja: {
      subject: { team: 'pi-kit Cloud チームの使用概要', mine: 'pi-kit Cloudの使用概要' },
      period: (from, to) => from + ' – ' + to + ' (UTC)',
      sources: { local: 'ローカルのターン', runner: 'ランナー 仕事', interactive: 'インタラクティブスピード' },
      requests: 'モデル要求',
      input: 'トークン入力',
      output: 'トークン出力',
      cacheRead: 'キャッシュ 読書',
      cacheWrite: '隠し書き',
      cost: '推定コスト',
      measured: '測定操作',
      measuredOf: (measured, operations) => measured + ' / ' + operations,
      pending: (count) => '{{count}} オペレーション レポートを待つ'.replace('{{count}}', () => count),
      missing: (count) => '{{count}} 操作 測定なし'.replace('{{count}}', () => count),
      unpriced: (count) => '{{count}} 価格なしの測定'.replace('{{count}}', () => count),
      estimates: {
        estimated: '推定',
        partial: '部分的な評価',
        unknown: 'コストデータ不完全',
        free: 'モデル要求なし',
        unmeasured: '計測費用なし',
      },
      unknown: '未知',
      lessThan: (amount) => '{{amount}}より小さい'.replace('{{amount}}', () => amount),
      open: 'pi-kit Cloud を開く',
    },
    fr: {
      subject: {
        team: "Votre résumé d'utilisation de pi-kit Cloud team",
        mine: "Votre résumé d'utilisation pi-kit Cloud",
      },
      period: (from, to) => from + ' – ' + to + ' (UTC)',
      sources: { local: 'Tours locaux', runner: 'Runner jobs', interactive: 'Invites interactives' },
      requests: 'Demandes types',
      input: "Jetons d'entrée",
      output: 'Jetons de sortie',
      cacheRead: 'Cache lit',
      cacheWrite: 'Cache écrit',
      cost: 'Coût estimatif',
      measured: 'Opérations mesurées',
      measuredOf: (measured, operations) => measured + ' / ' + operations,
      pending: (count) => "{{count}} opérations en attente d'un rapport".replace('{{count}}', () => count),
      missing: (count) => '{{count}} opérations sans mesures'.replace('{{count}}', () => count),
      unpriced: (count) => '{{count}} mesures sans prix'.replace('{{count}}', () => count),
      estimates: {
        estimated: 'Montant estimatif',
        partial: 'Estimation partielle',
        unknown: 'Données incomplètes sur les coûts',
        free: 'Aucune demande de modèle',
        unmeasured: 'Aucun coût mesuré',
      },
      unknown: 'Inconnu',
      lessThan: (amount) => 'Moins de {{amount}}'.replace('{{amount}}', () => amount),
      open: 'Ouvrir pi-kit Cloud',
    },
    it: {
      subject: {
        team: 'Il tuo riepilogo di utilizzo del team pi-kit Cloud',
        mine: 'Il tuo riepilogo di utilizzo pi-kit Cloud',
      },
      period: (from, to) => from + ' – ' + to + ' (UTC)',
      sources: { local: 'Turni locali', runner: 'Lavori di Runner', interactive: 'Prompt interattivi' },
      requests: 'Richieste di modello',
      input: 'Token di ingresso',
      output: 'Token di output',
      cacheRead: 'Cache legge',
      cacheWrite: 'Cache scrive',
      cost: 'Costo stimato',
      measured: 'Operazioni misurate',
      measuredOf: (measured, operations) => measured + ' / ' + operations,
      pending: (count) => '{{count}} operazioni in attesa di un rapporto'.replace('{{count}}', () => count),
      missing: (count) => '{{count}} operazioni senza misurazioni'.replace('{{count}}', () => count),
      unpriced: (count) => '{{count}} misure senza prezzi'.replace('{{count}}', () => count),
      estimates: {
        estimated: 'Stima',
        partial: 'Stima parziale',
        unknown: 'Dati di costo incompleti',
        free: 'Nessuna richiesta di modello',
        unmeasured: 'Nessun costo misurato',
      },
      unknown: 'Sconosciuto',
      lessThan: (amount) => 'inferiore a {{amount}}'.replace('{{amount}}', () => amount),
      open: 'Apri pi-kit Cloud',
    },
    es: {
      subject: { team: 'Resumen de uso de su equipo pi-kit Cloud', mine: 'Su resumen de uso del pi-kit Cloud' },
      period: (from, to) => from + ' – ' + to + ' (UTC)',
      sources: { local: 'Turnos locales', runner: 'Trabajos de corredor', interactive: 'Mensajes interactivos' },
      requests: 'Solicitudes de modelo',
      input: 'Tokens de entrada',
      output: 'Tokens de salida',
      cacheRead: 'Caché lee',
      cacheWrite: 'Caché escribe',
      cost: 'Coste estimado',
      measured: 'Operaciones medidas',
      measuredOf: (measured, operations) => measured + ' / ' + operations,
      pending: (count) => '{{count}} operaciones esperando un informe'.replace('{{count}}', () => count),
      missing: (count) => '{{count}} operaciones sin mediciones'.replace('{{count}}', () => count),
      unpriced: (count) => '{{count}} mediciones sin precios'.replace('{{count}}', () => count),
      estimates: {
        estimated: 'Estimaciones',
        partial: 'Estimación parcial',
        unknown: 'Datos de costes incompletos',
        free: 'No hay solicitudes de modelo',
        unmeasured: 'Sin costo medido',
      },
      unknown: 'Desconocido',
      lessThan: (amount) => 'Menos de {{amount}}'.replace('{{amount}}', () => amount),
      open: 'Abrir pi-kit Cloud',
    },
    sv: {
      subject: {
        team: 'Din pi-kit Cloud-gruppanvändningssammanfattning',
        mine: 'Din pi-kit Cloud användningssammanfattning',
      },
      period: (from, to) => from + ' – ' + to + ' (UTC)',
      sources: { local: 'Lokala turer', runner: 'Runner jobb', interactive: 'Interaktiva uppmaningar' },
      requests: 'Modellförfrågningar',
      input: 'Inmatningstokens',
      output: 'Utmatningstokens',
      cacheRead: 'Cache läser',
      cacheWrite: 'Cache skriver',
      cost: 'Beräknad kostnad',
      measured: 'Uppmätta transaktioner',
      measuredOf: (measured, operations) => measured + ' / ' + operations,
      pending: (count) => '{{count}} operationer väntar på en rapport'.replace('{{count}}', () => count),
      missing: (count) => '{{count}} operationer utan mätningar'.replace('{{count}}', () => count),
      unpriced: (count) => '{{count}} mätningar utan priser'.replace('{{count}}', () => count),
      estimates: {
        estimated: 'Beräknad',
        partial: 'Delvis uppskattning',
        unknown: 'Ofullständiga kostnadsuppgifter',
        free: 'Inga modellförfrågningar',
        unmeasured: 'Ingen uppmätt kostnad',
      },
      unknown: 'Okänd',
      lessThan: (amount) => 'Mindre än {{amount}}'.replace('{{amount}}', () => amount),
      open: 'Öppna pi-kit Cloud',
    },
    nb: {
      subject: { team: 'Oppsummering av pi-kit Cloud-teamets bruk', mine: 'Ditt pi-kit Cloud brukssammendrag' },
      period: (from, to) => from + ' – ' + to + ' (UTC)',
      sources: { local: 'Lokale runder', runner: 'Runner jobber', interactive: 'Interaktive spørsmål' },
      requests: 'Modellforespørsler',
      input: 'Inndata-tokens',
      output: 'Utdata- tokens',
      cacheRead: 'Cache leser',
      cacheWrite: 'Cache skriver',
      cost: 'Estimert kostnad',
      measured: 'Målte operasjoner',
      measuredOf: (measured, operations) => measured + ' / ' + operations,
      pending: (count) => '{{count}} operasjoner venter på en rapport'.replace('{{count}}', () => count),
      missing: (count) => '{{count}} operasjoner uten målinger'.replace('{{count}}', () => count),
      unpriced: (count) => '{{count}} målinger uten priser'.replace('{{count}}', () => count),
      estimates: {
        estimated: 'Estimert',
        partial: 'Delvis estimat',
        unknown: 'Ufullstendige kostnadsdata',
        free: 'Ingen modellforespørsler',
        unmeasured: 'Ingen målte kostnader',
      },
      unknown: 'Ukjent',
      lessThan: (amount) => 'Mindre enn {{amount}}'.replace('{{amount}}', () => amount),
      open: 'Åpne pi-kit Cloud',
    },
    el: {
      subject: { team: 'Η σύνοψη χρήσης της ομάδας pi-kit Cloud', mine: 'Η σύνοψη χρήσης pi-kit Cloud' },
      period: (from, to) => from + ' – ' + to + ' (UTC)',
      sources: { local: 'Τοπικοί γύροι', runner: 'Εργασίες δρομέα', interactive: 'Διαδραστικές προτροπές' },
      requests: 'Αιτήσεις μοντέλου',
      input: 'Σημάδια εισόδου',
      output: 'Σημάδια εξόδου',
      cacheRead: 'Η προσωρινή μνήμη διαβάζει',
      cacheWrite: 'Η προσωρινή μνήμη γράφει',
      cost: 'Εκτιμώμενο κόστος',
      measured: 'Μετρημένες πράξεις',
      measuredOf: (measured, operations) => measured + ' / ' + operations,
      pending: (count) => '{{count}} επιχειρήσεις που περιμένουν αναφορά'.replace('{{count}}', () => count),
      missing: (count) => '{{count}} πράξεις χωρίς μετρήσεις'.replace('{{count}}', () => count),
      unpriced: (count) => '{{count}} μετρήσεις χωρίς τιμές'.replace('{{count}}', () => count),
      estimates: {
        estimated: 'Εκτιμώμενη',
        partial: 'Μερική εκτίμηση',
        unknown: 'Μη πλήρη δεδομένα κόστους',
        free: 'Χωρίς αιτήσεις μοντέλων',
        unmeasured: 'Χωρίς μετρημένο κόστος',
      },
      unknown: 'Άγνωστο',
      lessThan: (amount) => 'Λιγότερο από {{amount}}'.replace('{{amount}}', () => amount),
      open: 'Άνοιγμα pi-kit Cloud',
    },
    he: {
      subject: { team: 'סיכום השימוש שלך ב-pi-kit Cloud צוות', mine: 'סיכום השימוש pi-kit Cloud שלך' },
      period: (from, to) => from + ' – ' + to + ' (UTC)',
      sources: { local: 'סבבים מקומיים', runner: 'עבודות הפעלה', interactive: '& הפעל את ההנחות' },
      requests: 'בקשות לדוגמה',
      input: 'אסימונים קלט',
      output: 'אסימונים פלט',
      cacheRead: 'מטמון קורא',
      cacheWrite: 'מטמון כותב',
      cost: 'מחיר משוער',
      measured: 'פעולות מכוונות',
      measuredOf: (measured, operations) => measured + ' / ' + operations,
      pending: (count) => '{{count}} מבצעים מחכים לדיווח.'.replace('{{count}}', () => count),
      missing: (count) => '{{count}} פעולות ללא מדידות'.replace('{{count}}', () => count),
      unpriced: (count) => '{{count}} מדידות ללא מחירים'.replace('{{count}}', () => count),
      estimates: {
        estimated: 'מוערך',
        partial: 'הערכה חלקית',
        unknown: 'מידע עלויות לא הושלמה',
        free: 'אין בקשות לדגם',
        unmeasured: 'אין מחיר נמדד',
      },
      unknown: 'לא ידוע',
      lessThan: (amount) => 'פחות מ-{{amount}}'.replace('{{amount}}', () => amount),
      open: 'פתיחת pi-kit Cloud',
    },
    ru: {
      subject: {
        team: 'Ваше резюме использования команды pi-kit Cloud',
        mine: 'Ваше резюме pi-kit Cloud использования',
      },
      period: (from, to) => from + ' – ' + to + ' (UTC)',
      sources: { local: 'Локальные ходы', runner: 'Вакансии бегунов', interactive: 'Интерактивные подсказки' },
      requests: 'Типовые запросы',
      input: 'Входные токены',
      output: 'Токены вывода',
      cacheRead: 'Кэш читает',
      cacheWrite: 'Кэш пишет',
      cost: 'Сметные расходы',
      measured: 'Измеренные операции',
      measuredOf: (measured, operations) => measured + ' / ' + operations,
      pending: (count) => '{{count}} операции ждут отчета'.replace('{{count}}', () => count),
      missing: (count) => '{{count}} операции без измерений'.replace('{{count}}', () => count),
      unpriced: (count) => '{{count}} измерения без цен'.replace('{{count}}', () => count),
      estimates: {
        estimated: 'Сметные расходы',
        partial: 'Частичная смета',
        unknown: 'Неполные данные о расходах',
        free: 'Нет запросов на модель',
        unmeasured: 'Отсутствие измеренных затрат',
      },
      unknown: 'Неизвестный',
      lessThan: (amount) => 'меньше {{amount}}'.replace('{{amount}}', () => amount),
      open: 'Открыть pi-kit Cloud',
    },
    uk: {
      subject: { team: 'Ваші pi-kit Cloud резюме використання команди', mine: 'Ваші pi-kit Cloud резюме використання' },
      period: (from, to) => from + ' – ' + to + ' (UTC)',
      sources: { local: 'Локальні ходи', runner: 'Робота бігуна', interactive: 'Інтерактивні підказки' },
      requests: 'Модель запитів',
      input: 'Вхідні жетони',
      output: 'Вихідні жетони',
      cacheRead: 'Кеш читає',
      cacheWrite: 'Кеш пише',
      cost: 'Орієнтовна вартість',
      measured: 'Вимірювані операції',
      measuredOf: (measured, operations) => measured + ' / ' + operations,
      pending: (count) => '{{count}} операції чекають звіту'.replace('{{count}}', () => count),
      missing: (count) => '{{count}} операції без вимірювань'.replace('{{count}}', () => count),
      unpriced: (count) => '{{count}} вимірювання без цін'.replace('{{count}}', () => count),
      estimates: {
        estimated: 'Оцінений',
        partial: 'Часткова оцінка',
        unknown: 'Неповні дані про вартість',
        free: 'Немає запитів на моделі',
        unmeasured: 'Без вимірюваних витрат',
      },
      unknown: 'Невідомий',
      lessThan: (amount) => 'менше {{amount}}'.replace('{{amount}}', () => amount),
      open: 'Відкрити pi-kit Cloud',
    },
    pl: {
      subject: {
        team: 'Twój zespół pi-kit Cloud Podsumowanie użytkowania',
        mine: 'Twój pi-kit Cloud Podsumowanie użytkowania',
      },
      period: (from, to) => from + ' – ' + to + ' (UTC)',
      sources: { local: 'Lokalne tury', runner: 'Praca Runner', interactive: 'Interaktywne szybkie' },
      requests: 'Wzór wniosków',
      input: 'Wprowadź tokeny',
      output: 'Wyjście tokenów',
      cacheRead: 'Cache czyta',
      cacheWrite: 'Książki skryte',
      cost: 'Szacunkowy koszt',
      measured: 'Operacje zmierzone',
      measuredOf: (measured, operations) => measured + ' / ' + operations,
      pending: (count) => 'Operacje {{count}} czekają na raport'.replace('{{count}}', () => count),
      missing: (count) => '{{count}} operacje bez pomiarów'.replace('{{count}}', () => count),
      unpriced: (count) => '{{count}} pomiarów bez cen'.replace('{{count}}', () => count),
      estimates: {
        estimated: 'szacunkowe',
        partial: 'Częściowa szacunkowa',
        unknown: 'Niepełne dane kosztów',
        free: 'Nie ma żądań modelowych',
        unmeasured: 'Bez wymiernych kosztów',
      },
      unknown: 'Nieznany',
      lessThan: (amount) => 'Mniej niż {{amount}}'.replace('{{amount}}', () => amount),
      open: 'Otwórz pi-kit Cloud',
    },
  };

  readonly sentences: UsageEmailSentences;
  private readonly format: string;

  constructor(locale: CloudLocale = 'en') {
    this.sentences = UsageEmailTexts.sentences[locale];
    this.format = INTERFACE_LOCALES[locale].locale;
  }

  count(value: number): string {
    return new Intl.NumberFormat(this.format).format(value);
  }

  day(day: string): string {
    return new Intl.DateTimeFormat(this.format, { dateStyle: 'medium', timeZone: 'UTC' }).format(
      UsageDateRange.midnight(day),
    );
  }

  usd(value: number): string {
    if (value === 0) return this.money(0, 0);
    if (value < 0.0001) return this.sentences.lessThan(this.money(0.0001, 4));
    return this.money(value, value < 0.01 ? 4 : 2);
  }

  estimate(cost: UsageTotals['cost'], coverage: UsageCoverage): { value: string; detail: string } {
    const spend = new UsageSpend(cost, coverage);
    const amount = this.usd(cost.estimatedUsd);
    const detail = this.sentences.estimates[spend.kind];
    switch (spend.kind) {
      case 'estimated':
        return { value: amount, detail };
      case 'partial':
        return { value: spend.lowerBound ? `≥ ${amount}` : amount, detail };
      case 'unknown':
        return { value: this.sentences.unknown, detail };
      case 'free':
        return { value: this.usd(0), detail };
      case 'unmeasured':
        return { value: '—', detail };
    }
  }

  private money(value: number, digits: number): string {
    return new Intl.NumberFormat(this.format, {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(value);
  }
}
