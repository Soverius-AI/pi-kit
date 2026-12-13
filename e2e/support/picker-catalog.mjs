// Loaded only in the picker's scratch backend. The subscription catalog is account-specific
// and has no offline fallback. Keep all other fetches on the local fixtures.
import { mock } from 'node:test';
import { FAKE_TOKEN } from './picker-world.mjs';

const localFetch = globalThis.fetch;
mock.method(globalThis, 'fetch', async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (
    url.href === 'https://api.openai.com/v1/models' &&
    request.headers.get('authorization') === `Bearer ${FAKE_TOKEN}`
  ) {
    return Response.json({ models: [{ slug: 'gpt-6.1-sol', display_name: 'GPT Sol', visibility: 'list' }] });
  }
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') throw new Error('Expected a local test endpoint');
  return localFetch(request);
});
