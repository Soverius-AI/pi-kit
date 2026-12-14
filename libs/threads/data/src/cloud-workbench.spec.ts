import { expect, it, vi } from 'vitest';
import { cloudCreateThread, cloudThreadAction } from './cloud-workbench';

const link = { id: crypto.randomUUID(), origin: 'https://cloud.example.test' };
const target = { team: crypto.randomUUID(), host: crypto.randomUUID(), thread: 'same' };
const machine = {
  team: target.team,
  teamName: 'Team',
  host: target.host,
  name: 'Other computer',
  connected: true,
  threadAccess: 'manage' as const,
  threads: [{ id: 'same', title: 'Review', activity: 'idle' as const }],
};

it('creates only in an advertised project on the selected writable host, including an empty project', async () => {
  const id = crypto.randomUUID();
  const fetch = vi.fn().mockResolvedValue(Response.json({ thread: id, title: 'New thread' }));
  const host = { ...machine, projects: ['Empty'], threads: [] };
  const request = { host: target.host, team: target.team, project: 'Empty', title: 'New thread' };
  for (const stale of [
    machine,
    { ...host, connected: false },
    { ...host, threadAccess: undefined },
    { ...host, team: crypto.randomUUID() },
  ])
    await expect(cloudCreateThread({ fetch }, link, [stale], request)).rejects.toThrow();
  await expect(cloudCreateThread({ fetch }, link, [host], { ...request, cwd: '/tmp' })).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  expect(await cloudCreateThread({ fetch }, link, [host], request)).toBe(id);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    link.origin + '/api/remote/cloud/hosts/' + host.host + '/workspace/sessions',
    expect.objectContaining({ method: 'POST' }),
  );
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
    project: 'Empty',
    title: 'New thread',
    operationId: expect.any(String),
  });
});

it('rejects stale or unauthorized destinations and unsupported edits before sending anything', async () => {
  const fetch = vi.fn();
  for (const inventory of [
    [],
    [{ ...machine, connected: false }],
    [{ ...machine, team: crypto.randomUUID() }],
    [{ ...machine, threads: [] }],
    [{ ...machine, threadAccess: undefined }],
    [{ ...machine, threadAccess: 'edit' as const }],
  ])
    await expect(cloudThreadAction({ fetch }, link, inventory, target, 'delete')).rejects.toThrow();
  for (const action of [
    { title: 'test', pinned: true },
    { archived: true, worktree: 'remove' },
    { harness: { kind: 'pi' } },
    { cwd: '/tmp' },
  ])
    await expect(cloudThreadAction({ fetch }, link, [machine], target, action)).rejects.toThrow();
  await expect(
    cloudThreadAction({ fetch }, { ...link, id: target.host }, [machine], target, 'delete'),
  ).rejects.toThrow();
  await expect(
    cloudThreadAction({ fetch }, link, [machine], { ...target, thread: '../other' }, 'delete'),
  ).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it('confirms only the selected remote session, without a worktree option, and never retries a refused write', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(cloudThreadAction({ fetch }, link, [machine], target, 'delete')).rejects.toThrow();
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    link.origin + '/api/remote/workbench/' + target.host + '/api/threads/same',
    expect.objectContaining({
      method: 'DELETE',
      body: JSON.stringify({ confirm: 'same' }),
      credentials: 'include',
      redirect: 'error',
    }),
  );
});
