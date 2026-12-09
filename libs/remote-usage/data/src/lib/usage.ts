import {
  UsageEmailAvailabilitySchema,
  UsageReportSchema,
  type UsageQuery,
  type UsageReport,
} from '@pi-kit/remote-protocol';
import { CloudHttp, CloudRequestError } from '@pi-kit/remote-cloud-http';

export class CloudUsageApi {
  private readonly http: CloudHttp;

  constructor(team: string) {
    this.http = CloudHttp.team(team, '/usage');
  }

  async report(filters: UsageQuery, signal: AbortSignal): Promise<UsageReport> {
    return UsageReportSchema.parse(
      await this.http.json(`?${this.search(filters)}`, { signal, timeout: 20_000 }, (response) =>
        response.status === 403
          ? new CloudRequestError(403, { key: 'cloud.usage.problems.forbidden' })
          : CloudHttp.problem(response, 'cloud.usage.problems.load'),
      ),
    );
  }

  async emailAvailable(signal: AbortSignal): Promise<boolean> {
    const response = await this.http.response('/email', { signal });
    return response.ok && UsageEmailAvailabilitySchema.parse(await response.json()).available;
  }

  async sendEmail(filters: UsageQuery): Promise<void> {
    await this.http.json('/email', { method: 'POST', body: filters, timeout: 25_000 }, (response) =>
      CloudHttp.problem(response, 'cloud.usage.problems.email'),
    );
  }

  exportUrl(filters: Omit<UsageQuery, 'scope'>): string {
    return this.http.url(this.exportPath(filters));
  }

  async export(filters: Omit<UsageQuery, 'scope'>, signal: AbortSignal): Promise<File> {
    const response = await this.http.response(this.exportPath(filters), { signal, timeout: 30_000 });
    if (!response.ok) throw await CloudHttp.problem(response, 'cloud.usage.problems.export');
    return new File([await response.blob()], `team-usage-${filters.from}-to-${filters.to}.csv`, { type: 'text/csv' });
  }

  private exportPath(filters: Omit<UsageQuery, 'scope'>): string {
    return `/export.csv?${this.search({ ...filters, scope: 'team' })}`;
  }

  private search(filters: UsageQuery): URLSearchParams {
    const params = new URLSearchParams();
    for (const [field, value] of Object.entries(filters)) if (value) params.set(field, value);
    return params;
  }
}
