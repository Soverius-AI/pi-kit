import { Injectable, computed, inject } from '@angular/core';
import { Language } from '@pi-kit/i18n';
import {
  UsageSpend,
  UsageTokens,
  type RunnerStopCategory,
  type UsageCoverage,
  type UsageSpendKind,
  type UsageTotals,
} from '@pi-kit/remote-protocol';

@Injectable({ providedIn: 'root' })
export class CloudUsageFormatter {
  private static readonly stops: Record<RunnerStopCategory, string> = {
    succeeded: 'cloud.common.stop.succeeded',
    agent_failed: 'cloud.common.stop.agentFailed',
    diff_check_failed: 'cloud.common.stop.diffCheckFailed',
    lease_lost: 'cloud.common.stop.leaseLost',
    timed_out: 'cloud.common.stop.timedOut',
    cancelled: 'cloud.common.stop.cancelled',
    running: 'cloud.common.stop.running',
  };
  private static readonly estimates: Record<UsageSpendKind, string> = {
    estimated: 'cloud.common.cost.estimated',
    partial: 'cloud.common.cost.partial',
    unknown: 'cloud.common.cost.incomplete',
    free: 'cloud.common.cost.noRequests',
    unmeasured: 'cloud.common.cost.unmeasured',
  };

  protected readonly language = inject(Language);
  private readonly numbers = computed(() => {
    const locale = this.language.locale();
    const money = (digits: number) =>
      new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: 'USD',
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });
    return {
      whole: new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }),
      tenth: new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
      money: { 0: money(0), 2: money(2), 4: money(4) },
    };
  });

  count(value: number): string {
    return this.numbers().whole.format(value);
  }

  tokens(row: UsageTotals): number {
    return UsageTokens.total(row);
  }

  usd(value: number): string {
    const { money } = this.numbers();
    if (value === 0) return money[0].format(0);
    if (value < 0.0001) return this.language.t('cloud.common.cost.lessThan', { amount: money[4].format(0.0001) });
    return money[value < 0.01 ? 4 : 2].format(value);
  }

  headline(cost: UsageTotals['cost'], coverage?: UsageCoverage): { value: string; detail: string } {
    const spend = new UsageSpend(cost, coverage);
    const amount = this.usd(cost.estimatedUsd);
    const detail = this.language.t(CloudUsageFormatter.estimates[spend.kind]);
    switch (spend.kind) {
      case 'estimated':
        return { value: amount, detail: '' };
      case 'partial':
        return { value: spend.lowerBound ? `≥ ${amount}` : amount, detail };
      case 'unknown':
        return { value: this.language.t('cloud.common.unknown'), detail };
      case 'free':
        return { value: this.usd(0), detail };
      case 'unmeasured':
        return { value: '—', detail };
    }
  }

  cost(row: UsageTotals, coverage?: UsageCoverage): string {
    const { value, detail } = this.headline(row.cost, coverage);
    return value === '—' ? detail : value;
  }

  duration(ms: number | null): string {
    if (ms === null || !Number.isFinite(ms) || ms < 0) return '—';
    if (ms < 60_000)
      return this.language.t('cloud.common.duration.seconds', { value: this.count(Math.round(ms / 1000)) });
    if (ms < 3_600_000)
      return this.language.t('cloud.common.duration.minutes', { value: this.count(Math.round(ms / 60_000)) });
    return this.language.t('cloud.common.duration.hours', { value: this.numbers().tenth.format(ms / 3_600_000) });
  }

  stopLabel(category: RunnerStopCategory): string {
    return this.language.t(CloudUsageFormatter.stops[category]);
  }
}
