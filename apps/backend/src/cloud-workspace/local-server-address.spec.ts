import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { CloudRefusal } from '../cloud-host/cloud-refusal';
import { LocalServerAddress } from './local-server-address';

describe('LocalServerAddress', () => {
  it.each([
    ['http://127.0.0.1:8080', 'http://127.0.0.1:8080/v1'],
    ['localhost:11434', 'http://localhost:11434/v1'],
    ['http://[::1]:9000/v1/', 'http://[::1]:9000/v1'],
    ['https://10.1.2.3/openai/v1', 'https://10.1.2.3/openai/v1'],
    ['http://172.20.0.4:8080', 'http://172.20.0.4:8080/v1'],
    ['http://192.168.1.20:8000/v1?key=1#top', 'http://192.168.1.20:8000/v1'],
    ['http://169.254.3.4:8080', 'http://169.254.3.4:8080/v1'],
    ['http://[fe80::1]:8080', 'http://[fe80::1]:8080/v1'],
    ['http://[fd00::12]:8080', 'http://[fd00::12]:8080/v1'],
    ['http://studio.local:1234', 'http://studio.local:1234/v1'],
    ['ollama:11434', 'http://ollama:11434/v1'],
    ['http://2130706433:8080', 'http://127.0.0.1:8080/v1'],
  ])('accepts %s as %s', (input, baseUrl) => {
    expect(LocalServerAddress.accept(input)).toBe(baseUrl);
  });

  it.each([
    'https://api.openai.com/v1',
    'http://8.8.8.8:8080',
    'http://10.example.com',
    'http://192.168.1.20.example.com:8000',
    'http://studio.local.example.com',
    'http://172.32.0.1:8080',
    'http://[2001:db8::1]:8080',
    'http://169.254.169.254.nip.io',
  ])('refuses %s because it is not on the computer or its local network', (input) => {
    expect(() => LocalServerAddress.accept(input)).toThrow(LocalServerAddress.NOT_LOCAL);
  });

  it.each(['http://user:secret@127.0.0.1:8080', 'http://user@localhost:8080', 'http://:secret@studio.local'])(
    'refuses %s because it carries credentials',
    (input) => {
      expect(() => LocalServerAddress.accept(input)).toThrow(LocalServerAddress.CREDENTIALS);
    },
  );

  it.each(['ftp://127.0.0.1/models', 'file:///etc/passwd', 'gopher://localhost:70'])(
    'refuses %s because it is not http or https',
    (input) => {
      expect(() => LocalServerAddress.accept(input)).toThrow('The address must start with http:// or https://.');
    },
  );

  it.each(['http://', 'http://exa mple', '   '])('refuses %j because it is not an address', (input) => {
    expect(() => LocalServerAddress.accept(input)).toThrow(BadRequestException);
    expect(() => LocalServerAddress.accept(input)).toThrow(LocalServerAddress.INVALID);
  });

  it.each([
    ['https://api.openai.com/v1', 400, LocalServerAddress.NOT_LOCAL, 'host.local-server-not-local'],
    ['http://user:secret@127.0.0.1:8080', 400, LocalServerAddress.CREDENTIALS, 'host.local-server-credentials'],
    ['http://', 400, LocalServerAddress.INVALID, 'host.local-server-invalid'],
    ['ftp://127.0.0.1/models', 400, 'The address must start with http:// or https://.', undefined],
  ])('refuses %s with %i, its sentence and the code %s', (input, statusCode, message, code) => {
    let refusal: unknown;
    try {
      LocalServerAddress.accept(input);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(BadRequestException);
    expect((refusal as BadRequestException).getResponse()).toEqual({
      statusCode,
      message,
      error: 'Bad Request',
      ...(code ? { code } : {}),
    });
    expect(CloudRefusal.codeOf(refusal)).toBe(code);
  });
});
