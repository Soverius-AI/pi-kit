import 'reflect-metadata';
import type { Mailer } from '@nestjs/mail';
import type { CloudLocale } from '@pi-kit/remote-protocol';
import { describe, expect, it, vi } from 'vitest';
import type { CloudAccountsService } from '../identity/cloud-accounts.service';
import type { RemotePrincipalService } from '../identity/remote-principal.service';
import type { CloudMailTransport } from '../mail/cloud-mail.transport';
import type { TeamAccess } from '../teams/team-access.service';
import type { TeamAudit } from '../teams/team-audit.service';
import { UsageSummaryEmail, type UsageEmailData } from './usage-email';
import { UsageEmailService } from './usage-email.service';
import { UsageEmailTexts } from './usage-email-texts';
import type { UsageReader } from './usage-reader.service';
import { UsageReportsService } from './usage-reports.service';

const TEAM = '1d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01';
const report: UsageEmailData = {
  team: 'Engineering',
  cloudUrl: 'https://cloud.example.test',
  filters: {
    scope: 'team',
    from: '2026-11-01',
    to: '2026-11-30',
    project: 'https://github.com/acme/widgets.git',
    source: 'runner',
  },
  coverage: { operations: 1500, measured: 1200, pending: 100, missing: 200 },
  totals: {
    requests: 1234,
    input: 2345678,
    output: 345678,
    cacheRead: 4567,
    cacheWrite: 567,
    cost: { estimatedUsd: 1234.5, estimatedLines: 3, zeroLines: 0, unknownLines: 2 },
  },
};

describe('Usage summary email', () => {
  const render = (data: UsageEmailData) => {
    const mail = new UsageSummaryEmail().render(data);
    return { ...mail, html: String(mail.html), lines: mail.text.split('\n') };
  };

  it('writes English for an English reader and for a reader without a language', () => {
    const mail = render(report);
    expect(render({ ...report, locale: 'en' })).toEqual(mail);
    expect(mail.subject).toBe('Your pi-kit Cloud team usage summary');
    expect(mail.lines).toEqual([
      'Your pi-kit Cloud team usage summary',
      'Engineering · Nov 1, 2026 to Nov 30, 2026 (UTC)',
      'widgets',
      'Runner jobs',
      '',
      'Model requests: 1,234',
      'Input tokens: 2,345,678',
      'Output tokens: 345,678',
      'Cache read tokens: 4,567',
      'Cache write tokens: 567',
      'Estimated cost: ≥ $1,234.50 · Partial estimate',
      'Measured operations: 1,200 of 1,500',
      '',
      '100 operations awaiting a report',
      '200 operations without measurements',
      '2 measurements without prices',
      '',
      'https://cloud.example.test',
    ]);
    expect(mail.html).toContain('<a href="https://cloud.example.test">Open pi-kit Cloud</a>');
    expect(render({ ...report, filters: { ...report.filters, scope: 'mine' } }).subject).toBe(
      'Your pi-kit Cloud usage summary',
    );
  });

  it('writes German with German numbers, money and dates for a German reader', () => {
    const mail = render({ ...report, locale: 'de' });
    expect(mail.subject).toBe('Nutzungsbericht deines Teams bei pi-kit Cloud');
    expect(mail.lines.map((line) => line.replaceAll(' ', ' '))).toEqual([
      'Nutzungsbericht deines Teams bei pi-kit Cloud',
      'Engineering · 01.11.2026 bis 30.11.2026 (UTC)',
      'widgets',
      'Runner-Jobs',
      '',
      'Modellanfragen: 1.234',
      'Eingabe-Token: 2.345.678',
      'Ausgabe-Token: 345.678',
      'Cache-Lesezugriffe: 4.567',
      'Cache-Schreibzugriffe: 567',
      'Geschätzte Kosten: ≥ 1.234,50 $ · Teilschätzung',
      'Gemessene Vorgänge: 1.200 von 1.500',
      '',
      '100 Vorgänge warten auf einen Bericht',
      '200 Vorgänge ohne Messwerte',
      '2 Messwerte ohne Preis',
      '',
      'https://cloud.example.test',
    ]);
    expect(mail.html).toContain('<a href="https://cloud.example.test">pi-kit Cloud öffnen</a>');
    expect(mail.html).toContain('<h1>Nutzungsbericht deines Teams bei pi-kit Cloud</h1>');
    expect(render({ ...report, locale: 'de', filters: { ...report.filters, scope: 'mine' } }).subject).toBe(
      'Dein Nutzungsbericht bei pi-kit Cloud',
    );
    expect(render({ ...report, locale: 'de', filters: { ...report.filters, source: 'interactive' } }).lines).toContain(
      'Interaktive Prompts',
    );
  });

  it.each<[CloudLocale, string[]]>([
    ['en', ['$0', 'Less than $0.0001', '$0.0046', '$12.35', '$1,234.50']],
    ['de', ['0 $', 'Weniger als 0,0001 $', '0,0046 $', '12,35 $', '1.234,50 $']],
  ])('formats money for %s', (locale, expected) => {
    const texts = new UsageEmailTexts(locale);
    expect([0, 0.00001, 0.00456, 12.345, 1234.5].map((value) => texts.usd(value).replaceAll(' ', ' '))).toEqual(
      expected,
    );
  });

  it.each<[CloudLocale, string[]]>([
    [
      'en',
      [
        '$12.35 · Estimated',
        '≥ $12.35 · Partial estimate',
        'Less than $0.0001 · Partial estimate',
        'Unknown · Incomplete cost data',
        '$0 · No model requests',
        '— · No measured cost',
      ],
    ],
    [
      'de',
      [
        '12,35 $ · Geschätzt',
        '≥ 12,35 $ · Teilschätzung',
        'Weniger als 0,0001 $ · Teilschätzung',
        'Unbekannt · Unvollständige Kostendaten',
        '0 $ · Keine Modellanfragen',
        '— · Keine gemessenen Kosten',
      ],
    ],
  ])('describes every kind of estimate for %s', (locale, expected) => {
    const texts = new UsageEmailTexts(locale);
    const measured = { operations: 4, measured: 4, pending: 0, missing: 0 };
    const cost = (estimatedUsd: number, estimatedLines: number, zeroLines = 0, unknownLines = 0) => ({
      estimatedUsd,
      estimatedLines,
      zeroLines,
      unknownLines,
    });
    const estimates = [
      texts.estimate(cost(12.345, 2), measured),
      texts.estimate(cost(12.345, 2, 0, 1), measured),
      texts.estimate(cost(0.00002, 1), { ...measured, measured: 3, missing: 1 }),
      texts.estimate(cost(0, 0), { ...measured, measured: 3, pending: 1 }),
      texts.estimate(cost(0, 0, 2), measured),
      texts.estimate(cost(0, 0), measured),
    ];
    expect(estimates.map(({ value, detail }) => `${value} · ${detail}`.replaceAll(' ', ' '))).toEqual(expected);
  });
});

