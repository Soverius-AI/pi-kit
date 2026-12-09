import {
  ConflictException,
  ForbiddenException,
  HttpException,
  type ArgumentsHost,
  type HttpServer,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { CloudProblem } from './cloud-problem';
import { CloudProblemFilter } from './cloud-problem.filter';

class Response {
  readonly reply = vi.fn();
  readonly filter = new CloudProblemFilter({
    reply: this.reply,
    isHeadersSent: () => false,
    end: vi.fn(),
  } as unknown as HttpServer);

  send(problem: HttpException): unknown {
    this.filter.catch(problem, { getArgByIndex: () => ({}) } as unknown as ArgumentsHost);
    return this.reply.mock.calls[0]?.slice(1);
  }
}

describe('CloudProblem', () => {
  it('throws the same exception a service threw before, with the same sentence', () => {
    expect(CloudProblem.conflict('team.changed', 'The team changed.')).toEqual(
      new ConflictException('The team changed.'),
    );
    expect(CloudProblem.forbidden('team.owner-required')).toEqual(new ForbiddenException());
    expect(CloudProblem.tooManyRequests('invitation.rate-limited', 'Wait.')).toEqual(new HttpException('Wait.', 429));
  });

  it('adds the stable code to the response body and keeps the status and the sentence', () => {
    expect(new Response().send(CloudProblem.conflict('team.changed', 'The team changed.'))).toEqual([
      { message: 'The team changed.', error: 'Conflict', statusCode: 409, code: 'team.changed' },
      409,
    ]);
    expect(new Response().send(CloudProblem.forbidden('team.owner-required'))).toEqual([
      { message: 'Forbidden', statusCode: 403, code: 'team.owner-required' },
      403,
    ]);
    expect(new Response().send(CloudProblem.tooManyRequests('invitation.rate-limited', 'Wait.'))).toEqual([
      { statusCode: 429, message: 'Wait.', code: 'invitation.rate-limited' },
      429,
    ]);
  });

  it('leaves an exception without a code as it is', () => {
    expect(new Response().send(new ConflictException('Plain.'))).toEqual([
      { message: 'Plain.', error: 'Conflict', statusCode: 409 },
      409,
    ]);
  });
});
