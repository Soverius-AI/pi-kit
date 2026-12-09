import type { WorkspaceSettingsInput, WorkspaceSettingsResult } from '@pi-kit/remote-protocol';
import { ComputerSkillSetup, type ComputerSkillPreview } from './computer-skills';

describe('ComputerSkillSetup', () => {
  const found = {
    id: 'acme/review',
    name: 'review',
    source: 'acme/skills',
    installs: 4,
    url: 'https://example.com/acme/skills',
  };
  const detail: ComputerSkillPreview = {
    name: 'review',
    source: 'acme/skills',
    commit: 'a'.repeat(40),
    content: '# Review',
    warnings: [],
  };
  const overview: WorkspaceSettingsResult = {
    kind: 'overview',
    providers: [],
    skills: [{ name: 'review', enabled: true }],
    defaultModel: null,
  };

  function setup(answer: (input: WorkspaceSettingsInput) => WorkspaceSettingsResult | Error) {
    const sent: WorkspaceSettingsInput['action'][] = [];
    const subject = new ComputerSkillSetup(async (input) => {
      sent.push(input.action);
      const result = answer(input);
      if (result instanceof Error) throw result;
      return result;
    });
    return { subject, sent };
  }

  it('reads the installed skills and marks them unreadable when the computer does not answer', async () => {
    const read = setup(() => overview);
    await read.subject.read();
    expect(read.subject.skills()?.map(({ name }) => name)).toEqual(['review']);

    const offline = setup(() => new Error('offline'));
    await offline.subject.read();
    expect(offline.subject.unreadable()).toBe(true);
    expect(offline.subject.skills()).toBeNull();
  });

  it('searches from two characters on and says when nothing matched', async () => {
    const { subject, sent } = setup(() => ({ kind: 'skillSearch', results: [] }));
    await subject.search(' r ');
    expect(sent).toEqual([]);
    await subject.search('review');
    expect(subject.notice()).toEqual({ key: 'cloud.workspace.configuration.skills.noMatch' });
  });

  it('keeps the results and shows the problem the search reported', async () => {
    const { subject } = setup(() => ({ kind: 'skillSearch', results: [found], problem: 'Partial results.' }));
    await subject.search('review');
    expect(subject.results()).toHaveLength(1);
    expect(subject.problem()).toEqual({ text: 'Partial results.' });
  });

  it('previews and installs a skill, then reads the installed skills again', async () => {
    const { subject, sent } = setup((input) =>
      input.action === 'skillPreview'
        ? { kind: 'skillPreview', detail }
        : input.action === 'skillInstall'
          ? { kind: 'skillInstalled', name: 'review' }
          : overview,
    );
    await subject.review(found);
    expect(subject.preview()?.commit).toBe('a'.repeat(40));
    await subject.install(detail);
    expect(subject.installed()).toBe('review');
    expect(subject.preview()).toBeNull();
    await vi.waitFor(() => expect(subject.skills()).not.toBeNull());
    expect(sent).toEqual(['skillPreview', 'skillInstall', 'overview']);
  });

  it('says so when the computer does not confirm an installation', async () => {
    const { subject } = setup(() => ({ kind: 'ok' }));
    await subject.install(detail);
    expect(subject.problem()).toEqual({ key: 'cloud.workspace.configuration.skills.unconfirmed' });
    expect(subject.installed()).toBe('');
  });
});
