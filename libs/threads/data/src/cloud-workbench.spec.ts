import { expect, it, vi } from 'vitest';
import { cloudThreadAction } from './cloud-workbench';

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
