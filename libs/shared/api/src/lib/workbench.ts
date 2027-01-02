import { InjectionToken } from '@angular/core';
import type { BackendConnection } from './backend.service';
import { type WorkbenchSelection, InstanceIdSchema, peerBaseUrl, type ApiResult } from './typed-client';

/** The relay or connector could not open this route. Ordinary backend errors still belong to the requested resource. */
export function isUnavailableWorkbenchRoute({ error, response }: ApiResult<unknown>): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) return false;
  return (
    (response?.status === 404 && error.code === 'thread.workbench-route-unknown') ||
    (response?.status === 502 && error.code === 'host.workbench-failed')
  );
}

export interface WorkbenchContext {
  readonly entryId?: string;
  readonly ownerId?: string;
  readonly remote: boolean;
  readonly selection?: WorkbenchSelection;
}
let context: Readonly<WorkbenchContext> = Object.freeze({ remote: false });
let configured = false;
/** Set exactly once before bootstrap. Switching execution owners creates a new document/workbench, never mutates a live connector. */
export function configureWorkbench(value: WorkbenchContext): void {
  if (configured) throw new Error('A live workbench cannot change execution owner.');
  configured = true;
  context = Object.freeze({
    ...value,
    ...(value.selection ? { selection: Object.freeze({ ...value.selection }) } : {}),
  });
}
export const currentWorkbench = (): Readonly<WorkbenchContext> => context;
export const isLocalExecution = (): boolean => !context.remote;
export const WORKBENCH = new InjectionToken<Readonly<WorkbenchContext>>('WORKBENCH', {
  providedIn: 'root',
  factory: currentWorkbench,
});
export const ENTRY_CONNECTION = new InjectionToken<BackendConnection>('ENTRY_CONNECTION');
export function scopedBackendConnection(entry: BackendConnection, ownerId: string): BackendConnection {
  const target = InstanceIdSchema.parse(ownerId);
  return Object.freeze({
    mode: entry.mode,
    token: () => entry.token(),
    resume: () => entry.resume?.() ?? Promise.resolve(),
    url: async () => peerBaseUrl(await entry.url(), target),
  });
}
