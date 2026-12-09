type CloudRequest = {
  signal?: AbortSignal;
  timeout?: number;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
};

export type CloudMessage =
  | {
      readonly key: string;
      readonly params?: Readonly<Record<string, unknown>>;
      readonly fallback?: CloudMessage;
    }
  | { readonly text: string };

export class CloudProblem extends Error {
  constructor(readonly detail: CloudMessage) {
    super('text' in detail ? detail.text : detail.key);
  }

  static of(error: unknown, fallback: string): CloudMessage {
    return error instanceof CloudProblem ? error.detail : { key: fallback };
  }
}

export class CloudRequestError extends CloudProblem {
  constructor(
    readonly status: number,
    detail: CloudMessage,
  ) {
    super(detail);
  }
}

export class CloudHttp {
  private static readonly code = /^[a-z]+(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/;
  private static mobile?: { origin: string; token: string; scope: AbortController };

  constructor(private readonly base = '') {}

  static setMobileSession(session?: { origin: string; token: string }): void {
    this.mobile?.scope.abort();
    this.mobile = session && { ...session, scope: new AbortController() };
  }

  static team(id: string, suffix = ''): CloudHttp {
    return new CloudHttp(`/teams/${encodeURIComponent(id)}${suffix}`);
  }

  url(path: string): string {
    return `${CloudHttp.mobile?.origin ?? ''}/api/remote/cloud${this.base}${path}`;
  }

  response(path: string, { signal, timeout = 10_000, method = 'GET', body }: CloudRequest = {}): Promise<Response> {
    const mobile = CloudHttp.mobile;
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (mobile) headers['Authorization'] = 'Bearer ' + mobile.token;
    return fetch(this.url(path), {
      method,
      signal: CloudHttp.signal(timeout, signal, mobile?.scope.signal),
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: mobile ? 'omit' : 'same-origin',
      redirect: 'error',
      cache: 'no-store',
    });
  }

  async json(
    path: string,
    options: CloudRequest,
    problem: (response: Response) => Error | Promise<Error>,
  ): Promise<unknown> {
    const response = await this.response(path, options);
    if (!response.ok) throw await problem(response);
    return response.status === 204 ? undefined : response.json();
  }

  static signal(timeout: number, ...parents: (AbortSignal | undefined)[]): AbortSignal {
    const sources = parents.filter((parent): parent is AbortSignal => parent !== undefined);
    const controller = new AbortController();
    if (sources.some((source) => source.aborted)) {
      controller.abort();
      return controller.signal;
    }

    const cancel = () => controller.abort();
    const timer = setTimeout(cancel, timeout);
    for (const source of sources) source.addEventListener('abort', cancel, { once: true });
    controller.signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        for (const source of sources) source.removeEventListener('abort', cancel);
      },
      { once: true },
    );
    return controller.signal;
  }

  static async problem(response: Response, fallback: string): Promise<CloudRequestError> {
    const data: unknown = await response.json().catch(() => undefined);
    const body = data && typeof data === 'object' ? data : {};
    const code = 'code' in body && typeof body.code === 'string' && CloudHttp.code.test(body.code) ? body.code : '';
    const message = 'message' in body ? body.message : undefined;
    const first = Array.isArray(message) ? message[0] : message;
    const text = typeof first === 'string' ? first : '';
    const plain: CloudMessage = text && text.length <= 300 ? { text } : { key: fallback };
    if (code)
      return new CloudRequestError(response.status, {
        key: `cloud.errors.${code}`,
        params: { detail: text.slice(0, 300) },
        fallback: plain,
      });
    return new CloudRequestError(response.status, plain);
  }
}
