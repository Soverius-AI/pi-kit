import { Component, computed, inject, input, model, output } from '@angular/core';
import { PkEmptyState, PkNotice } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import {
  DELETED_ACCOUNT_SUBJECT,
  type UsageCoverage,
  type UsageReport,
  type UsageTotals,
} from '@pi-kit/remote-protocol';
import type { UsageDrillDown } from './usage-drill-down';
import { UsagePresentation } from './usage-presentation';

type BreakdownRow = {
  key: string;
  label: string;
  totals: UsageTotals;
  coverage?: UsageCoverage;
  filters?: UsageDrillDown;
};

const DIMENSIONS = [
  { value: 'models', label: 'cloud.usage.dimensions.models' },
  { value: 'projects', label: 'cloud.usage.dimensions.projects' },
  { value: 'sources', label: 'cloud.usage.dimensions.sources' },
  { value: 'people', label: 'cloud.usage.dimensions.people' },
  { value: 'hosts', label: 'cloud.usage.dimensions.hosts' },
] as const;

@Component({
  selector: 'pk-usage-breakdown',
  imports: [PkEmptyState, PkNotice, TranslocoPipe],
  templateUrl: './usage-breakdown.html',
})
export class UsageBreakdown {
  readonly report = input.required<UsageReport>();
  readonly dimension = model('models');
  readonly drillDown = output<UsageDrillDown>();
  protected readonly format = inject(UsagePresentation);
  private readonly language = inject(Language);

  protected readonly dimensions = computed(() =>
    this.report().scope === 'team' ? DIMENSIONS : DIMENSIONS.slice(0, 3),
  );
  protected readonly current = computed(
    () => this.dimensions().find((item) => item.value === this.dimension()) ?? DIMENSIONS[0],
  );
  protected readonly showCoverage = computed(() => ['sources', 'people', 'hosts'].includes(this.current().value));
  protected readonly rows = computed<BreakdownRow[]>(() => {
    const usage = this.report();
    switch (this.current().value) {
      case 'sources':
        return usage.bySource.map(({ source, coverage, ...totals }) => ({
          key: source,
          label: this.language.t(source === 'runner' ? 'cloud.usage.source.runner' : 'cloud.usage.source.interactive'),
          totals,
          coverage,
          filters: { source },
        }));
      case 'projects':
        return usage.byProject.map(({ project, ...totals }) => ({
          key: project,
          label: project,
          totals,
          filters: { project },
        }));
      case 'people':
        return usage.byActor.map(({ actor, coverage, ...totals }) => ({
          key: actor,
          label: actor === DELETED_ACCOUNT_SUBJECT ? this.language.t('cloud.usage.deletedAccount') : actor,
          totals,
          coverage,
        }));
      case 'hosts':
        return usage.byExecutor.map(({ executor, coverage, ...totals }) => ({
          key: executor,
          label: executor.replace(/^(host|runner):/, ''),
          totals,
          coverage,
        }));
      default:
        return usage.byModel.map(({ provider, model, ...totals }) => ({
          key: `${provider}|${model}`,
          label: `${provider} / ${model}`,
          totals,
          filters: { provider, model },
        }));
    }
  });
}
