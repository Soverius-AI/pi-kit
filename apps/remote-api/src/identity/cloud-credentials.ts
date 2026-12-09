import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

export type CloudCredentials = { authorization?: string; cookies?: string; origin?: string };

export const CloudAuthorization = createParamDecorator(
  (_data: unknown, context: ExecutionContext): CloudCredentials => {
    const { authorization, cookie: cookies, origin } = context.switchToHttp().getRequest<Request>().headers;
    return { authorization, cookies, origin };
  },
);
