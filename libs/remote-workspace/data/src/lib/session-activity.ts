import {
  RemoteSessionActivityResultSchema,
  type RemoteActivityDays,
  type RemoteSessionActivityResult,
} from '@pi-kit/remote-protocol';
import { CloudHttp } from '@pi-kit/remote-cloud-http';

type HostSessionActivity = { host: string } & RemoteSessionActivityResult;

export class SessionActivityApi {
  private readonly http = new CloudHttp();

  async read(hosts: readonly string[], days: RemoteActivityDays, signal: AbortSignal): Promise<HostSessionActivity[]> {
    const results: HostSessionActivity[] = [];
    for (let start = 0; start < hosts.length; start += 6) {
      signal.throwIfAborted();
      results.push(...(await Promise.all(hosts.slice(start, start + 6).map((id) => this.readHost(id, days, signal)))));
    }
    return results;
  }

  private async readHost(host: string, days: RemoteActivityDays, signal: AbortSignal): Promise<HostSessionActivity> {
    try {
      const response = await this.http.response(`/hosts/${encodeURIComponent(host)}/session-activity?days=${days}`, {
        signal,
        timeout: 15_000,
      });
      if (response.ok) return { host, ...RemoteSessionActivityResultSchema.parse(await response.json()) };
    } catch {
      return { host, status: 'unavailable' };
    }
    return { host, status: 'unavailable' };
  }
}
