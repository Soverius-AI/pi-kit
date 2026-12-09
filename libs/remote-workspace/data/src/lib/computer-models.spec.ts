import type { WorkspaceSettingsInput, WorkspaceSettingsResult } from '@pi-kit/remote-protocol';
import { ComputerModelSetup } from './computer-models';

describe('ComputerModelSetup', () => {
  const overview = (defaultModel: { provider: string; modelId: string } | null): WorkspaceSettingsResult => ({
    kind: 'overview',
    providers: [{ id: 'openai', name: 'OpenAI', configured: true, stored: true, methods: ['api_key'] }],
    skills: [],
    defaultModel,
  });
  const models: WorkspaceSettingsResult = {
    kind: 'models',
    models: [{ provider: 'openai', modelId: 'gpt', name: 'GPT' }],
  };

  function setup(answer: (input: WorkspaceSettingsInput) => WorkspaceSettingsResult | Error) {
    const sent: WorkspaceSettingsInput[] = [];
    const ready: boolean[] = [];
    const subject = new ComputerModelSetup(
      async (input) => {
        sent.push(input);
        const result = answer(input);
        if (result instanceof Error) throw result;
        return result;
      },
      (hasModel) => ready.push(hasModel),
    );
    return { subject, sent, ready };
  }

  it('reads the overview and the models once and names the default model', async () => {
    const { subject, sent, ready } = setup((input) =>
      input.action === 'models' ? models : overview({ provider: 'openai', modelId: 'gpt' }),
    );
    await subject.read();
    expect(sent.map(({ action }) => action).sort()).toEqual(['models', 'overview']);
    expect(subject.connected().map(({ id }) => id)).toEqual(['openai']);
    expect(subject.defaultName()).toBe('GPT · openai');
    expect(ready).toEqual([true]);
  });

  it('marks the settings unreadable when the computer does not answer and recovers on the next read', async () => {
    let offline = true;
    const { subject } = setup((input) =>
      offline ? new Error('offline') : input.action === 'models' ? models : overview(null),
    );
    await subject.read();
    expect(subject.unreadable()).toBe(true);
    expect(subject.overview()).toBeNull();
    offline = false;
    await subject.read();
    expect(subject.unreadable()).toBe(false);
    expect(subject.defaultName()).toBe('');
  });

  it('saves the default model, says so and reads the settings again', async () => {
    let saved = false;
    const { subject, sent, ready } = setup((input) => {
      if (input.action === 'defaultModel') {
        saved = true;
        return { kind: 'ok' };
      }
      return input.action === 'models' ? models : overview(saved ? { provider: 'openai', modelId: 'gpt' } : null);
    });
    await subject.read();
    await expect(subject.saveDefault({ provider: 'openai', modelId: 'gpt', name: 'GPT' })).resolves.toBe(true);
    await vi.waitFor(() => expect(subject.defaultName()).toBe('GPT · openai'));
    expect(subject.notice()).toEqual({ key: 'cloud.workspace.configuration.defaultSaved' });
    expect(sent).toContainEqual({ action: 'defaultModel', model: { provider: 'openai', modelId: 'gpt' } });
    expect(ready).toEqual([false, true, true]);
  });

  it('keeps the reason when a change is refused', async () => {
    const { subject } = setup((input) =>
      input.action === 'signOut' ? new Error('offline') : input.action === 'models' ? models : overview(null),
    );
    await expect(subject.signOut('openai')).resolves.toBe(false);
    expect(subject.problem()).toEqual({ key: 'cloud.workspace.problems.hostUnavailable' });
    expect(subject.notice()).toBeNull();
  });
});
