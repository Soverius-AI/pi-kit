import { z } from 'zod';
import type { PeerManager } from '../generated/types.gen';
import { peersProjects, workspacesWorkspaces } from '../generated/sdk.gen';
import { createClient, type Client } from '../generated/client';

export type TypedClient = Client;
export type BackendFetch = (path: string, init?: RequestInit) => Promise<Response>;

// The generated client builds Requests before the desktop port is known. Only
// the path/query are forwarded; BackendService owns the real origin and token.
const PLACEHOLDER_ORIGIN = 'http://backend.pi-kit.invalid';

export function createTypedClient(backend: BackendFetch): TypedClient {
  return createClient({
    baseUrl: PLACEHOLDER_ORIGIN,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      return backend(`${url.pathname}${url.search}`, {
        method: request.method,
        headers: request.headers,
        body: request.body === null ? undefined : await request.arrayBuffer(),
        signal: request.signal,
      });
    },
  });
}

export type ApiResult<Data> = { data?: Data; error?: unknown; response?: Response };

export function problemText(error: unknown, response?: Response): string {
  if (error instanceof Error) return error.message;
  const message =
    typeof error === 'object' && error !== null
      ? (error as { message?: unknown }).message
      : typeof error === 'string'
        ? error
        : undefined;
  const text = [message]
    .flat()
    .filter((part) => typeof part === 'string' && part !== '')
    .join(', ');
  return text || (response ? `${response.status} ${response.statusText}` : 'The backend could not be reached.');
}

/** Keep stream decoding and cancellation identical in desktop and terminal clients. */
export async function* readNdjson<T = unknown>(request: Promise<{ response?: Response; error?: unknown }>) {
  const result = await request;
  const res = result.response;
  if (!res?.ok) throw new Error(problemText(result.error, res));
  if (!res.body) throw new Error('The backend returned an empty stream.');
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value) buffer += value;
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) yield JSON.parse(line) as T;
        newline = buffer.indexOf('\n');
      }
      if (done) {
        if (buffer.trim()) yield JSON.parse(buffer) as T;
        return;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Preserve the backend's Problem message, including transport/network errors. */
export async function unwrap<Data>(call: Promise<ApiResult<Data>>): Promise<Data> {
  const result = await call;
  if (result.error !== undefined || !result.response?.ok) throw new Error(problemText(result.error, result.response));
  return (result.response.status === 204 ? undefined : result.data) as Data;
}

export const InstanceIdSchema = z.uuid();

export const WorkbenchSelectionSchema = z
  .object({
    instanceId: InstanceIdSchema,
    cwd: z.string().min(1).max(4096).optional(),
    threadId: z.string().min(1).max(512).optional(),
  })
  .strict();
export type WorkbenchSelection = z.infer<typeof WorkbenchSelectionSchema>;
export function readWorkbenchFragment(hash: string): WorkbenchSelection | undefined {
  try {
    const value = new URLSearchParams(hash.slice(1)).get('workbench');
    return value ? WorkbenchSelectionSchema.parse(JSON.parse(value)) : undefined;
  } catch {
    return undefined;
  }
}
export function workbenchFragment(value: WorkbenchSelection): string {
  return '#' + new URLSearchParams({ workbench: JSON.stringify(WorkbenchSelectionSchema.parse(value)) });
}

export interface Machine {
  instanceId: string;
  name: string;
  local: boolean;
}

/** Only the entry and its directly paired, active peers are selectable. */
export function availableMachines(manager: PeerManager): Machine[] {
  return [
    { instanceId: manager.self.instanceId, name: manager.self.name, local: true },
    ...manager.peers
      .filter((peer) => peer.state === 'active')
      .map((peer) => ({ instanceId: peer.peerId, name: peer.name, local: false })),
  ];
}

/** Resolve labels once at selection. Every subsequent request uses the captured UUID. */
export function selectMachine(machines: Machine[], query: string): Machine {
  const key = query.trim().toLowerCase();
  const byId = machines.find((m) => m.instanceId.toLowerCase() === key);
  if (byId) return byId;
  const matches = machines.filter((m) => (key === 'local' ? m.local : m.name.toLowerCase() === key));
  if (matches.length > 1) throw new Error('Ambiguous machine name. Use an instance ID from pi-kit peers.');
  if (!matches.length) throw new Error('Unknown machine. Use local or an active instance from pi-kit peers.');
  return matches[0];
}

export function peerBaseUrl(entry: string, instanceId: string): string {
  return entry.replace(/\/$/, '') + '/api/instances/' + InstanceIdSchema.parse(instanceId) + '/proxy';
}

export function checkOwner(instanceId: string, resources: readonly { instanceId?: string }[]): void {
  if (resources.some((resource) => resource.instanceId && resource.instanceId !== instanceId))
    throw new Error('Resource owner mismatch.');
}

/** Always discover projects through the entry, even while working on a peer. */
export async function machineProjects(
  machine: Machine,
  entry: { client: Client } | { baseUrl: string; auth: string; signal: AbortSignal },
) {
  const projects = machine.local
    ? await unwrap(workspacesWorkspaces(entry))
    : await unwrap(peersProjects({ ...entry, path: { peerId: machine.instanceId } }));
  checkOwner(machine.instanceId, projects);
  return projects;
}
