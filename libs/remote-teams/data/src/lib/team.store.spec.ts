import { TestBed } from '@angular/core/testing';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import type { RemoteHostPolicy, RemoteSkillInstall } from '@pi-kit/remote-protocol';
import { CloudAccountStore, MembershipPolicy, type CloudAccountStoreType } from './account.store';
import { TeamStore, type ComputerRemoval, type TeamStoreType } from './team.store';
import { TeamsRelay } from './teams/teams-relay.testing';

describe('TeamStore', () => {
  const { team, otherTeam, computer, otherComputer, cloud, host, detail, settle } = TeamsRelay;
  const lab = { id: otherTeam, name: 'Lab', role: 'owner' as const };
  const policy: RemoteHostPolicy = { roomsDisabled: true, attendantDisabled: false };
  const install: RemoteSkillInstall = {
    name: 'code-review',
    source: 'https://github.com/acme/skills.git',
    commit: 'a'.repeat(40),
  };
  const removal: ComputerRemoval = { teamId: team, id: computer, name: 'Mac Studio' };
  const removeRoute = `DELETE /teams/${team}/remotes/${computer}`;
  let relay: TeamsRelay;
  let accounts: CloudAccountStoreType;
  let store: TeamStoreType;

  const reads = (id: string = team): number => relay.sent(TeamsRelay.teamRoute(id)).length;
  const opened = async (): Promise<void> => {
    relay.team(detail());
    await relay.signIn();
    await store.open(team);
  };
  const problemOf = (work: Promise<unknown>): Promise<unknown> =>
    work.then(
      () => undefined,
      (error: unknown) => error,
    );
  const actions: [string, () => Promise<void>, string, unknown][] = [
    [
      'saveMember',
      () => store.saveMember('bob', 'viewer'),
      `PUT /teams/${team}/members`,
      { subject: 'bob', role: 'viewer' },
    ],
    [
      'moveMember',
      () => store.moveMember('bob', 'operator', otherTeam),
      `POST /teams/${team}/members/move`,
      { subject: 'bob', role: 'operator', destination: otherTeam },
    ],
    [
      'removeMember',
      () => store.removeMember('bob@example.com'),
      `DELETE /teams/${team}/members/bob%40example.com`,
      undefined,
    ],
    ['transferOwnership', () => store.transferOwnership('bob'), `POST /teams/${team}/owner`, { subject: 'bob' }],
    [
      'replaceSkills',
      () => store.replaceSkills(['review', 'deploy']),
      `PATCH /teams/${team}/skills`,
      { skills: ['review', 'deploy'] },
    ],
    ['saveSkillInstall', () => store.saveSkillInstall(install), `PUT /teams/${team}/skill-installs`, install],
    [
      'removeSkillInstall',
      () => store.removeSkillInstall('code-review'),
      `DELETE /teams/${team}/skill-installs/code-review`,
      undefined,
    ],
    [
      'setProviderKey',
      () => store.setProviderKey('anthropic', 'sk-secret'),
      `PUT /teams/${team}/keys/anthropic`,
      { value: 'sk-secret' },
    ],
    [
      'removeProviderKey',
      () => store.removeProviderKey('anthropic'),
      `DELETE /teams/${team}/keys/anthropic`,
      undefined,
    ],
    ['setHostPolicy', () => store.setHostPolicy(policy), `PUT /teams/${team}/host-policy`, policy],
  ];

  beforeEach(() => {
    relay = new TeamsRelay();
    accounts = TestBed.inject(CloudAccountStore);
    store = TestBed.inject(TeamStore);
  });

  afterEach(() => relay.dispose());

  describe('open', () => {
    it('selects the team and loads its detail', async () => {
      await relay.signIn();
      relay.team(detail());

      const opening = store.open(team);
      expect(store.selected()).toBe(team);
      expect(store.team()).toBeNull();
      await opening;

      expect(store.team()).toEqual(detail());
      expect(store.error()).toBeNull();
      expect(reads()).toBe(1);
    });

    it('loads once while the team is loading and once it is open', async () => {
      await relay.signIn();
      relay.team(detail());
      const release = relay.hold(TeamsRelay.teamRoute());

      const first = store.open(team);
      const second = store.open(team);
      expect(second).toBe(first);
      expect(reads()).toBe(1);

      release();
      await first;
      await store.open(team);
      expect(reads()).toBe(1);
      expect(store.team()).toEqual(detail());
    });

    it('shows the team opened last and ignores the answer for the one before', async () => {
      relay.account(cloud({ teams: [...cloud().teams, lab] }));
      await relay.signIn();
      relay.team(detail());
      relay.team(detail({ ...lab, remotes: [] }), otherTeam);
      const release = relay.hold(TeamsRelay.teamRoute());

      const first = store.open(team);
      await store.open(otherTeam);
      release();
      await first;
      await settle();

      expect(store.selected()).toBe(otherTeam);
      expect(store.team()).toEqual(detail({ ...lab, remotes: [] }));
    });

    it.each([
      ['refuses', 403, 'cloud.teams.problems.forbidden'],
      ['does not know the team', 404, 'cloud.teams.problems.unavailable'],
      ['fails', 500, 'cloud.teams.problems.rejected'],
      ['cannot be reached', new TypeError('offline'), 'cloud.teams.problems.open'],
      ['answers something else', { id: team }, 'cloud.teams.problems.open'],
    ])('reports that the team could not be opened when the relay %s', async (_, outcome, key) => {
      await relay.signIn();
      relay.team(outcome);

      const problem = await problemOf(store.open(team));

      expect(problem).toBeInstanceOf(CloudProblem);
      expect(problem).toMatchObject({ detail: { key } });
      expect(store.error()).toEqual({ key: 'cloud.teams.problems.open' });
      expect(store.team()).toBeNull();
      expect(store.selected()).toBe(team);
    });

    it('opens the team on the next attempt after a failure', async () => {
      await relay.signIn();
      relay.team(500);
      await problemOf(store.open(team));
      relay.team(detail());

      await store.open(team);

      expect(store.team()).toEqual(detail());
      expect(store.error()).toBeNull();
      expect(reads()).toBe(2);
    });

    it('tries a team that failed to open again with the next read of the account', async () => {
      await relay.signIn();
      relay.team(500);
      await problemOf(store.open(team));
      expect(store.team()).toBeNull();
      relay.team(detail());

      await TeamsRelay.advance(MembershipPolicy.refreshMs);

      expect(store.team()).toEqual(detail());
      expect(store.error()).toBeNull();
      expect(reads()).toBe(2);
    });

    it('keeps the problem of a team that still fails to open, and reads no team that was never opened', async () => {
      await relay.signIn();
      await TeamsRelay.advance(MembershipPolicy.refreshMs);
      expect(reads()).toBe(0);

      relay.team(500);
      await problemOf(store.open(team));
      await TeamsRelay.advance(MembershipPolicy.refreshMs);

      expect(store.team()).toBeNull();
      expect(store.error()).toEqual({ key: 'cloud.teams.problems.open' });
      expect(reads()).toBe(2);
    });

    it('closes the team', async () => {
      await opened();

      store.close();

      expect(store.selected()).toBe('');
      expect(store.team()).toBeNull();
      expect(store.error()).toBeNull();
    });

    it('reads the open team again on refresh and keeps it when that fails', async () => {
      await opened();
      relay.team(detail({ name: 'Renamed' }));
      await store.refresh();
      expect(store.team()).toEqual(detail({ name: 'Renamed' }));

      relay.team(500);
      await store.refresh();
      expect(store.team()).toEqual(detail({ name: 'Renamed' }));
      expect(store.error()).toEqual({ key: 'cloud.teams.problems.refreshMembers' });
      expect(reads()).toBe(3);
    });
  });

  describe('changes', () => {
    it.each(actions)('%s sends its change and reads the team again', async (_, change, route, body) => {
      await opened();
      const saved = detail({ name: 'Saved' });
      relay.team(saved);
      const [method, path] = route.split(' ');

      const changing = change();
      expect(store.busy()).toBe(true);
      await changing;

      expect(relay.requests.slice(-2)).toEqual([
        expect.objectContaining({ method, path, body }),
        expect.objectContaining({ method: 'GET', path: `/teams/${team}` }),
      ]);
      expect(store.team()).toEqual(saved);
      expect(store.busy()).toBe(false);
      expect(store.error()).toBeNull();
    });

    it.each(actions)('%s rejects with the reason when the relay forbids it', async (_, change, route) => {
      await opened();
      relay.answer(route, 403);

      const problem = await problemOf(change());

      expect(problem).toBeInstanceOf(CloudProblem);
      expect(problem).toMatchObject({ detail: { key: 'cloud.teams.problems.forbidden' } });
      expect(relay.sent(route)).toHaveLength(1);
      expect(reads()).toBe(1);
      expect(store.busy()).toBe(false);
      expect(store.team()).toEqual(detail());
    });

    it.each([
      [401, 'cloud.teams.problems.sessionExpired'],
      [404, 'cloud.teams.problems.unavailable'],
      [409, 'cloud.teams.problems.conflict'],
      [500, 'cloud.teams.problems.rejected'],
      [new TypeError('offline'), 'cloud.teams.problems.change'],
    ])('rejects a change the relay answers with %s', async (outcome, key) => {
      await opened();
      relay.answer(`PUT /teams/${team}/members`, outcome);

      await expect(store.saveMember('bob', 'viewer')).rejects.toMatchObject({ detail: { key } });

      expect(store.busy()).toBe(false);
    });

    it('resolves a saved change it could not read back and says so', async () => {
      await opened();
      relay.team(500);

      await expect(store.saveMember('bob', 'viewer')).resolves.toBeUndefined();

      expect(relay.sent(`PUT /teams/${team}/members`)).toHaveLength(1);
      expect(reads()).toBe(2);
      expect(store.error()).toEqual({ key: 'cloud.teams.problems.savedNotRefreshed' });
      expect(store.busy()).toBe(false);
      expect(store.team()).toEqual(detail());
    });

    it('changes nothing without an open team', async () => {
      await relay.signIn();

      await expect(store.saveMember('bob', 'viewer')).rejects.toMatchObject({
        detail: { key: 'cloud.teams.problems.change' },
      });

      expect(relay.sent(`PUT /teams/${team}/members`)).toEqual([]);
    });

    it('sends one change at a time', async () => {
      await opened();
      const release = relay.hold(`PUT /teams/${team}/members`);
      const first = store.saveMember('bob', 'viewer');

      await expect(store.removeMember('bob')).rejects.toMatchObject({
        detail: { key: 'cloud.teams.problems.change' },
      });
      expect(relay.sent(`DELETE /teams/${team}/members/bob`)).toEqual([]);
      expect(store.busy()).toBe(true);

      release();
      await first;
      expect(store.busy()).toBe(false);
    });

    it('clears the problem of the change before with the next one', async () => {
      await opened();
      relay.team(500);
      await store.saveMember('bob', 'viewer');
      relay.team(detail());

      await store.saveMember('bob', 'operator');

      expect(store.error()).toBeNull();
    });
  });

  describe('deleteTeam', () => {
    it('deletes the team by name, takes it off the account and closes it', async () => {
      relay.account(
        cloud({
          teams: [...cloud().teams, lab],
          remotes: [host(computer), host(otherComputer, { teamId: otherTeam })],
        }),
      );
      await opened();

      await store.deleteTeam('Studio');

      expect(relay.sent(`DELETE /teams/${team}`)).toEqual([expect.objectContaining({ body: { name: 'Studio' } })]);
      expect(accounts.account()?.teams).toEqual([lab]);
      expect(accounts.account()?.remotes).toEqual([host(otherComputer, { teamId: otherTeam })]);
      expect(accounts.deletedTeams()).toEqual([team]);
      expect(store.selected()).toBe('');
      expect(store.team()).toBeNull();
      expect(store.busy()).toBe(false);
      expect(reads()).toBe(1);
    });

    it('keeps the team the relay does not delete', async () => {
      await opened();
      relay.answer(`DELETE /teams/${team}`, 403);

      await expect(store.deleteTeam('Studio')).rejects.toMatchObject({
        detail: { key: 'cloud.teams.problems.forbidden' },
      });

      expect(accounts.account()).toEqual(cloud());
      expect(store.team()).toEqual(detail());
      expect(store.busy()).toBe(false);
    });
  });

  describe('computer removal', () => {
    const both = async (): Promise<void> => {
      relay.account(cloud({ remotes: [host(computer), host(otherComputer)] }));
      relay.team(
        detail({
          remotes: [
            { id: computer, name: 'Mac Studio', connected: true },
            { id: otherComputer, name: 'Mini', connected: false },
          ],
        }),
      );
      await relay.signIn();
      await store.open(team);
    };

    it('holds the computer the user asked to remove until it is cancelled', async () => {
      await opened();

      store.requestRemoval(removal);
      expect(store.removal()).toEqual(removal);

      store.cancelRemoval();
      expect(store.removal()).toBeNull();
      expect(relay.sent(removeRoute)).toEqual([]);
    });

    it('removes the confirmed computer from the relay, the team and the account', async () => {
      await both();
      store.requestRemoval(removal);

      const confirming = store.confirmRemoval();
      expect(store.removing()).toBe(true);
      await expect(confirming).resolves.toEqual(removal);

      expect(relay.sent(removeRoute)).toHaveLength(1);
      expect(store.team()?.remotes.map(({ id }) => id)).toEqual([otherComputer]);
      expect(accounts.account()?.remotes.map(({ id }) => id)).toEqual([otherComputer]);
      expect(store.removal()).toBeNull();
      expect(store.removing()).toBe(false);

      await settle();
      expect(reads()).toBe(1);
    });

    it('keeps the removal as it is while it is being confirmed', async () => {
      await both();
      store.requestRemoval(removal);
      const release = relay.hold(removeRoute);
      const confirming = store.confirmRemoval();

      store.requestRemoval({ teamId: team, id: otherComputer, name: 'Mini' });
      store.cancelRemoval();
      expect(store.removal()).toEqual(removal);
      await expect(store.confirmRemoval()).rejects.toMatchObject({
        detail: { key: 'cloud.teams.computers.removeFailed' },
      });

      release();
      await expect(confirming).resolves.toEqual(removal);
      expect(relay.sent(removeRoute)).toHaveLength(1);
    });

    it.each([
      ['cannot be reached', new TypeError('offline'), 'cloud.teams.computers.removeFailed'],
      ['forbids it', 403, 'cloud.teams.problems.forbidden'],
    ])('keeps the computer and the request when the relay %s', async (_, outcome, key) => {
      await both();
      store.requestRemoval(removal);
      relay.answer(removeRoute, outcome);

      const problem = await problemOf(store.confirmRemoval());

      expect(problem).toBeInstanceOf(CloudProblem);
      expect(problem).toMatchObject({ detail: { key } });
      expect(store.removal()).toEqual(removal);
      expect(store.removing()).toBe(false);
      expect(store.team()?.remotes).toHaveLength(2);
      expect(accounts.account()?.remotes).toHaveLength(2);
    });

    it('removes nothing that was not asked for', async () => {
      await opened();

      await expect(store.confirmRemoval()).rejects.toMatchObject({
        detail: { key: 'cloud.teams.computers.removeFailed' },
      });

      expect(relay.sent(removeRoute)).toEqual([]);
    });
  });

  describe('following the account', () => {
    it('reads the team once while the account stays as it is', async () => {
      await opened();

      await TeamsRelay.advance(3 * MembershipPolicy.refreshMs);

      expect(reads()).toBe(1);
      expect(store.team()).toEqual(detail());
    });

    it('closes the team the account no longer lists', async () => {
      await opened();
      relay.account(cloud({ teams: [lab], remotes: [] }));

      await TeamsRelay.advance(MembershipPolicy.refreshMs);

      expect(store.selected()).toBe('');
      expect(store.team()).toBeNull();
    });

    it('reads the team again when the account reports another role', async () => {
      await opened();
      relay.account(cloud({ teams: [{ id: team, name: 'Studio', role: 'operator' }] }));
      relay.team(detail({ role: 'operator' }));

      await TeamsRelay.advance(MembershipPolicy.refreshMs);

      expect(reads()).toBe(2);
      expect(store.team()?.role).toBe('operator');
      await TeamsRelay.advance(MembershipPolicy.refreshMs);
      expect(reads()).toBe(2);
    });

    it.each([
      ['one more computer', [computer, otherComputer]],
      ['another computer', [otherComputer]],
      ['no computer', []],
    ])('reads the team again when the account reports %s', async (_, ids) => {
      await opened();
      relay.account(cloud({ remotes: ids.map((id) => host(id)) }));
      relay.team(detail({ remotes: ids.map((id) => ({ id, name: 'Mac Studio', connected: true })) }));

      await TeamsRelay.advance(MembershipPolicy.refreshMs);

      expect(reads()).toBe(2);
      expect(store.team()?.remotes.map(({ id }) => id)).toEqual(ids);
    });

    it('keeps the team while the relay cannot be reached', async () => {
      await opened();
      relay.account(new TypeError('offline'));

      await TeamsRelay.advance(MembershipPolicy.refreshMs);

      expect(accounts.stale()).toBe(true);
      expect(store.team()).toEqual(detail());
    });

    it('closes the team and drops the removal request when the connection ends', async () => {
      await opened();
      store.requestRemoval(removal);

      relay.access.terminate();
      await settle();

      expect(store.selected()).toBe('');
      expect(store.team()).toBeNull();
      expect(store.removal()).toBeNull();
    });
  });
});
