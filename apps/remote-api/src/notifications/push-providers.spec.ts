import { generateKeyPairSync } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CloudConfig } from '../app/cloud-config';
import { PushProviders } from './push-providers';

describe('Push providers', () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const target = {
    type: 'pi-kit.session-attention',
    origin: 'https://cloud.example.test',
    team: '1d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01',
    host: '2d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e02',
    thread: 'thread-1',
  } as const;

  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['de', { title: 'Sitzung braucht Eingabe', body: 'Öffne pi-kit, um zu antworten.' }],
    ['en', { title: 'Session needs input', body: 'Open pi-kit to respond.' }],
    [undefined, { title: 'Session needs input', body: 'Open pi-kit to respond.' }],
  ] as const)('sends the Android notification in the language of the account (%s)', async (locale, notification) => {
    const messages: { message: { token: string; notification: unknown; data: unknown } }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, request: { body: unknown }) => {
        if (url === 'https://oauth2.googleapis.com/token')
          return Response.json({ access_token: 'access', expires_in: 3600 });
        messages.push(JSON.parse(String(request.body)));
        return Response.json({});
      }),
    );
    const providers = new PushProviders(
      new CloudConfig({
        PI_KIT_REMOTE_FCM_SERVICE_ACCOUNT: JSON.stringify({
          project_id: 'pikit-test',
          client_email: 'push@pikit-test.iam.gserviceaccount.com',
          private_key: privateKey,
        }),
      }),
    );
    expect(await providers.send({ platform: 'android', token: 'fcm-token-of-a-device' }, target, 'a-1', locale)).toBe(
      'sent',
    );
    expect(messages).toHaveLength(1);
    expect(messages[0].message.token).toBe('fcm-token-of-a-device');
    expect(messages[0].message.notification).toEqual(notification);
    expect(messages[0].message.data).toEqual(target);
  });
});
