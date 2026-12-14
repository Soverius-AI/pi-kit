import { html, type Mailable } from '@nestjs/mail';
import type { CloudLocale, UsageQuery, UsageReport, UsageSource } from '@pi-kit/remote-protocol';
import { UsageEmailTexts } from './usage-email-texts';

export type UsageEmailData = Pick<UsageReport, 'coverage' | 'totals'> & {
  team: string;
  filters: UsageQuery;
  cloudUrl: string;
  locale?: CloudLocale;
};

export class UsageSummaryEmail implements Mailable<UsageEmailData> {
  render({ team, filters, cloudUrl, coverage, totals, locale }: UsageEmailData) {
    const texts = new UsageEmailTexts(locale);
    const { sentences } = texts;
    const subject = sentences.subject[filters.scope];
    const estimate = texts.estimate(totals.cost, coverage);
    const rows = [
      [sentences.requests, texts.count(totals.requests)],
      [sentences.input, texts.count(totals.input)],
      [sentences.output, texts.count(totals.output)],
      [sentences.cacheRead, texts.count(totals.cacheRead)],
      [sentences.cacheWrite, texts.count(totals.cacheWrite)],
      [sentences.cost, `${estimate.value} · ${estimate.detail}`],
      [sentences.measured, sentences.measuredOf(texts.count(coverage.measured), texts.count(coverage.operations))],
    ];
    const gaps = [
      coverage.pending ? sentences.pending(texts.count(coverage.pending)) : '',
      coverage.missing ? sentences.missing(texts.count(coverage.missing)) : '',
      totals.cost.unknownLines ? sentences.unpriced(texts.count(totals.cost.unknownLines)) : '',
    ].filter(Boolean);
    const period = `${team} · ${sentences.period(texts.day(filters.from), texts.day(filters.to))}`;
    const appliedFilters = this.filterLabels(filters, sentences.sources);
    return {
      subject,
      text: [
        subject,
        period,
        ...appliedFilters,
        '',
        ...rows.map(([label, value]) => `${label}: ${value}`),
        '',
        ...gaps,
        '',
        cloudUrl,
      ].join('\n'),
      html: html`
        <main
          dir="${locale === 'he' ? 'rtl' : 'ltr'}"
          style="font-family:system-ui,sans-serif;color:#20242a;max-width:38rem;margin:2rem auto"
        >
          <h1>${subject}</h1>
          <p>${period}</p>
          ${appliedFilters.length ? html`<p>${appliedFilters.join(' · ')}</p>` : ''}
          <table style="width:100%;border-collapse:collapse;text-align:left">
            <tbody>
              ${rows.map(
                ([label, value]) => html`
                  <tr>
                    <th scope="row" style="border-bottom:1px solid #d6dbe0;padding:.6rem">${label}</th>
                    <td style="border-bottom:1px solid #d6dbe0;padding:.6rem;text-align:right">${value}</td>
                  </tr>
                `,
              )}
            </tbody>
          </table>
          ${
            gaps.length
              ? html`<ul>
                  ${gaps.map((gap) => html`<li>${gap}</li>`)}
                </ul>`
              : ''
          }
          <p><a href="${cloudUrl}">${sentences.open}</a></p>
        </main>
      `,
    };
  }

  private filterLabels(
    { project, source, provider, model }: UsageQuery,
    sources: Record<UsageSource, string>,
  ): string[] {
    const repo = project ? URL.parse(project) : null;
    const projectName =
      repo?.protocol === 'https:'
        ? repo.pathname
            .split('/')
            .filter(Boolean)
            .at(-1)
            ?.replace(/\.git$/, '')
        : project;
    return [projectName, source && sources[source], [provider, model].filter(Boolean).join(' / ')].filter(
      (label): label is string => !!label,
    );
  }
}