describe('Usage email recipient', () => {
  it.each<[CloudLocale | undefined, string]>([
    ['de', 'Nutzungsbericht deines Teams bei pi-kit Cloud'],
    ['en', 'Your pi-kit Cloud team usage summary'],
    [undefined, 'Your pi-kit Cloud team usage summary'],
  ])('writes to the requester in their account language (%s)', async (locale, subject) => {
    const sent: { to: string; data: UsageEmailData }[] = [];
    const mailer = {
      send: vi.fn(async (_mail: unknown, options: { to: string; data: UsageEmailData }) => sent.push(options)),
    };
    const accounts = {
      matchesVerifiedEmail: vi.fn(async () => true),
      locales: vi.fn(async () => new Map(locale ? [['member-a', locale]] : [])),
    };
    const reports = new UsageReportsService(
      {
        account: () => ({ subject: 'member-a', verifiedEmail: 'member@example.test' }),
        publicOrigin: 'https://cloud.example.test',
      } as unknown as RemotePrincipalService,
      { membership: async () => ({ teamId: TEAM, name: 'Engineering', role: 'owner' }) } as unknown as TeamAccess,
      { record: async () => undefined } as unknown as TeamAudit,
      accounts as unknown as CloudAccountsService,
      { summary: async () => ({ coverage: report.coverage, totals: report.totals }) } as unknown as UsageReader,
      new UsageEmailService(mailer as unknown as Mailer, { from: 'cloud@example.test' } as CloudMailTransport),
    );
    await reports.sendEmail(TEAM, { scope: 'team', from: '2026-11-01', to: '2026-11-30' }, {});
    expect(accounts.locales).toHaveBeenCalledWith(['member-a']);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('member@example.test');
    expect(sent[0].data.locale).toBe(locale);
    expect(new UsageSummaryEmail().render(sent[0].data).subject).toBe(subject);
  });
});
