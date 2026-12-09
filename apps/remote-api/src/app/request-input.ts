import type { CloudErrorCode } from '@pi-kit/remote-protocol';
import type { z } from 'zod';
import { CloudProblem } from './cloud-problem';

export class RequestInput {
  static parse<Value>(schema: z.ZodType<Value>, input: unknown, code: CloudErrorCode, problem?: string): Value {
    const result = schema.safeParse(input);
    if (!result.success) throw CloudProblem.badRequest(code, problem);
    return result.data;
  }
}
