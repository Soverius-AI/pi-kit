import {
  Component,
  DestroyRef,
  ViewEncapsulation,
  computed,
  inject,
  input,
  linkedSignal,
  resource,
  signal,
} from '@angular/core';
import { PkIcon, PkNotice, PkSegmented, PkTabPanel, PkTabs, type PkSegmentOption } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import { CloudPlatform } from '@pi-kit/remote-platform';
import {
  USAGE_MAX_RANGE_DAYS,
  UsageDateRange,
  UsageQuerySchema,
  type RemoteTeamDetail,
  type UsageModel,
  type UsageQuery,
  type UsageReport,
  type UsageScope,
} from '@pi-kit/remote-protocol';
import { CloudUsageApi } from '@pi-kit/remote-usage/data';
import { CloudDialog, CloudTextPipe, SessionChoice } from '@pi-kit/remote-ui';
import { UsageBreakdown } from './usage-breakdown';
import type { UsageDrillDown } from './usage-drill-down';
import { UsageEmailButton } from './usage-email-button';
import { UsageFileHandover } from './usage-file-handover';
import { UsageOverview } from './usage-overview';
import { UsageRunnerReport } from './usage-runner-report';

@Component({
  selector: 'pk-team-usage',
  imports: [
    CloudDialog,
    CloudTextPipe,
    PkIcon,
    PkNotice,
    PkSegmented,
    PkTabs,
    PkTabPanel,
    TranslocoPipe,
    UsageEmailButton,
    UsageOverview,
    UsageBreakdown,
    UsageRunnerReport,
  ],
  templateUrl: './team-usage.html',
  styleUrls: ['./team-usage.css', './usage-controls.css'],
  encapsulation: ViewEncapsulation.None,
})
export class TeamUsage {
  readonly team = input.required<RemoteTeamDetail>();
  readonly active = input(true);

  protected readonly owner = computed(() => this.team().role === 'owner');
  private readonly teamId = computed(() => this.team().id);
  protected readonly api = computed(() => new CloudUsageApi(this.teamId()));
  private readonly language = inject(Language);
  private readonly handover = inject(UsageFileHandover);
  private readonly lifecycle = new AbortController();
  protected readonly native = inject(CloudPlatform).native;
  protected readonly exporting = signal(false);
  protected readonly exportProblem = linkedSignal<string, CloudMessage | null>({
    source: this.teamId,
    computation: () => null,
  });
  private readonly dayFormat = computed(
    () => new Intl.DateTimeFormat(this.language.locale(), { dateStyle: 'medium', timeZone: 'UTC' }),
  );
  protected readonly scopeOptions = computed<readonly PkSegmentOption[]>(() => [
    { value: 'team', label: this.language.t('cloud.usage.scope.team') },
    { value: 'mine', label: this.language.t('cloud.usage.scope.mine') },
  ]);
  private readonly presets = ['7', '30', '90', 'month', 'last-month'];
  private readonly savedPreset = new SessionChoice('pi-kit.cloud.usage.period', this.presets, '30');
  protected readonly presetOptions = computed<readonly PkSegmentOption[]>(() => [
    ...[7, 30, 90].map((count) => ({
      value: String(count),
      label: this.language.t('cloud.usage.range.days', { count }),
      ariaLabel: this.language.t('cloud.usage.range.lastDays', { count }),
    })),
    { value: 'month', label: this.language.t('cloud.usage.range.month') },
    { value: 'last-month', label: this.language.t('cloud.usage.range.lastMonth') },
  ]);
  protected readonly scope = linkedSignal<string | undefined>(() => (this.owner() ? 'team' : 'mine'));
  private readonly membership = computed(() => `${this.teamId()}/${this.team().role}`);
  protected readonly filters = linkedSignal({
    source: () => ({ team: this.membership(), scope: this.reportScope() }),
    computation: (next, previous): Omit<UsageQuery, 'scope'> => {
      if (!previous || previous.source.team !== next.team) return this.presetRange(this.savedPreset.read());
      const current = previous.value;
      return next.scope === 'mine' && current.source === 'local' ? { ...current, source: undefined } : current;
    },
  });
  protected readonly problem = signal<CloudMessage | null>(null);
  protected readonly editingFilters = signal(false);
  protected readonly section = signal('overview');
  protected readonly dimension = signal('models');
  protected readonly preset = computed<string | undefined>(() => {
    const { from, to } = this.filters();
    return this.presets.find((value) => {
      const range = this.presetRange(value);
      return range.from === from && range.to === to;
    });
  });

  private readonly reportScope = computed<UsageScope>(() =>
    this.owner() && this.scope() === 'team' ? 'team' : 'mine',
  );
  protected readonly query = computed<UsageQuery | undefined>(() =>
    this.active() ? { ...this.filters(), scope: this.reportScope() } : undefined,
  );
  protected readonly report = resource({
    params: () => {
      const query = this.query();
      return query ? { api: this.api(), query } : undefined;
    },
    loader: ({ params, abortSignal }) => params.api.report(params.query, abortSignal),
  });
  protected readonly view = computed(() => (this.report.hasValue() ? this.report.value() : undefined));
  private readonly lastOptions = linkedSignal<
    { key: string; options?: UsageReport['options'] },
    UsageReport['options']
  >({
    source: () => ({ key: `${this.teamId()}/${this.reportScope()}`, options: this.view()?.options }),
    computation: (next, previous) =>
      next.options ??
      (next.key === previous?.source.key ? previous.value : { projects: [], providers: [], models: [] }),
  });
  protected readonly options = computed(() => {
    const { projects, providers, models } = this.lastOptions();
    const { project, provider, model } = this.filters();
    return {
      projects: project && !projects.includes(project) ? [project, ...projects] : projects,
      providers: provider && !providers.includes(provider) ? [provider, ...providers] : providers,
      models:
        provider && model && !models.some((entry) => entry.provider === provider && entry.model === model)
          ? [{ provider, model }, ...models]
          : models,
    };
  });

