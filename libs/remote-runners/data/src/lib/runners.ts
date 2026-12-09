import {
  RunnerDashboard,
  RunnerGrant,
  RunnerJobDetail,
  RunnerPoolCredentials,
  type RunnerEnrollmentInput,
  type RunnerGroupInput,
  type RunnerJobInput,
} from '@pi-kit/remote-protocol';
import * as z from 'zod';
import { CloudHttp } from '@pi-kit/remote-cloud-http';

const identifier = z.object({ id: z.uuid() });
const empty = z.undefined();
const publication = z.object({ url: z.url() });

export type RunnerInventory = z.infer<typeof RunnerDashboard>;
export type RunnerGroupRecord = RunnerInventory['groups'][number];
export type RunnerMachineRecord = RunnerInventory['runners'][number];
export type RunnerJobRecord = RunnerInventory['jobs'][number];
export type RunnerJobRecordDetail = z.infer<typeof RunnerJobDetail>;

export class CloudRunnersApi {
  private readonly http: CloudHttp;

  constructor(team: string) {
    this.http = CloudHttp.team(team, '/runners');
  }

  private async request<T>(
    path: string,
    schema: z.ZodType<T>,
    signal: AbortSignal,
    body?: unknown,
    timeout?: number,
  ): Promise<T> {
    return schema.parse(
      await this.http.json(path, { signal, timeout, method: body === undefined ? 'GET' : 'POST', body }, (response) =>
        CloudHttp.problem(response, 'cloud.runners.problems.request'),
      ),
    );
  }

  dashboard(signal: AbortSignal) {
    return this.request('', RunnerDashboard, signal);
  }
  job(job: string, signal: AbortSignal) {
    return this.request(`/jobs/${encodeURIComponent(job)}`, RunnerJobDetail, signal);
  }
  group(input: RunnerGroupInput, signal: AbortSignal) {
    return this.request('/groups', identifier, signal, input);
  }
  enroll(group: string, input: RunnerEnrollmentInput, signal: AbortSignal) {
    return this.request(`/groups/${encodeURIComponent(group)}/enrollment`, RunnerGrant, signal, input);
  }
  pool(group: string, signal: AbortSignal) {
    return this.request(`/groups/${encodeURIComponent(group)}/pool-credentials`, RunnerPoolCredentials, signal, {});
  }
  control(runner: string, action: 'drain' | 'resume' | 'revoke', signal: AbortSignal) {
    return this.request(`/machines/${encodeURIComponent(runner)}/${action}`, empty, signal, {});
  }
  createJob(input: RunnerJobInput, signal: AbortSignal) {
    return this.request('/jobs', identifier, signal, input);
  }
  cancel(job: string, signal: AbortSignal) {
    return this.request(`/jobs/${encodeURIComponent(job)}/cancel`, empty, signal, {});
  }
  publish(job: string, signal: AbortSignal) {
    return this.request(`/jobs/${encodeURIComponent(job)}/publish`, publication, signal, {}, 150_000);
  }
}
