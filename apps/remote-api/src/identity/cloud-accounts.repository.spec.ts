import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { SchemaTestDatabase } from '../database/schema-test-database';
import { CloudAccountsRepository } from './cloud-accounts.repository';
import { CloudAccountsService } from './cloud-accounts.service';

describe.skipIf(!SchemaTestDatabase.url)('Cloud accounts repository', () => {
  const fixture = SchemaTestDatabase.forSuite();
  let accounts: CloudAccountsService;

  beforeAll(async () => {
    accounts = new CloudAccountsService(new CloudAccountsRepository(await fixture.relay()));
  });

  const stored = (subject: string) =>
    fixture.superuser()`select subject, email, display_name from remote_cloud_account where subject=${subject}`;

  it('binds without a display name, adds it later and accepts an unchanged sign-in', async () => {
    expect(await accounts.bind('account-moves', 'before@example.test', null)).toBe(true);
    expect(await stored('account-moves')).toEqual([
      { subject: 'account-moves', email: 'before@example.test', display_name: null },
    ]);
    expect(await accounts.bind('account-moves', 'before@example.test', 'Before')).toBe(true);
    expect(await stored('account-moves')).toEqual([
      { subject: 'account-moves', email: 'before@example.test', display_name: 'Before' },
    ]);
    expect(await accounts.bind('account-moves', 'after@example.test', 'After')).toBe(true);
    expect(await accounts.bind('account-moves', 'after@example.test', 'After')).toBe(true);
    expect(await accounts.bind('account-moves', 'after@example.test', null)).toBe(true);
    expect(await stored('account-moves')).toEqual([
      { subject: 'account-moves', email: 'after@example.test', display_name: null },
    ]);
  });

  it('reports an email that already belongs to another account', async () => {
    expect(await accounts.bind('account-first', 'taken@example.test', 'First')).toBe(true);
    expect(await stored('account-first')).toEqual([
      { subject: 'account-first', email: 'taken@example.test', display_name: 'First' },
    ]);
    expect(await accounts.bind('account-second', 'taken@example.test', 'Second')).toBe(false);
    expect(await stored('account-second')).toEqual([]);
    await accounts.bind('account-third', 'third@example.test', 'Third');
    expect(await accounts.bind('account-third', 'taken@example.test', 'Third')).toBe(false);
    expect(await stored('account-third')).toEqual([
      { subject: 'account-third', email: 'third@example.test', display_name: 'Third' },
    ]);
  });

  it('rejects an email that is not lower case', async () => {
    await expect(accounts.bind('account-upper', 'Upper@example.test', null)).rejects.toThrow(
      /remote_cloud_account_email_check/,
    );
  });

  it('stores the language an account chose and keeps it across sign-ins', async () => {
    await accounts.bind('account-german', 'german@example.test', 'German');
    await accounts.bind('account-silent', 'silent@example.test', null);
    expect(await accounts.locales(['account-german', 'account-silent', 'account-missing'])).toEqual(new Map());
    await accounts.setLocale('account-german', 'de');
    await accounts.setLocale('account-missing', 'de');
    await accounts.bind('account-german', 'moved@example.test', 'German');
    expect(await accounts.locales(['account-german', 'account-silent', 'account-missing'])).toEqual(
      new Map([['account-german', 'de']]),
    );
    await accounts.setLocale('account-german', 'en');
    expect(await accounts.locales(['account-german'])).toEqual(new Map([['account-german', 'en']]));
    expect(await accounts.locales([])).toEqual(new Map());
  });

  it('rejects a language the relay does not write', async () => {
    await accounts.bind('account-french', 'french@example.test', null);
    await accounts.setLocale('account-french', 'fr');
    expect((await accounts.locales(['account-french'])).get('account-french')).toBe('fr');
    await expect(
      fixture.runtime()`update remote_cloud_account set locale='xx' where subject='account-french'`,
    ).rejects.toThrow(/remote_cloud_account_locale_check/);
  });

  it('removes an account only through remote_delete_account and reports one that is already gone', async () => {
    await accounts.bind('account-leaving', 'leaving@example.test', 'Leaving');
    const team = await fixture.team('Kept', { 'account-leaving': 'viewer' });
    await fixture.seed`insert into remote_team_audit (team_id, actor, action, target)
      values (${team}, 'account-leaving', 'thread.prompt.requested', 'x')`;
    const runtime = fixture.runtime();
    const denied = { code: '42501' };
    await expect(runtime`update remote_team_audit set actor='x'`).rejects.toMatchObject(denied);
    await expect(runtime`delete from remote_cloud_account`).rejects.toMatchObject(denied);
    await expect(runtime`insert into remote_account_deletion (subject) values ('x')`).rejects.toMatchObject(denied);
    expect(await accounts.remove('account-leaving', [randomUUID()], true)).toEqual({ outcome: 'changed' });
    expect(await accounts.remove('account-leaving', [], true)).toEqual({
      outcome: 'deleted',
      hosts: [],
      teams: [],
      left: [team],
    });
    expect(await accounts.remove('account-leaving', [], true)).toEqual({ outcome: 'missing' });
    expect(await stored('account-leaving')).toEqual([]);
    expect(await runtime`select subject from remote_account_deletion`).toEqual([{ subject: 'account-leaving' }]);
    await runtime`delete from remote_account_deletion where subject='account-leaving'`;
    expect(await fixture.seed`select actor from remote_team_audit where team_id=${team} order by id`).toEqual([
      { actor: 'deleted-account' },
      { actor: 'deleted-account' },
    ]);
  });
});
