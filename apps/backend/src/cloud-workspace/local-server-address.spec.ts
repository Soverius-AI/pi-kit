import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { CloudRefusal } from '../cloud-host/cloud-refusal';
import { LocalServerAddress } from './local-server-address';

describe('LocalServerAddress', () => {
  it.each([
    ['localhost:11434', 'http://localhost:11434/v1'],
    ['http://[::1]:9000/v1/', 'http://[::1]:9000/v1'],
    ['https://10.1.2.3/openai/v1', 'https://10.1.2.3/openai/v1'],
    ['http://172.20.0.4:8080', 'http://172.20.0.4:8080/v1'],
    ['http://192.168.1.20:8000/v1?key=1#top', 'http://192.168.1.20:8000/v1'],
    ['http://2130706433:8080', 'http://127.0.0.1:8080/v1'],
  ])('accepts %s as %s', (input, baseUrl) => {
    expect(LocalServerAddress.accept(input)).toBe(baseUrl);
  });

  describe.each([
    {
      code: 'host.local-server-not-local',
      message: LocalServerAddress.NOT_LOCAL,
      inputs: [
        'https://api.openai.com/v1',
        'http://8.8.8.8:8080',
        'http://192.168.1.20.example.com:8000',
        'http://169.254.169.254.nip.io',
      ],
    },
    {
      code: 'host.local-server-credentials',
      message: LocalServerAddress.CREDENTIALS,
      inputs: ['http://user:secret@127.0.0.1:8080', 'http://user@localhost:8080', 'http://:secret@studio.local'],
    },
    {
      code: 'host.local-server-invalid',
      message: LocalServerAddress.INVALID,
      inputs: ['http://exa mple', '   '],
    },
    {
      code: undefined,
      message: 'The address must start with http:// or https://.',
      inputs: ['ftp://127.0.0.1/models', 'file:///etc/passwd'],
    },
  ])('$message', ({ code, message, inputs }) => {
    it.each(inputs)('refuses %j', (input) => {
      let refusal: unknown;
      try {
        LocalServerAddress.accept(input);
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toBeInstanceOf(BadRequestException);
      expect((refusal as BadRequestException).getResponse()).toEqual({
        statusCode: 400,
        message,
        error: 'Bad Request',
        ...(code ? { code } : {}),
      });
      expect(CloudRefusal.codeOf(refusal)).toBe(code);
    });
  });
});
