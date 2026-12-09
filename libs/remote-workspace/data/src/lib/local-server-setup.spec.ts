import type { WorkspaceSettingsInput, WorkspaceSettingsResult } from '@pi-kit/remote-protocol';
import { LocalServerSetup, type LocalServerTested } from './local-server-setup';

describe('LocalServerSetup', () => {
  const tested = (baseUrl: string, patch: Partial<LocalServerTested> = {}): LocalServerTested => ({
    kind: 'localServerTest',
    ok: true,
    baseUrl,
    models: ['qwen'],
    ...patch,
  });

  function setup() {
    const sent: WorkspaceSettingsInput[] = [];
    const waiting: ((result: WorkspaceSettingsResult) => void)[] = [];
    const subject = new LocalServerSetup((input) => {
      sent.push(input);
      return new Promise((resolve) => waiting.push(resolve));
    });
    return { subject, sent, answer: (result: WorkspaceSettingsResult) => waiting.shift()?.(result) };
  }

  it('tests the typed address on the computer and keeps what it found', async () => {
    const { subject, sent, answer } = setup();
    subject.use(' http://127.0.0.1:8080/v1 ');
    const done = subject.test();
    expect(subject.phase()).toBe('testing');
    answer(tested('http://127.0.0.1:8080/v1'));
    await done;
    expect(sent).toEqual([{ action: 'localServerTest', baseUrl: 'http://127.0.0.1:8080/v1' }]);
    expect(subject.phase()).toBe('idle');
    expect(subject.result()?.models).toEqual(['qwen']);
  });

  it('drops a late result when the address was changed during the test', async () => {
    const { subject, answer } = setup();
    subject.use('http://127.0.0.1:8080/v1');
    const done = subject.test();
    subject.use('http://127.0.0.1:1234/v1');
    answer(tested('http://127.0.0.1:8080/v1'));
    await done;
    expect(subject.result()).toBeNull();
    expect(subject.problem()).toBeNull();
    expect(subject.phase()).toBe('idle');
  });

  it('does not start a second test while one runs', async () => {
    const { subject, sent, answer } = setup();
    subject.use('http://127.0.0.1:8080/v1');
    const first = subject.test();
    await subject.test();
    expect(sent).toHaveLength(1);
    answer(tested('http://127.0.0.1:8080/v1'));
    await first;
  });

  it('says why a server did not answer', async () => {
    const { subject, answer } = setup();
    subject.use('http://127.0.0.1:8080/v1');
    const refused = subject.test();
    answer(tested('http://127.0.0.1:8080/v1', { ok: false, models: [], error: 'connect ECONNREFUSED' }));
    await refused;
    expect(subject.problem()).toEqual({ text: 'connect ECONNREFUSED' });

    const silent = subject.test();
    answer(tested('http://127.0.0.1:8080/v1', { ok: false, models: [] }));
    await silent;
    expect(subject.problem()).toEqual({ key: 'cloud.workspace.localModels.server.noAnswer' });
  });

  it('saves the tested address with the chosen models and asks for at least one', async () => {
    const { subject, sent, answer } = setup();
    subject.use('http://127.0.0.1:8080/v1/');
    const test = subject.test();
    answer(tested('http://127.0.0.1:8080/v1'));
    await test;

    await expect(subject.save([])).resolves.toBeNull();
    expect(subject.problem()).toEqual({ key: 'cloud.workspace.localModels.server.pickOne' });

    const save = subject.save(['qwen']);
    expect(subject.phase()).toBe('saving');
    answer({ kind: 'localServerSaved', provider: 'local-llama', models: 1 });
    await expect(save).resolves.toEqual({ provider: 'local-llama', models: 1, baseUrl: 'http://127.0.0.1:8080/v1' });
    expect(sent.at(-1)).toEqual({ action: 'localServerSave', baseUrl: 'http://127.0.0.1:8080/v1', models: ['qwen'] });
  });
});
