import { CreateRoomSchema, RoomIdSchema } from './rooms';

const read = { room: true, readOnly: true, run: false, policy: false } as const;
const write = { room: true, readOnly: false, run: false, policy: false } as const;
const prompt = { ...write, policy: true } as const;
const creation = CreateRoomSchema.refine((value) => !value.projectFolder && !value.repository && !value.baseCommit);

/**
 * A workbench grant covers one computer. Never expose peer proxies, arbitrary host
 * folders, A2A administration or messaging credentials through the room UI.
 * Both the relay and connector check this list, after the normal @Remote check.
 */
export function cloudRoomRoute(method: string, path: string, body: unknown) {
  if (path === '/api/rooms') {
    if (method === 'GET') return read;
    if (method === 'POST' && creation.safeParse(body).success) return write;
    return;
  }
  if (method === 'GET' && ['/api/rooms/directory', '/api/rooms/start', '/api/rooms/playbooks'].includes(path))
    return read;
  const [, , , room, ...parts] = path.split('/');
  if (!RoomIdSchema.safeParse(room).success) return;
  const action = parts.join('/');
  if (
    method === 'GET' &&
    ['', 'events', 'runs', 'protection', 'playbook', 'assistant', 'assistant/file'].includes(action)
  )
    return read;
  if (action === 'permissions') return method === 'GET' ? read : method === 'PUT' ? prompt : undefined;
  if (method === 'POST' && action === 'permissions/preview') return prompt;
  if (method === 'PATCH' && !action) return prompt;
  if (method === 'PUT' && ['assistant/memory', 'assistant/policy'].includes(action)) return write;
  if (
    method === 'PATCH' &&
    parts.length === 3 &&
    parts[0] === 'assistant' &&
    parts[1] === 'commitments' &&
    RoomIdSchema.safeParse(parts[2]).success
  )
    return write;
  if (method !== 'POST') return;
  if (action === 'assistant/commitments') return write;
  if (['archive', 'messages', 'lead/answer', 'playbook/try'].includes(action)) return prompt;
  if (/^playbook\/triggers\/[A-Za-z0-9_-]+$/.test(action)) return prompt;
  if (parts.length === 2 && parts[0] === 'actions' && RoomIdSchema.safeParse(parts[1]).success) return prompt;
  if (parts.length !== 3) return;
  if (parts[0] === 'assistant' && parts[1] === 'work' && RoomIdSchema.safeParse(parts[2]).success) return prompt;
  if (parts[0] !== 'tasks' || !RoomIdSchema.safeParse(parts[1]).success) return;
  if (parts[2] === 'approve' && body && typeof body === 'object' && 'environmentId' in body) return;
  if (['approve', 'decline', 'stop', 'answer', 'integrate'].includes(parts[2])) return prompt;
  return undefined;
}
