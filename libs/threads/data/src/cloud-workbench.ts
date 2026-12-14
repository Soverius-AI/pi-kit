import { ThreadActionSchema, ThreadSummarySchema, type ThreadSummary } from '@pi-kit/protocol';
import {
  CloudDirectorySchema,
  CloudTargetSchema,
  RemoteThreadIdSchema,
  RemoteWorkspaceSessionSchema,
  RemoteWorkspaceReceiptSchema,
  type CloudDirectory,
} from '@pi-kit/remote-protocol';
type CloudSession = { fetch(url: string, options: RequestInit): Promise<Response> };

/** A browser workbench uses its own same-origin account cookie. Never accept a relay URL from the directory. */
export async function browserDirectory(id: string) {
  const response = await fetch('/api/remote/cloud/directory', {
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
  });
  if (!response.ok) throw new Error('Cloud directory unavailable.');
  const directory = CloudDirectorySchema.parse(await response.json());
  return directory.some((machine) => machine.host === id) ? { origin: location.origin, id, directory } : null;
}

export async function cloudThreads(session: CloudSession, origin: string, host: string, archived = false) {
  const result = await session.fetch(
    origin + '/api/remote/workbench/' + host + '/api/threads' + (archived ? '?archived=1' : ''),
    {
      credentials: 'include',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    },
  );
  // Only transient failures may keep an already authorized preview. Drop it on revocation.
  if (result.status >= 500) throw new Error('Preview unavailable.');
  if (!result.ok) return [];
  return ThreadSummarySchema.array()
    .parse(await result.json())
    .filter((thread) => archived || !thread.archived);
}

const createTarget = CloudTargetSchema.omit({ thread: true }).extend({
  project: RemoteWorkspaceSessionSchema.shape.project,
  title: RemoteWorkspaceSessionSchema.shape.title,
});

/** Only the host can resolve an approved Cloud project to a directory. */
export async function cloudCreateThread(
  session: CloudSession,
  link: { origin: string; id: string | null },
  directory: CloudDirectory,
  destination: unknown,
): Promise<string> {
  const { team, host, project, title } = createTarget.parse(destination);
  const machine = directory.find((m) => m.team === team && m.host === host);
  if (host === link.id || !machine?.connected || !machine.threadAccess || !machine.projects?.includes(project))
    throw new Error('Project unavailable.');
  const response = await session.fetch(link.origin + '/api/remote/cloud/hosts/' + host + '/workspace/sessions', {
    method: 'POST',
    headers: { Origin: link.origin, 'Content-Type': 'application/json' },
    credentials: 'include',
    redirect: 'error',
    body: JSON.stringify({ project, title, operationId: crypto.randomUUID() }),
  });
  if (!response.ok) throw new Error('Thread creation rejected.');
  return RemoteWorkspaceReceiptSchema.parse(await response.json()).thread;
}

/** Desktop IPC and browser workbenches use the same validated, single-thread operation. */
export async function cloudThreadAction(
  session: CloudSession,
  link: { origin: string; id: string | null },
  directory: CloudDirectory,
  destination: unknown,
  command: unknown,
): Promise<ThreadSummary | null> {
  const { team, host, thread } = CloudTargetSchema.required().parse(destination);
  const action = ThreadActionSchema.parse(command);
  // Only desktop has an excluded local machine. Every machine is remote to a browser.
  const machine = directory.find((m) => m.team === team && m.host === host);
  if (
    host === link.id ||
    !machine?.connected ||
    !machine.threadAccess ||
    (action === 'delete' && machine.threadAccess !== 'manage') ||
    !machine.threads.some((t) => t.id === thread)
  )
    throw new Error('Thread unavailable.');

  const copy = action === 'fork' || action === 'clone';
  const url = link.origin + '/api/remote/workbench/' + host + '/api/threads/' + thread + (copy ? '/' + action : '');
  const response = await session.fetch(url, {
    method: copy ? 'POST' : action === 'delete' ? 'DELETE' : 'PATCH',
    headers: { Origin: link.origin, 'Content-Type': 'application/json' },
    credentials: 'include',
    redirect: 'error',
    body: JSON.stringify(action === 'delete' ? { confirm: thread } : copy ? {} : action),
  });
  if (!response.ok) throw new Error('Thread change rejected.');
  if (action === 'delete') return null;
  const result = ThreadSummarySchema.parse(await response.json());
  RemoteThreadIdSchema.parse(result.id);
  if (copy ? result.id === thread : result.id !== thread) throw new Error('Unexpected thread.');
  return result;
}
