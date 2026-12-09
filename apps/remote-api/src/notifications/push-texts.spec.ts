import { describe, expect, it } from 'vitest';
import { PushTexts } from './push-texts';

describe('Push notification texts', () => {
  it('asks for input in English, also for an account without a language', () => {
    const english = { title: 'Session needs input', body: 'Open pi-kit to respond.' };
    expect(PushTexts.sessionAttention('en')).toEqual(english);
    expect(PushTexts.sessionAttention(undefined)).toEqual(english);
  });

  it('asks for input in German', () => {
    expect(PushTexts.sessionAttention('de')).toEqual({
      title: 'Sitzung braucht Eingabe',
      body: 'Öffne pi-kit, um zu antworten.',
    });
  });
});
