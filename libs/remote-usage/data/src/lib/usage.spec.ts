import { CloudHttp, CloudProblem } from '@pi-kit/remote-cloud-http';
import { CloudUsageApi } from './usage';

describe('CloudUsageApi', () => {
  type Call = { url: string; authorization: string | null; credentials: RequestCredentials | undefined };

  const team = '11111111-1111-4111-8111-111111111111';
  const origin = 'https://cloud.test';
  const token = 'mobile_' + 't'.repeat(43);
  const range = { from: '2026-11-01', to: '2026-11-30' };
  const path = `/api/remote/cloud/teams/${team}/usage/export.csv?from=2026-11-01&to=2026-11-30`;
  const calls: Call[] = [];
  let reply: () => Response;

  beforeEach(() => {
    calls.length = 0;
    reply = () => new Response('day,cost\n', { headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init: RequestInit = {}) => {
      calls.push({
        url: String(input),
        authorization: new Headers(init.headers).get('Authorization'),
        credentials: init.credentials,
      });
      return Promise.resolve(reply());
    });
  });

  afterEach(() => {
    CloudHttp.setMobileSession();
    vi.unstubAllGlobals();
  });

  it('downloads the team export in the app with the token of its session', async () => {
    CloudHttp.setMobileSession({ origin, token });

    const file = await new CloudUsageApi(team).export({ ...range, project: 'acme' }, new AbortController().signal);

    expect(calls).toEqual([
      { url: `${origin}${path}&project=acme&scope=team`, authorization: 'Bearer ' + token, credentials: 'omit' },
    ]);
    expect(file.name).toBe('team-usage-2026-11-01-to-2026-11-30.csv');
    expect(file.type).toBe('text/csv');
    expect(file.size).toBe('day,cost\n'.length);
  });

  it('links the browser session to the same export, always for the whole team', () => {
    expect(new CloudUsageApi(team).exportUrl(range)).toBe(`${path}&scope=team`);
    expect(new CloudUsageApi(team).exportUrl({ ...range, source: 'runner' })).toBe(`${path}&source=runner&scope=team`);
  });

  it('rejects with the problem of an export the relay refuses', async () => {
    reply = () => new Response(null, { status: 403 });

    const problem = await new CloudUsageApi(team)
      .export(range, new AbortController().signal)
      .catch((error: unknown) => error);

    expect(problem).toBeInstanceOf(CloudProblem);
    expect(problem).toMatchObject({ status: 403, detail: { key: 'cloud.usage.problems.export' } });
  });
});
