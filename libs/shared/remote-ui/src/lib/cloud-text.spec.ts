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

  it('has a nonempty translation for every relay code in each language', async () => {
    const catalog = async (locale: 'en' | 'de') => {
      await language.activate(locale);
      return CloudErrorCode.options.map((error) => {
        const key = `cloud.errors.${error}`;
        const shown = text.show({ key, params: { detail: 'DETAIL' }, fallback: { text: relay } });
        expect.soft(shown.trim(), `${locale}: ${key}`).not.toBe('');
        expect.soft([relay, key], `${locale}: ${key}`).not.toContain(shown);
        return text.show({ key, params: { detail: '' } });
      });
    };
    const english = await catalog('en');
    const german = await catalog('de');
    expect(CloudErrorCode.options.filter((_, i) => english[i] && english[i] === german[i])).toEqual([]);
  });
});
