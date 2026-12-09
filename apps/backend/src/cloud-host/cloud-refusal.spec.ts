import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { CloudRefusal } from './cloud-refusal';

describe('CloudRefusal', () => {
  it.each([
    {
      refusal: CloudRefusal.badRequest('host.local-server-invalid', 'Enter a server address.'),
      type: BadRequestException,
      body: {
        statusCode: 400,
        message: 'Enter a server address.',
        error: 'Bad Request',
        code: 'host.local-server-invalid',
      },
    },
    {
      refusal: CloudRefusal.forbidden('host.run-policy-refused', 'The connector must authorize the run policy.'),
      type: ForbiddenException,
      body: {
        statusCode: 403,
        message: 'The connector must authorize the run policy.',
        error: 'Forbidden',
        code: 'host.run-policy-refused',
      },
    },
    {
      refusal: CloudRefusal.conflict('host.local-models-off', 'The team has turned local models off.'),
      type: ConflictException,
      body: {
        statusCode: 409,
        message: 'The team has turned local models off.',
        error: 'Conflict',
        code: 'host.local-models-off',
      },
    },
  ])('answers $body.statusCode with the usual body and its code', ({ refusal, type, body }) => {
    expect(refusal).toBeInstanceOf(type);
    expect(refusal.getStatus()).toBe(body.statusCode);
    expect(refusal.getResponse()).toEqual(body);
    expect(refusal.message).toBe(body.message);
    expect(CloudRefusal.codeOf(refusal)).toBe(body.code);
  });

  it('reads no code from an error that carries none or one it does not know', () => {
    expect(CloudRefusal.codeOf(new ConflictException('That provider name is taken.'))).toBeUndefined();
    expect(CloudRefusal.codeOf(new ConflictException({ message: 'Later.', code: 'host.later' }))).toBeUndefined();
    expect(CloudRefusal.codeOf(new Error('The team has turned local models off.'))).toBeUndefined();
    expect(CloudRefusal.codeOf('host.local-models-off')).toBeUndefined();
  });
});
