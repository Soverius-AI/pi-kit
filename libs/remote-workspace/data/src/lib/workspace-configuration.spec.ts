import { CloudRequestError } from '@pi-kit/remote-cloud-http';
import { english, german } from '@pi-kit/i18n/testing';
import { WorkspaceConfigurationApi } from './workspace-configuration';

describe('WorkspaceConfigurationApi', () => {
  const HOST = '33333333-3333-4333-8333-333333333333';
  const refused = async (body: unknown, status = 409) => {
    vi.stubGlobal('fetch', async () => Response.json(body, { status }));
    const problem = await new WorkspaceConfigurationApi(HOST)
      .send({ action: 'localRuntimeStatus' })
      .catch((error: unknown) => error);
    expect(problem).toBeInstanceOf(CloudRequestError);
    return (problem as CloudRequestError).detail;
  };

  afterEach(() => vi.unstubAllGlobals());

  it.each([
    'host.local-models-off',
    'host.local-server-not-local',
    'host.local-server-credentials',
    'host.local-server-invalid',
    'host.local-models-unsupported',
  ])('translates the refusal %s by its code, however its sentence is worded', async (code) => {
    const key = 'cloud.errors.' + code;
    await expect(refused({ statusCode: 409, message: 'Reworded on the computer.', code })).resolves.toMatchObject({
      key,
    });
    expect(english(key)).not.toBe(key);
    expect(german(key)).not.toBe(english(key));
  });

  it('explains the address restriction when the computer refuses an address', () => {
    expect(english('cloud.errors.host.local-server-not-local')).toContain('private and link-local addresses');
    expect(german('cloud.errors.host.local-server-not-local')).toContain('einteilige Hostnamen');
  });

  it('keeps the sentence of a refusal without a sentence of its own, and never matches a sentence', async () => {
    const sentence = 'connect ECONNREFUSED 127.0.0.1:8080';
    await expect(refused({ statusCode: 409, message: sentence, code: 'thread.host-rejected' })).resolves.toMatchObject({
      key: 'cloud.errors.thread.host-rejected',
      params: { detail: sentence },
    });
    expect(english('cloud.errors.thread.host-rejected', { detail: sentence })).toBe(sentence);
    await expect(
      refused({ statusCode: 409, message: 'The team has turned local models off.', code: 'thread.host-rejected' }),
    ).resolves.toMatchObject({ key: 'cloud.errors.thread.host-rejected' });
    await expect(refused({ statusCode: 409, message: sentence })).resolves.toEqual({ text: sentence });
    await expect(refused('unreadable', 502)).resolves.toEqual({ key: 'cloud.workspace.problems.unconfirmed' });
  });

  it('asks for the progress of a pending skill until the computer settles it', async () => {
    const id = '55555555-5555-4555-8555-555555555555';
    const asked: unknown[] = [];
    const replies: unknown[] = [
      { kind: 'skillPending', id },
      { kind: 'skillInstalled', name: 'review' },
    ];
    vi.useFakeTimers();
    vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
      asked.push(JSON.parse(String(options.body)));
      return Response.json(replies.shift());
    });
    try {
      const api = new WorkspaceConfigurationApi(HOST);
      const settled = api.settle({ kind: 'skillPending', id }, new AbortController().signal);
      await vi.advanceTimersByTimeAsync(2000);
      await expect(settled).resolves.toEqual({ kind: 'skillInstalled', name: 'review' });
      expect(asked).toEqual([
        { action: 'skillProgress', id },
        { action: 'skillProgress', id },
      ]);
      const done = { kind: 'skillInstalled' as const, name: 'review' };
      await expect(api.settle(done, new AbortController().signal)).resolves.toBe(done);
      expect(asked).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops asking for a pending skill when its caller is gone', async () => {
    const id = '55555555-5555-4555-8555-555555555555';
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const scope = new AbortController();
    scope.abort();
    await expect(
      new WorkspaceConfigurationApi(HOST).settle({ kind: 'skillPending', id }, scope.signal),
    ).resolves.toEqual({ kind: 'skillPending', id });
    expect(fetched).not.toHaveBeenCalled();
  });
});
