import { Component, computed, inject, input, output, signal } from '@angular/core';
import { PkEmptyState, PkSegmented, type PkSegmentOption } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import {
  UsageDateRange,
  type UsageCoverage,
  type UsageDay,
  type UsageReport,
  type UsageTotals,
} from '@pi-kit/remote-protocol';
import type { UsageDrillDown } from './usage-drill-down';
import { UsagePresentation } from './usage-presentation';

type Metric = 'cost' | 'tokens' | 'requests' | 'operations';
type BarState = 'idle' | 'complete' | 'partial' | 'unknown';
type UsageBar = { day: string; height: number; state: BarState; label: string };
type UsageDelta = { text: string; tone: 'up' | 'down' | 'flat' | 'none' };

@Component({
  selector: 'pk-usage-overview',
  imports: [PkEmptyState, PkSegmented, TranslocoPipe],
  templateUrl: './usage-overview.html',
  styleUrl: './usage-overview.css',
})
export class UsageOverview {
  readonly report = input.required<UsageReport>();
  readonly filtered = input(false);
  readonly resetFilters = output();
  protected readonly localTurns = computed(
    () => this.report().bySource.find((row) => row.source === 'local')?.coverage.operations,
  );
  readonly modelFiltered = input(false);
  readonly drillDown = output<UsageDrillDown>();
  readonly showBreakdown = output<'models' | 'projects'>();
  protected readonly format = inject(UsagePresentation);
  private readonly language = inject(Language);
  private readonly days = computed(() => ({
    short: new Intl.DateTimeFormat(this.language.locale(), { month: 'short', day: 'numeric', timeZone: 'UTC' }),
    long: new Intl.DateTimeFormat(this.language.locale(), {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }),
  }));
  protected readonly metric = signal<string | undefined>('tokens');
  protected readonly headline = computed(() => {
    const { totals, coverage } = this.report();
    return this.format.headline(totals.cost, coverage);
  });
  protected readonly rankings = computed(() => {
    const usage = this.report();
    return [
      {
        title: 'cloud.usage.rankings.models',
        dimension: 'models' as const,
        rows: [...usage.byModel]
          .sort((a, b) => this.format.tokens(b) - this.format.tokens(a))
          .slice(0, 5)
          .map(({ provider, model, ...totals }) => ({
            key: `${provider}|${model}`,
            label: `${provider} / ${model}`,
            filter: { provider, model },
            totals,
          })),
      },
      {
        title: 'cloud.usage.rankings.projects',
        dimension: 'projects' as const,
        rows: [...usage.byProject]
          .sort((a, b) => this.format.tokens(b) - this.format.tokens(a))
          .slice(0, 5)
          .map(({ project, ...totals }) => ({ key: project, label: project, filter: { project }, totals })),
      },
    ];
  });
  protected readonly metricOptions = computed<readonly PkSegmentOption[]>(() => [
    { value: 'tokens', label: this.language.t('cloud.usage.metrics.tokens') },
    { value: 'cost', label: this.language.t('cloud.usage.metrics.cost') },
    { value: 'requests', label: this.language.t('cloud.usage.metrics.requests') },
    { value: 'operations', label: this.language.t('cloud.usage.metrics.operations') },
  ]);
  protected readonly bars = computed<UsageBar[]>(() => {
    const days = this.report().daily ?? [];
    const metric = (this.metric() ?? 'tokens') as Metric;
    const values = days.map((day) => this.dayValue(day, metric));
    const max = Math.max(0, ...values);
    return days.map((day, index) => {
      const value = values[index];
      const state = this.dayState(day, metric);
      return {
        day: day.day,
        height: max > 0 ? Math.max(value > 0 ? 2 : 0, (value / max) * 100) : 0,
        state,
        label: `${this.days().long.format(UsageDateRange.midnight(day.day))}: ${this.dayText(day, metric)}`,
      };
    });
  });

  protected readonly barStates = computed(() => new Set(this.bars().map((bar) => bar.state)));
  protected readonly seriesSummary = computed(() => {
    const days = this.report().daily ?? [];
    if (!days.length) return null;
    const metric = (this.metric() ?? 'tokens') as Metric;
    const active = days.filter((day) => day.coverage.operations > 0);
    const gaps = days.filter((day) => day.coverage.missing > 0 || day.coverage.pending > 0).length;
    let peak: UsageDay | undefined;
    for (const day of days) if (!peak || this.dayValue(day, metric) > this.dayValue(peak, metric)) peak = day;
    const peakValue = peak ? this.dayValue(peak, metric) : 0;
    const activeStates = active.map((day) => this.dayState(day, metric));
    const partial = activeStates.some((state) => state === 'partial' || state === 'unknown');
    const hasValue = activeStates.some((state) => state === 'complete' || state === 'partial');
    const dailyAverage = active.length
      ? active.reduce((sum, day) => sum + this.dayValue(day, metric), 0) / active.length
      : 0;
    return {
      active: active.length,
      total: days.length,
      gaps,
      peak:
        peak && peakValue > 0
          ? `${this.days().short.format(UsageDateRange.midnight(peak.day))} · ${this.chartValueLabel(peakValue, metric, partial)}`
          : null,
      average: hasValue ? this.chartValueLabel(dailyAverage, metric, partial) : this.language.t('cloud.common.unknown'),
    };
  });

