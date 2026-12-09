import {
  BadRequestException,
  Injectable,
  type MiddlewareConsumer,
  type NestMiddleware,
  RequestMethod,
} from '@nestjs/common';
import { workbenchRoute } from '@pi-kit/protocol';
import { RemoteTeamPolicySchema } from '@pi-kit/remote-protocol';
import type { NextFunction, Request, Response } from 'express';
import { AguiController } from '../agui/agui.controller';
import { CloudRefusal } from './cloud-refusal';
import { CloudRunPolicy } from './cloud-run-policy';
import { ConnectorKey } from './connector-key';

@Injectable()
export class CloudRunPolicyMiddleware implements NestMiddleware {
  static readonly RUN_PATH = '/api/copilotkit/agent/pi/run';
  static readonly ROUTES: Parameters<ReturnType<MiddlewareConsumer['apply']>['forRoutes']> = [
    AguiController,
    { path: 'threads/:id/compact', method: RequestMethod.POST },
    { path: 'threads/:id/navigate', method: RequestMethod.POST },
  ];

  constructor(
    private readonly key: ConnectorKey,
    private readonly policies: CloudRunPolicy,
  ) {}

  use(request: Request, _response: Response, next: NextFunction): void {
    const given = request.get(ConnectorKey.HEADER);
    delete request.headers[ConnectorKey.HEADER];
    const body: unknown = request.body;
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
    if (!workbenchRoute(request.method, request.originalUrl)?.policy || !this.key.matches(given))
      throw CloudRefusal.forbidden(
        'host.run-policy-refused',
        'The enrolled Cloud connector must authorize the run policy.',
      );
    const { piKitRemoteTeamPolicy, ...message } = body;
    const policy = RemoteTeamPolicySchema.safeParse(piKitRemoteTeamPolicy);
    if (!policy.success) throw new BadRequestException('Invalid managed team policy.');
    request.body = message;
    this.policies.run(policy.data, next);
  }
}
