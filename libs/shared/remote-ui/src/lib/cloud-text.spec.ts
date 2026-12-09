import { TestBed } from '@angular/core/testing';
import { Language } from '@pi-kit/i18n';
import { CloudErrorCode } from '@pi-kit/remote-protocol';
import { CloudText } from './cloud-text';

describe('CloudText', () => {
  const relay = 'The sentence of the relay.';
  let text: CloudText;
  let language: Language;

  beforeEach(() => {
    text = TestBed.inject(CloudText);
    language = TestBed.inject(Language);
  });

  it('shows nothing for no message, text as it came and a key in the active language', async () => {
    expect(text.show(null)).toBe('');
    expect(text.show(undefined)).toBe('');
    expect(text.show({ text: relay })).toBe(relay);
    expect(text.show({ key: 'cloud.teams.computers.removed', params: { name: 'Mac Studio' } })).toContain('Mac Studio');
    expect(text.show({ key: 'cloud.common.cancel' })).toBe('Cancel');
    await language.activate('de');
    expect(text.show({ key: 'cloud.common.cancel' })).toBe('Abbrechen');
  });

  it('shows the fallback of a key the catalog does not have, down to the caller’s key', () => {
    expect(text.show({ key: 'cloud.errors.future.unknown-code', fallback: { text: relay } })).toBe(relay);
    expect(
      text.show({
        key: 'cloud.errors.future.unknown-code',
        fallback: { key: 'cloud.errors.also.unknown', fallback: { key: 'cloud.common.cancel' } },
      }),
    ).toBe('Cancel');
  });

  it('shows the fallback when the sentence of a code is only a detail the relay left empty', () => {
    const message = {
      key: 'cloud.errors.thread.host-rejected',
      fallback: { key: 'cloud.workspace.problems.unconfirmed' },
    };
    expect(text.show({ ...message, params: { detail: 'connect ECONNREFUSED 127.0.0.1:8080' } })).toBe(
      'connect ECONNREFUSED 127.0.0.1:8080',
    );
    expect(text.show({ ...message, params: { detail: '' } })).toBe(
      text.show({ key: 'cloud.workspace.problems.unconfirmed' }),
    );
  });

  describe.each(['en', 'de'] as const)('in %s', (code) => {
    beforeEach(async () => {
      await language.activate(code);
    });

    it.each(CloudErrorCode.options)('has its own sentence for the relay code %s', (error) => {
      const shown = text.show({
        key: `cloud.errors.${error}`,
        params: { detail: 'DETAIL' },
        fallback: { text: relay },
      });
      expect(shown).not.toBe(relay);
      expect(shown).not.toBe(`cloud.errors.${error}`);
      expect(shown.trim()).not.toBe('');
    });
  });

  it('writes most sentences differently in German', async () => {
    const sentences = (): string[] =>
      CloudErrorCode.options.map((error) => text.show({ key: `cloud.errors.${error}`, params: { detail: '' } }));
    const english = sentences();
    await language.activate('de');
    const german = sentences();
    const same = english.filter((sentence, index) => sentence && sentence === german[index]);
    expect(same).toEqual([]);
  });
});