  protected readonly axis = computed(() => {
    const days = this.report().daily ?? [];
    if (!days.length) return [];
    const picks = days.length > 2 ? [days[0], days[Math.floor((days.length - 1) / 2)], days[days.length - 1]] : days;
    return picks.map((day) => this.days().short.format(UsageDateRange.midnight(day.day)));
  });

  protected day(value: string): string {
    return this.days().long.format(UsageDateRange.midnight(value));
  }

  protected coverageRemaining(): string {
    const { missing, pending } = this.report().coverage;
    return [
      missing ? this.language.t('cloud.usage.coverage.missing', { count: this.format.count(missing) }) : '',
      pending ? this.language.t('cloud.usage.coverage.pending', { count: this.format.count(pending) }) : '',
    ]
      .filter(Boolean)
      .join(' · ');
  }

  private chartValueLabel(value: number, metric: Metric, partial: boolean): string {
    if (metric === 'cost') return this.format.costBound(value, partial);
    return `${partial ? '≥ ' : ''}${this.metricText(value, metric)}`;
  }

  protected delta(metric: Metric, current: UsageReport): UsageDelta | null {
    const previous = current.previous;
    if (!previous) return null;
    if (previous.coverage.operations === 0)
      return { text: this.language.t('cloud.usage.delta.noActivity'), tone: 'none' };
    if (
      current.coverage.missing ||
      current.coverage.pending ||
      previous.coverage.missing ||
      previous.coverage.pending ||
      !current.coverage.measured ||
      !previous.coverage.measured
    ) {
      return { text: this.language.t('cloud.usage.delta.awaitsMeasurements'), tone: 'none' };
    }
    if (metric === 'cost' && (current.totals.cost.unknownLines || previous.totals.cost.unknownLines)) {
      return { text: this.language.t('cloud.usage.delta.awaitsPrices'), tone: 'none' };
    }
    const value = (t: UsageTotals, c: UsageCoverage) =>
      metric === 'cost'
        ? t.cost.estimatedUsd
        : metric === 'tokens'
          ? this.format.tokens(t)
          : metric === 'requests'
            ? t.requests
            : c.operations;
    const now = value(current.totals, current.coverage);
    const before = value(previous.totals, previous.coverage);
    const shown = metric === 'cost' ? this.format.usd(before) : this.format.count(before);
    if (before === 0) return { text: this.language.t('cloud.usage.delta.previous', { value: shown }), tone: 'none' };
    const change = Math.round(((now - before) / before) * 100);
    const tone = change > 0 ? 'up' : change < 0 ? 'down' : 'flat';
    const sign = change > 0 ? '+' : change < 0 ? '−' : '±';
    return {
      text: this.language.t('cloud.usage.delta.change', {
        change: `${sign}${this.format.percent(Math.abs(change) / 100)}`,
        value: shown,
      }),
      tone,
    };
  }

  protected dayCost(day: UsageDay): string {
    return day.coverage.operations === 0 && !day.cost.estimatedLines && !day.cost.unknownLines
      ? '—'
      : this.format.cost(day, day.coverage);
  }

  private dayValue(day: UsageDay, metric: Metric): number {
    if (metric === 'cost') return day.cost.estimatedUsd;
    if (metric === 'tokens') return this.format.tokens(day);
    if (metric === 'requests') return day.requests;
    return day.coverage.operations;
  }

  private dayState(day: UsageDay, metric: Metric): UsageBar['state'] {
    const gap = day.coverage.missing > 0 || day.coverage.pending > 0;
    if (metric === 'operations') return day.coverage.operations ? 'complete' : 'idle';
    const measured = this.format.tokens(day) > 0 || day.requests > 0;
    if (!day.coverage.operations && !measured) return 'idle';
    if (metric === 'cost') {
      if (day.cost.unknownLines && !day.cost.estimatedLines) return 'unknown';
      if (day.cost.unknownLines || gap) return day.cost.estimatedUsd > 0 ? 'partial' : 'unknown';
      return 'complete';
    }
    if (gap) return measured ? 'partial' : 'unknown';
    return 'complete';
  }

  private dayText(day: UsageDay, metric: Metric): string {
    if (day.coverage.operations === 0 && !this.format.tokens(day) && !day.requests)
      return this.language.t('cloud.usage.values.noActivity');
    const parts = [
      metric === 'cost'
        ? this.dayCost(day)
        : metric === 'tokens'
          ? this.language.t('cloud.usage.values.tokens', { count: this.format.count(this.format.tokens(day)) })
          : metric === 'requests'
            ? this.language.t('cloud.usage.values.requests', { count: this.format.count(day.requests) })
            : this.language.t('cloud.usage.values.operations', { count: this.format.count(day.coverage.operations) }),
    ];
    if (day.coverage.missing)
      parts.push(this.language.t('cloud.usage.values.unmeasured', { count: this.format.count(day.coverage.missing) }));
    if (day.coverage.pending)
      parts.push(this.language.t('cloud.usage.values.inProgress', { count: this.format.count(day.coverage.pending) }));
    return parts.join(', ');
  }

  private metricText(value: number, metric: Metric): string {
    const count = this.format.short(value);
    if (metric === 'cost') return this.format.usd(value);
    if (metric === 'tokens') return this.language.t('cloud.usage.values.tokens', { count });
    if (metric === 'requests') return this.language.t('cloud.usage.values.requests', { count });
    return this.language.t('cloud.usage.values.operations', { count });
  }
}
