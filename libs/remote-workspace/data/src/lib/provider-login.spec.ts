import type { LoginEvent } from '@pi-kit/protocol';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import type { WorkspaceSettingsInput, WorkspaceSettingsResult } from '@pi-kit/remote-protocol';
import { ProviderLogin } from './provider-login';

describe('ProviderLogin', () => {
  const id = '55555555-5555-4555-8555-555555555555';
  const events = (...list: LoginEvent[]): WorkspaceSettingsResult => ({
    kind: 'loginEvents',
    cursor: list.length,
    events: list,
  });

  function login(polls: (WorkspaceSettingsResult | Error)[]) {
    const sent: WorkspaceSettingsInput['action'][] = [];
    const subject = new ProviderLogin(async (input) => {
      sent.push(input.action);
      if (input.action === 'signIn') return { kind: 'login', id };
      if (input.action !== 'loginEvents') return { kind: 'ok' };
      const answer = polls.shift() ?? events();
      if (answer instanceof Error) throw answer;
      return answer;
    });
    return { subject, sent };
  }

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('keeps following through a few failed polls', async () => {
    const { subject, sent } = login([new Error('offline'), new Error('offline'), events({ type: 'done' })]);
    await subject.start('openai', 'oauth');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(subject.result()).toBe('done');
    expect(subject.problem()).toBeNull();
    expect(sent.filter((action) => action === 'loginEvents')).toHaveLength(3);
  });

  it('gives up after more failed polls in a row than it tolerates and cancels the sign-in on the computer', async () => {
    const failures = Array.from({ length: ProviderLogin.toleratedFailures + 1 }, () => new Error('offline'));
    const { subject, sent } = login(failures);
    await subject.start('openai', 'oauth');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(subject.result()).toBe('error');
    expect(subject.problem()).toEqual({ key: 'cloud.workspace.configuration.login.failed' });
    subject.cancel();
    expect(sent.at(-1)).toBe('cancelLogin');
  });

  it('cancels a sign-in that ran out of time here', async () => {
    const { subject, sent } = login([]);
    await subject.start('openai', 'oauth');
    await vi.advanceTimersByTimeAsync(ProviderLogin.followMs + ProviderLogin.pollMs);
    expect(subject.problem()).toEqual({ key: 'cloud.workspace.configuration.login.expired' });
    subject.cancel();
    expect(sent.at(-1)).toBe('cancelLogin');
  });

  it('cancels a sign-in the person leaves, and not one the computer already ended', async () => {
    const open = login([]);
    await open.subject.start('openai', 'oauth');
    open.subject.cancel();
    expect(open.sent.at(-1)).toBe('cancelLogin');

    const done = login([events({ type: 'done' })]);
    await done.subject.start('openai', 'oauth');
    await vi.advanceTimersByTimeAsync(0);
    done.subject.cancel();
    expect(done.sent).not.toContain('cancelLogin');

    const refused = login([events({ type: 'error', message: 'Wrong key.' })]);
    await refused.subject.start('openai', 'api_key');
    await vi.advanceTimersByTimeAsync(0);
    expect(refused.subject.problem()).toEqual({ text: 'Wrong key.' });
    refused.subject.cancel();
    expect(refused.sent).not.toContain('cancelLogin');
  });

  it('says so when the sign-in could not be started', async () => {
    const subject = new ProviderLogin(async () => {
      throw new CloudProblem({ text: 'Finish the existing sign-in before starting another.' });
    });
    await subject.start('openai', 'oauth');
    expect(subject.result()).toBe('error');
    expect(subject.problem()).toEqual({ text: 'Finish the existing sign-in before starting another.' });
  });
});
