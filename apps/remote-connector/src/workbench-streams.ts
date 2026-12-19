import { RoomListSchema, type RoomDirectoryEntry, workbenchRoute } from '@pi-kit/protocol';
import {
  RemoteTeamPolicySchema,
  WorkbenchCancelSchema,
  WorkbenchRequestSchema,
  WorkbenchRunSchema,
  type RemoteUsageFrame,
  type WorkbenchReply,
  type WorkbenchRequest,
} from '@pi-kit/remote-protocol';
import { z } from 'zod';
import type { BackendClient } from './backend-client';
import { ConnectorLog } from './connector-log';
import { WorkbenchUsage } from './workbench-usage';

const Request = WorkbenchRequestSchema.extend({ policy: RemoteTeamPolicySchema.optional() });

export class WorkbenchStreams {
  static readonly maxRequests = 24;
  static readonly chunkBytes = 24 * 1024;
  private static readonly Fields = z.record(z.string(), z.unknown());
  private static readonly contentTypes = new Set([
    'application/json',
    'application/x-ndjson',
    'text/event-stream',
    'text/plain',
  ]);
  private readonly requests = new Map<string, AbortController>();
  private readonly log = new ConnectorLog('workbench');

  constructor(
    private readonly backend: BackendClient,
    private readonly canControl: boolean,
    private readonly send: (frame: WorkbenchReply | RemoteUsageFrame) => Promise<void>,
  ) {}

  handle(message: unknown): boolean {
    const cancel = WorkbenchCancelSchema.safeParse(message);
    if (cancel.success) {
      this.requests.get(cancel.data.id)?.abort();
      return true;
    }
    const request = Request.safeParse(message);
    if (!request.success) return false;
    const { id } = request.data;
    if (this.requests.has(id)) {
      this.log.problem('A request repeated an id that is still in flight.');
      return true;
    }
    const route = workbenchRoute(request.data.method, request.data.path, request.data.body);
    if (
      !this.backend.enrolled ||
      !route ||
      (!route.readOnly && !this.canControl) ||
      (route.policy && !request.data.policy) ||
      this.requests.size >= WorkbenchStreams.maxRequests
    ) {
      void this.send({ type: 'workbenchEnd', id, failed: true }).catch(() => undefined);
      return true;
    }
    const controller = new AbortController();
    this.requests.set(id, controller);
    void this.forward(request.data, route, controller.signal).finally(() => this.requests.delete(id));
    return true;
  }

  close(): void {
    for (const controller of this.requests.values()) controller.abort();
  }

  // The desktop directory also queries paired machines. Only this connector's
  // enrolled host is authorized, even when the backend predates Cloud Rooms.
  private async roomDirectory(signal: AbortSignal): Promise<Response> {
    const response = await this.backend.forward('GET', '/api/rooms', undefined, false, signal);
    if (!response.ok) return response;
    const rooms = RoomListSchema.parse(await response.json());
    const lastSeenAt = Date.now();
    return Response.json(
      rooms.map((room): RoomDirectoryEntry => ({
        room,
        hostName: '',
        local: true,
        hostReachable: true,
        lastSeenAt,
      })),
    );
  }

  private async forward(
    request: WorkbenchRequest & { policy?: z.infer<typeof RemoteTeamPolicySchema> },
    route: { run: boolean; policy: boolean },
    signal: AbortSignal,
  ) {
    const { id, path, method } = request;
    let measurement: WorkbenchUsage | undefined;
    try {
      let body = request.body;
      if (route.run) {
        const input = WorkbenchRunSchema.parse(body);
        if (!(await this.backend.threadExists(input.threadId, signal))) throw new Error('The thread is unavailable.');
        measurement = new WorkbenchUsage(input.threadId, input.runId);
        body = { ...input, piKitRemoteTeamPolicy: request.policy };
      } else if (route.policy) {
        body = { ...WorkbenchStreams.Fields.parse(body ?? {}), piKitRemoteTeamPolicy: request.policy };
      }
      const response =
        path.split('?')[0] === '/api/rooms/directory'
          ? await this.roomDirectory(signal)
          : await this.backend.forward(method, path, body, route.policy, signal);
      const type = response.headers.get('content-type')?.split(';')[0] ?? 'application/json';
      if (!WorkbenchStreams.contentTypes.has(type)) {
        await response.body?.cancel();
        throw new Error('Unsupported workbench response.');
      }
      await this.send({
        type: 'workbenchHeaders',
        id,
        status: response.status,
        contentType: type as Extract<WorkbenchReply, { type: 'workbenchHeaders' }>['contentType'],
      });
      if (response.body) {
        const reader = response.body.getReader();
        try {
          while (!signal.aborted) {
            const { done, value } = await reader.read();
            if (done) break;
            measurement?.append(value);
            for (let offset = 0; offset < value.length && !signal.aborted; offset += WorkbenchStreams.chunkBytes) {
              await this.send({
                type: 'workbenchChunk',
                id,
                data: Buffer.from(value.subarray(offset, offset + WorkbenchStreams.chunkBytes)).toString('base64'),
              });
            }
          }
        } finally {
          await reader.cancel().catch(() => undefined);
        }
      }
      if (!signal.aborted) await this.send({ type: 'workbenchEnd', id });
    } catch (error) {
      if (!signal.aborted) {
        this.log.problem(error);
        await this.send({ type: 'workbenchEnd', id, failed: true }).catch(() => undefined);
      }
    } finally {
      const report = measurement?.report();
      if (report) await this.send(report).catch((error: unknown) => this.log.problem(error));
    }
  }
}
