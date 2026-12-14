import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { FleetService } from './fleet.service';
import type { TeamHosts } from '../teams/team-hosts.service';
import type { TeamsService } from '../teams/teams.service';
import type { HostConnectionsService } from './host-connections.service';

it('lists only account machines, keeps offline groups and omits private thread metadata', async () => {
  const teamId = randomUUID(),
    host = randomUUID(),
    other = randomUUID(),
    thread = randomUUID();
  const service = new FleetService(
    {
      inventory: async (subject: string) => {
        expect(subject).toBe('user');
        return {
          teams: [{ id: teamId, name: 'Team', role: 'owner' }],
          hosts: [
            { id: host, teamId, name: 'Desktop' },
            { id: other, teamId, name: 'Laptop' },
            { id: randomUUID(), teamId: randomUUID(), name: 'Missing' },
          ],
        };
      },
    } as unknown as TeamsService,
    {} as TeamHosts,
    {
      snapshot: (id: string) =>
        id === host
          ? {
              state: 'online',
              canOpenWorkbench: true,
              threads: [{ id: thread, title: 'Review', project: 'Source', activity: 'idle', attentionId: 'private' }],
            }
          : { state: 'offline' },
    } as unknown as HostConnectionsService,
  );
  expect(await service.directory('user')).toEqual([
    {
      team: teamId,
      teamName: 'Team',
      host,
      name: 'Desktop',
      connected: true,
      threads: [{ id: thread, title: 'Review', project: 'Source', activity: 'idle' }],
    },
    { team: teamId, teamName: 'Team', host: other, name: 'Laptop', connected: false, threads: [] },
  ]);
  const fleet = await service.inventory({ subject: 'user', personal: false, canCreateTeam: false });
  expect(fleet.remotes[0].hasWorkbenchProjects).toBe(true);
  expect(fleet.remotes[1].hasWorkbenchProjects).toBeUndefined();
});
