import { REPLAY_CURSOR_METADATA } from './replay';
import { cloudRoomRoute } from './cloud-rooms';
import { isRemoteApiPath, isReviewedRemoteApi } from './remote-api';
import { ForkThreadSchema, PatchThreadSchema } from './threads';

const chat = /^\/api\/copilotkit\/agent\/(?:pi\/(?:connect|run|stop\/[a-zA-Z0-9_-]+)|pi-bg\/connect)$/;
const chatRead =
  /^\/api\/(?:copilotkit\/info|instance|health|about|setup|settings|models|pi-keybindings|pi-settings(?:\/(?:values|models))?|project-folders|workspaces|resources|threads(?:\/events|\/[A-Za-z0-9_-]+(?:\/(?:agents|changes|commands|composer|context|entries\/[^/]+|feedback|outcome|protection|queue|review-comments|stats|tree|usage|worktree))?)?)$/;
// Workspace IDs are absolute folders. The changes route takes one encoded, project-relative file name.
// Keep encoded separators out of every static route and all writes.
function fileRead(path: string): boolean {
  const workspace = /^\/api\/workspaces\/([^/]+)\/(?:files|preview|tree|status|git|watch)$/.exec(path);
  const change = /^\/api\/threads\/[A-Za-z0-9_-]+\/changes\/([^/]+)$/.exec(path);
  const segment = workspace?.[1] ?? change?.[1];
  if (!segment) return false;
  const decoded = decodeURIComponent(segment);
  if (decoded.split(/[\\/]/).some((part) => part === '.' || part === '..')) return false;
  if (/%[0-9a-f]{2}/i.test(decoded)) return false;
  return !!workspace || !/^(?:[\\/]|[A-Za-z]:)/.test(decoded);
}

const chatWrite =
  /^\/api\/threads\/[A-Za-z0-9_-]+\/(?:clone|compact|compaction|complete|feedback|model|navigate|queue(?:\/(?:clear|merge|promote|remove))?|seen)$/;
const modelWrite = /^\/api\/threads\/[A-Za-z0-9_-]+\/(?:compact|navigate)$/;
const threadPath = /^\/api\/threads\/[A-Za-z0-9_-]+$/;
const threadMetadata = PatchThreadSchema.omit({ worktree: true });
const inPlaceFork = ForkThreadSchema.omit({ cwd: true });

/** The shared workbench's chat and replay API. The connector checks the same routes before calling loopback; `policy` marks the calls that ask a model and so carry the run policy. */
export function workbenchRoute(
  method: string,
  address: string,
  body?: unknown,
): { readOnly: boolean; run: boolean; policy: boolean; room?: true } | undefined {
  const path = address.split('?')[0];
  if (
    !isRemoteApiPath(path) ||
    !isReviewedRemoteApi(path, method) ||
    /[\\ \u007f]|[^\u0020-\uffff]/.test(path) ||
    address.includes('#')
  )
    return;
  if (method === 'GET' && fileRead(path)) return { readOnly: true, run: false, policy: false };
  if (path.includes('%')) return;
  if (path === '/api/rooms' || path.startsWith('/api/rooms/')) return cloudRoomRoute(method, path, body);
  if (method === 'GET' && chatRead.test(path)) return { readOnly: true, run: false, policy: false };
  if (method === 'POST' && chat.test(path)) {
    const run = path.endsWith('/run');
    return { readOnly: path.endsWith('/connect'), run, policy: run };
  }
  // Session history only. Query parameters could request removal of the working directory.
  if (
    method === 'DELETE' &&
    threadPath.test(address) &&
    body &&
    typeof body === 'object' &&
    Object.keys(body).length === 1 &&
    'confirm' in body &&
    body.confirm === path.split('/').at(-1)
  )
    return { readOnly: false, run: false, policy: false };
  if (method === 'PATCH' && threadPath.test(path) && threadMetadata.safeParse(body).success)
    return { readOnly: false, run: false, policy: false };
  if (
    method === 'POST' &&
    path.endsWith('/fork') &&
    threadPath.test(path.slice(0, -5)) &&
    inPlaceFork.safeParse(body).success
  )
    return { readOnly: false, run: false, policy: false };
  if (chatWrite.test(path)) return { readOnly: false, run: false, policy: method === 'POST' && modelWrite.test(path) };
  return undefined;
}

// Workbench frames carry a JSON body, never arbitrary browser headers. Pass a bounded cursor only on
// connect, leaving older connectors able to ignore the extra field and send a full hydration snapshot.
export const WORKBENCH_CONNECT = '/api/copilotkit/agent/pi/connect';
export function workbenchCursor(value: unknown) {
  return typeof value === 'string' && /^[a-f0-9-]{36}:\d{1,16}$/i.test(value) ? value : undefined;
}
export function workbenchBody(path: string, body: unknown, header?: string) {
  const cursor = workbenchCursor(header);
  if (path !== WORKBENCH_CONNECT || !cursor || !body || typeof body !== 'object' || Array.isArray(body)) return body;
  return { ...body, [REPLAY_CURSOR_METADATA]: cursor };
}
