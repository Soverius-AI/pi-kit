import { CloudHttp, CloudProblem, CloudRequestError } from './cloud-http';

describe('CloudHttp', () => {
  const token = 'mobile-session-token-0123456789';
  const fetched = vi.fn<typeof fetch>();
  const answer = (status: number, body?: unknown): Response =>
    new Response(body === undefined ? null : JSON.stringify(body), { status });
  const request = (): { url: string; init: RequestInit } => {
    const [url, init] = fetched.mock.calls[0];
    return { url: String(url), init: init ?? {} };
  };

  beforeEach(() => {
    fetched.mockReset().mockResolvedValue(answer(200, {}));
    vi.stubGlobal('fetch', fetched);
  });

  afterEach(() => {
    CloudHttp.setMobileSession();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe('problem', () => {
    it('turns a code of the relay into its catalog key and keeps the relay sentence for a catalog without it', async () => {
      const problem = await CloudHttp.problem(
        answer(409, { statusCode: 409, message: 'This workspace is offline.', code: 'host.offline' }),
        'cloud.workspace.problems.unconfirmed',
      );
      expect(problem).toBeInstanceOf(CloudRequestError);
      expect(problem.status).toBe(409);
      expect(problem.detail).toEqual({
        key: 'cloud.errors.host.offline',
        params: { detail: 'This workspace is offline.' },
        fallback: { text: 'This workspace is offline.' },
      });
    });

    it('falls back to the caller’s key for a code that came without a usable sentence', async () => {
      const problem = await CloudHttp.problem(
        answer(409, { message: 'y'.repeat(900), code: 'thread.host-rejected' }),
        'cloud.workspace.problems.unconfirmed',
      );
      expect(problem.detail).toEqual({
        key: 'cloud.errors.thread.host-rejected',
        params: { detail: 'y'.repeat(300) },
        fallback: { key: 'cloud.workspace.problems.unconfirmed' },
      });
    });

    it('never builds a key from a code that is not a code', async () => {
      for (const code of [7, null, '', 'offline', 'host.', 'Host.Offline', 'host.offline.', '__proto__.x', 'host/../x'])
        expect(
          (await CloudHttp.problem(answer(400, { message: 'Plain sentence.', code }), 'fallback.key')).detail,
        ).toEqual({ text: 'Plain sentence.' });
    });

    it('reads the first sentence of a list', async () => {
      const problem = await CloudHttp.problem(answer(400, { message: ['First.', 'Second.'] }), 'fallback.key');
      expect(problem.detail).toEqual({ text: 'First.' });
    });

    it('falls back to the caller’s key without a code and without a usable sentence', async () => {
      for (const body of [
        undefined,
        'not an object',
        {},
        { message: 'x'.repeat(301) },
        { message: { nested: true } },
      ]) {
        const problem = await CloudHttp.problem(answer(502, body), 'cloud.usage.problems.load');
        expect(problem.detail).toEqual({ key: 'cloud.usage.problems.load' });
      }
    });

    it('keeps what a problem says for the caller', () => {
      expect(CloudProblem.of(new CloudProblem({ key: 'a.b' }), 'c.d')).toEqual({ key: 'a.b' });
      expect(CloudProblem.of(new Error('other'), 'c.d')).toEqual({ key: 'c.d' });
    });
  });

  describe('requests', () => {
    it('uses the cookie of this origin in the browser', async () => {
      await CloudHttp.team('team a').response('/members', { method: 'POST', body: { role: 'viewer' } });
      const { url, init } = request();
      expect(url).toBe('/api/remote/cloud/teams/team%20a/members');
      expect(init.credentials).toBe('same-origin');
      expect(init.redirect).toBe('error');
      expect(init.cache).toBe('no-store');
      expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
      expect(init.body).toBe('{"role":"viewer"}');
    });

    it('sends the mobile token as a header to the signed-in origin and never in the address', async () => {
      CloudHttp.setMobileSession({ origin: 'https://cloud.example.com', token });
      const http = new CloudHttp('/hosts/h1');
      await http.response(`/session-activity?days=7`);
      const { url, init } = request();
      expect(url).toBe('https://cloud.example.com/api/remote/cloud/hosts/h1/session-activity?days=7');
      expect(url).not.toContain(token);
      expect(http.url('/export.csv')).not.toContain(token);
      expect(init.headers).toEqual({ Authorization: `Bearer ${token}` });
      expect(init.credentials).toBe('omit');
      expect(init.redirect).toBe('error');
      expect(init.body).toBeUndefined();
    });

    it('stops the requests of a mobile session when it ends', async () => {
      CloudHttp.setMobileSession({ origin: 'https://cloud.example.com', token });
      await new CloudHttp().response('/account');
      const { init } = request();
      expect(init.signal?.aborted).toBe(false);
      CloudHttp.setMobileSession();
      expect(init.signal?.aborted).toBe(true);
      fetched.mockClear();
      await new CloudHttp().response('/account');
      expect(request().init.headers).toEqual({});
    });

    it('returns parsed JSON, nothing for an empty answer, and throws the problem the caller builds', async () => {
      const http = new CloudHttp();
      const refuse = () => new CloudProblem({ key: 'refused' });
      fetched.mockResolvedValueOnce(answer(200, { ok: true }));
      await expect(http.json('/a', {}, refuse)).resolves.toEqual({ ok: true });
      fetched.mockResolvedValueOnce(answer(204));
      await expect(http.json('/b', {}, refuse)).resolves.toBeUndefined();
      fetched.mockResolvedValueOnce(answer(403, { message: 'No.' }));
      await expect(http.json('/c', {}, refuse)).rejects.toMatchObject({ detail: { key: 'refused' } });
    });
  });

  describe('signal', () => {
    it('ends at the deadline', () => {
      vi.useFakeTimers();
      const signal = CloudHttp.signal(5000);
      vi.advanceTimersByTime(4999);
      expect(signal.aborted).toBe(false);
      vi.advanceTimersByTime(1);
      expect(signal.aborted).toBe(true);
    });

    it('ends when a caller stops waiting, and then lets go of the other callers and the timer', () => {
      vi.useFakeTimers();
      const first = new AbortController();
      const second = new AbortController();
      const released = vi.spyOn(second.signal, 'removeEventListener');
      const signal = CloudHttp.signal(5000, first.signal, undefined, second.signal);
      first.abort();
      expect(signal.aborted).toBe(true);
      expect(released).toHaveBeenCalledWith('abort', expect.any(Function));
      expect(vi.getTimerCount()).toBe(0);
    });

    it('is already ended for a caller that stopped waiting before', () => {
      vi.useFakeTimers();
      const gone = new AbortController();
      gone.abort();
      expect(CloudHttp.signal(5000, gone.signal).aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
