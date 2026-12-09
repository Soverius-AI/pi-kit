import { createCipheriv, randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { TeamVault } from './team-vault';
import { GitCredentialsService } from '../credentials/git-credentials.service';

it('reads unversioned credentials, rewraps them, and keeps team/provider binding after the old key is retired', () => {
  const prior = Buffer.alloc(32, 7);
  const active = Buffer.alloc(32, 13).toString('base64url');
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', prior, nonce);
  cipher.setAAD(Buffer.from('team-1\0provider-1'));
  const encrypted = Buffer.concat([cipher.update('provider-test-value'), cipher.final()]);
  const legacy = Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url');
  const keyring = JSON.stringify({ active: 'second', keys: { second: active } });
  const migrating = TeamVault.configure(keyring, prior.toString('base64url'));
  const rewrapped = migrating?.rewrap('team-1', 'provider-1', legacy);

  expect(rewrapped).toMatch(/^v1\.second\./);
  if (!rewrapped) throw new Error('Expected rewrapped ciphertext.');
  expect(migrating?.rewrap('team-1', 'provider-1', rewrapped)).toEqual(rewrapped);
  const retired = TeamVault.configure(keyring, undefined);
  expect(retired?.open('team-1', 'provider-1', rewrapped)).toBe('provider-test-value');
  expect(() => retired?.open('team-2', 'provider-1', rewrapped)).toThrow();
  expect(() => retired?.open('team-1', 'provider-2', rewrapped)).toThrow();
  expect(() => retired?.open('team-1', 'provider-1', legacy)).toThrow();
});

it('binds a workspace token to its team, exact repository and origin across key rotation', () => {
  const keys = { old: Buffer.alloc(32, 4).toString('base64url'), current: Buffer.alloc(32, 8).toString('base64url') };
  const old = TeamVault.configure(JSON.stringify({ active: 'old', keys }), undefined)!;
  const active = TeamVault.configure(JSON.stringify({ active: 'current', keys }), undefined)!;
  const scope = GitCredentialsService.scope('https://github.com', 'team/private');
  const encrypted = old.seal('team-1', scope, 'fixture-token');
  const rotated = active.rewrap('team-1', scope, encrypted);
  const current = TeamVault.configure(
    JSON.stringify({ active: 'current', keys: { current: keys.current } }),
    undefined,
  )!;
  expect(rotated).toMatch(/^v1\.current\./);
  expect(current.open('team-1', scope, rotated)).toBe('fixture-token');
  expect(() => current.open('team-2', scope, rotated)).toThrow();
  expect(() =>
    current.open('team-1', GitCredentialsService.scope('https://github.com', 'other/private'), rotated),
  ).toThrow();
  expect(() =>
    current.open('team-1', GitCredentialsService.scope('https://git.example.test', 'team/private'), rotated),
  ).toThrow();
  expect(() => current.open('team-1', 'openai', rotated)).toThrow();
});
