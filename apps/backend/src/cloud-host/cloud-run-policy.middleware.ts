import {
  BadRequestException,
  Injectable,
  NotFoundException,
  type MiddlewareConsumer,
  type NestMiddleware,
  RequestMethod,
} from '@nestjs/common';
import { workbenchRoute } from '@pi-kit/protocol';
import { RemoteTeamPolicySchema } from '@pi-kit/remote-protocol';
import type { NextFunction, Request, Response } from 'express';
import { AguiController } from '../agui/agui.controller';
import { ThreadsRepository } from '../db/threads.repository';
import { RunPolicyScope } from '../pi/run-policy';
import { CloudRefusal } from './cloud-refusal';
import { CloudRunPolicy } from './cloud-run-policy';
import { ConnectorKey } from './connector-key';

@Injectable()
export class CloudRunPolicyMiddleware implements NestMiddleware {
  static readonly RUN_PATH = '/api/copilotkit/agent/pi/run';
  static readonly ROUTES: Parameters<ReturnType<MiddlewareConsumer['apply']>['forRoutes']> = [
    AguiController,
    { path: 'rooms/*path', method: RequestMethod.ALL },
    { path: 'threads/*path', method: RequestMethod.ALL },
  ];

  constructor(
    private readonly key: ConnectorKey,
    private readonly policies: CloudRunPolicy,
    private readonly threads: ThreadsRepository,
  ) {}

  async use(request: Request, _response: Response, next: NextFunction): Promise<void> {
    const given = request.get(ConnectorKey.HEADER);
    delete request.headers[ConnectorKey.HEADER];
    const body: unknown = request.body;
    // The generic chat routes are available to viewers. Only Rooms may expose a room's internal threads.
    if (RunPolicyScope.relayed.getStore()) {
      const path = request.originalUrl.split('?')[0];
      const id = /^\/api\/(?:threads|copilotkit\/agent\/pi\/stop)\/([^/]+)/.exec(path)?.[1];
      const agent = /^\/api\/copilotkit\/agent\/(pi|pi-bg)\/(?:connect|run)$/.exec(path)?.[1];
      const thread = agent ? request.body?.threadId : id;
      if (typeof thread === 'string' && (await this.threads.isRoomThread(thread, agent === 'pi-bg')))
        throw new NotFoundException('Thread unavailable.');
    }
    if (
      request.method === 'GET' ||
      request.method === 'HEAD' ||
      !body ||
      typeof body !== 'object' ||
      !('piKitRemoteTeamPolicy' in body)
    ) {
      next();
      return;
    }
    const route = workbenchRoute(request.method, request.originalUrl);
    if (!route?.policy || !this.key.matches(given))
      throw CloudRefusal.forbidden(
        'host.run-policy-refused',
        'The enrolled Cloud connector must authorize the run policy.',
      );
    const { piKitRemoteTeamPolicy, ...message } = body;
    const policy = RemoteTeamPolicySchema.safeParse(piKitRemoteTeamPolicy);
    if (!policy.success) throw new BadRequestException('Invalid managed team policy.');
    request.body = message;
    this.policies.run(policy.data, next, route.room);
  }
}
