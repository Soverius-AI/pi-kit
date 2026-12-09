import { Injectable, computed } from '@angular/core';
import type { RunnerReliability, UsageCoverage } from '@pi-kit/remote-protocol';
import { CloudUsageFormatter } from '@pi-kit/remote-ui';

@Injectable({ providedIn: 'root' })
export class UsagePresentation extends CloudUsageFormatter {
  private readonly formats = computed(() => ({
    compact: new Intl.NumberFormat(this.language.locale(), { notation: 'compact', maximumFractionDigits: 1 }),
    percent: new Intl.NumberFormat(this.language.locale(), { style: 'percent', maximumFractionDigits: 0 }),
  }));

  short(value: number): string {
    return value < 10_000 ? this.count(value) : this.formats().compact.format(value);
  }

  quantity(value: number, coverage: UsageCoverage, compact = false): string {
    const incomplete = coverage.pending > 0 || coverage.missing > 0;
    if (incomplete && value === 0) return this.language.t('cloud.common.unknown');
    return `${incomplete ? '≥ ' : ''}${compact ? this.short(value) : this.count(value)}`;
  }

  coverageText(coverage: UsageCoverage): string {
    const parts = [
      this.language.t('cloud.usage.coverage.measured', {
        measured: this.count(coverage.measured),
        operations: this.count(coverage.operations),
      }),
    ];
    if (coverage.pending)
      parts.push(this.language.t('cloud.usage.coverage.pending', { count: this.count(coverage.pending) }));
    if (coverage.missing)
      parts.push(this.language.t('cloud.usage.coverage.missing', { count: this.count(coverage.missing) }));
    return parts.join(' · ');
  }

  share(part: number, whole: number): number {
    return whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0;
  }

  percent(ratio: number): string {
    return this.formats().percent.format(ratio);
  }

  successRate({ succeeded, failed }: RunnerReliability['byState']): string {
    const completed = succeeded + failed;
    return completed ? this.percent(succeeded / completed) : '—';
  }

  spendLabel(spend: RunnerReliability['failedOrCancelled']): string {
    if (!spend.jobs) return '—';
    const incomplete = spend.missingAttempts > 0 || spend.unknownCostLines > 0;
    if (spend.estimatedUsd > 0) return this.costBound(spend.estimatedUsd, incomplete);
    return incomplete ? this.language.t('cloud.common.unknown') : this.usd(0);
  }

  costBound(value: number, partial: boolean): string {
    const bound = partial && value >= 0.0001 ? '≥ ' : '';
    return `${bound}${this.usd(value)}`;
  }
}