  protected readonly reportProblem = computed<CloudMessage | null>(() => {
    const error = this.report.error();
    if (!error) return null;
    if (error.name === 'TimeoutError') return { key: 'cloud.usage.problems.timeout' };
    if (error.name === 'TypeError') return { key: 'cloud.usage.problems.unreachable' };
    return CloudProblem.of(error, 'cloud.usage.problems.load');
  });
  protected readonly exportUrl = computed(() =>
    this.owner() && !this.native ? this.api().exportUrl(this.filters()) : null,
  );
  protected readonly modelFiltered = computed(() => !!(this.filters().provider || this.filters().model));
  protected readonly selectedModel = computed(() => {
    const { provider, model } = this.filters();
    return provider && model ? this.modelKey({ provider, model }) : '';
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.lifecycle.abort());
  }

  protected day(value: string): string {
    return this.dayFormat().format(UsageDateRange.midnight(value));
  }

  protected async export(): Promise<void> {
    if (!this.owner() || this.exporting()) return;
    const api = this.api();
    const { signal } = this.lifecycle;
    this.exporting.set(true);
    this.exportProblem.set(null);
    try {
      await this.handover.give(await api.export(this.filters(), signal));
    } catch (error) {
      if (!signal.aborted && api === this.api())
        this.exportProblem.set(CloudProblem.of(error, 'cloud.usage.problems.export'));
    } finally {
      this.exporting.set(false);
    }
  }

  protected showFilters(): void {
    this.problem.set(null);
    this.editingFilters.set(true);
  }

  protected applyFilters(event: SubmitEvent): void {
    event.preventDefault();
    if (!(event.currentTarget instanceof HTMLFormElement)) return;
    const values = new FormData(event.currentTarget);
    const [modelProvider, model] = String(values.get('model') ?? '').split('|');
    const result = UsageQuerySchema.safeParse({
      from: values.get('from'),
      to: values.get('to'),
      project: values.get('project'),
      source: values.get('source'),
      provider: model ? modelProvider : values.get('provider'),
      model: model || undefined,
    });
    if (!result.success) {
      this.problem.set({ key: this.filterProblem(String(values.get('from') ?? ''), String(values.get('to') ?? '')) });
      return;
    }
    const { from, to, project, source, provider } = result.data;
    this.problem.set(null);
    this.filters.set({ from, to, project, source, provider, model: result.data.model });
    this.savedPreset.write(this.preset());
    this.editingFilters.set(false);
  }

  protected applyPreset(value: string | undefined): void {
    if (!value || !this.presets.includes(value)) return;
    this.savedPreset.write(value);
    this.problem.set(null);
    this.filters.update((current) => ({ ...current, ...this.presetRange(value) }));
  }

  protected focus(change: UsageDrillDown): void {
    this.problem.set(null);
    this.filters.update((current) => ({ ...current, ...change }));
    this.section.set('overview');
  }

  protected openBreakdown(dimension: string): void {
    this.dimension.set(dimension);
    this.section.set('breakdown');
  }

  protected clearFilter(key: 'project' | 'source' | 'model'): void {
    this.filters.update((current) =>
      key === 'model' ? { ...current, provider: undefined, model: undefined } : { ...current, [key]: undefined },
    );
  }

  protected resetFilters(): void {
    this.problem.set(null);
    this.savedPreset.write(undefined);
    this.filters.set(this.presetRange('30'));
  }

  protected retry(): void {
    this.report.reload();
  }

  protected modelKey({ provider, model }: UsageModel): string {
    return `${provider}|${model}`;
  }

  private filterProblem(from: string, to: string): string {
    if (from.startsWith('0000-') || to.startsWith('0000-')) return 'cloud.usage.filters.problems.year';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to))
      return 'cloud.usage.filters.problems.invalid';
    if (from > to) return 'cloud.usage.filters.problems.order';
    return new UsageDateRange(from, to).length > USAGE_MAX_RANGE_DAYS
      ? 'cloud.usage.filters.problems.range'
      : 'cloud.usage.filters.problems.invalid';
  }

  private presetRange(preset: string): UsageDateRange {
    const today = UsageDateRange.dayAt(Date.now());
    if (preset === 'month') return new UsageDateRange(`${today.slice(0, 7)}-01`, today);
    if (preset === 'last-month') {
      const last = UsageDateRange.offset(`${today.slice(0, 7)}-01`, -1);
      return new UsageDateRange(`${last.slice(0, 7)}-01`, last);
    }
    return new UsageDateRange(UsageDateRange.offset(today, 1 - Number(preset)), today);
  }
}
