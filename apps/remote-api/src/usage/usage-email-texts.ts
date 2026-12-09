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
  private static readonly formats: Record<CloudLocale, string> = { en: 'en-US', de: 'de-DE' };
  private static readonly sentences: Record<CloudLocale, UsageEmailSentences> = {
    en: {
      subject: { team: 'Your pi-kit Cloud team usage summary', mine: 'Your pi-kit Cloud usage summary' },
      period: (from, to) => `${from} to ${to} (UTC)`,
      sources: { runner: 'Runner jobs', interactive: 'Interactive prompts' },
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
      sources: { runner: 'Runner-Jobs', interactive: 'Interaktive Prompts' },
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
  };

  readonly sentences: UsageEmailSentences;
  private readonly format: string;

  constructor(locale: CloudLocale = 'en') {
    this.sentences = UsageEmailTexts.sentences[locale];
    this.format = UsageEmailTexts.formats[locale];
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
