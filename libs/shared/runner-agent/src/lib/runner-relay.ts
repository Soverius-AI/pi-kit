import type { z } from 'zod';
import { RunnerClaim, RunnerIdentity, type RunnerCompletionInput } from '@pi-kit/remote-protocol';

export type RunnerJobClaim = NonNullable<z.infer<typeof RunnerClaim>>;
export type RunnerLease = Pick<RunnerJobClaim, 'id' | 'attempt'>;

export class RelayRequestFailed extends Error {
  constructor(readonly status: number) {
    super(`Cloud returned HTTP ${status}.`);
  }
}

export class UnreadableClaim extends Error {
  constructor(
    readonly lease: RunnerLease | undefined,
    cause: unknown,
  ) {
    super('Cloud assigned a job that this runner could not read.', { cause });
  }
}

export class RunnerRelay {
  static readonly prefix = '/api/remote/runners';
  static readonly requestTimeoutMs = 10000;
  private static readonly lease = RunnerClaim.unwrap().pick({ id: true, attempt: true });

  constructor(
    private readonly origin: string,
    private readonly credential: string,
  ) {}

  static leaseLost(error: unknown): boolean {
    return error instanceof RelayRequestFailed && [401, 403, 404, 409].includes(error.status);
  }

  async enroll(
    pool: string | undefined,
    registration: Record<string, string>,
  ): Promise<z.infer<typeof RunnerIdentity>> {
    return RunnerIdentity.parse(await this.post(pool ? `/pools/${pool}/enroll` : '/enroll', registration));
  }

  async claim(provider: string | undefined, signal: AbortSignal): Promise<RunnerJobClaim | null> {
    const response = await this.send('/claim', { provider }, signal, { 'X-Pi-Kit-Team-Skills': '1' });
    if (response.status === 204) return null;
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      throw new UnreadableClaim(undefined, error);
    }
    const claim = RunnerClaim.safeParse(body);
    if (claim.success) return claim.data;
    throw new UnreadableClaim(RunnerRelay.lease.safeParse(body).data, claim.error);
  }

  heartbeat(lease: RunnerLease, signal: AbortSignal): Promise<unknown> {
    return this.post(`/jobs/${lease.id}/heartbeat`, { attempt: lease.attempt }, signal);
  }

  complete(lease: RunnerLease, completion: RunnerCompletionInput, signal: AbortSignal): Promise<unknown> {
    return this.post(`/jobs/${lease.id}/complete`, completion, signal);
  }

  release(lease: RunnerLease | undefined, signal: AbortSignal): Promise<unknown> {
    return this.post('/release', { lease }, signal);
  }

  private async post(path: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
    const response = await this.send(path, body, signal);
    return response.status === 204 ? undefined : response.json();
  }

  private async send(
    path: string,
    body: unknown,
    signal?: AbortSignal,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    const deadline = AbortSignal.timeout(RunnerRelay.requestTimeoutMs);
    const response = await fetch(this.origin + RunnerRelay.prefix + path, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.credential}`, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      redirect: 'error',
      cache: 'no-store',
    });
    if (!response.ok) throw new RelayRequestFailed(response.status);
    return response;
  }
}
