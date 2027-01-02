import 'reflect-metadata';
import { Body, Controller, Post } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { configureJsonBody } from './http-body';

@Controller('api/copilotkit/agent/pi')
class ChatBodyController {
  @Post('run')
  run(@Body() body: { messages: { content: string }[] }): { length: number } {
    return { length: body.messages[0].content.length };
  }
}

async function post(body: string) {
  const module = await Test.createTestingModule({ controllers: [ChatBodyController] }).compile();
  const app = module.createNestApplication<NestExpressApplication>({ logger: false });
  onTestFinished(() => app.close());
  configureJsonBody(app);
  await app.listen(0, '127.0.0.1');
  return fetch(`${await app.getUrl()}/api/copilotkit/agent/pi/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
}

describe('chat JSON request bodies', () => {
  it('accepts a 24 MiB message in an existing thread', async () => {
    const length = 24 * 1024 * 1024;
    const response = await post(
      JSON.stringify({ threadId: 'existing-thread', messages: [{ role: 'user', content: 'x'.repeat(length) }] }),
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ length });
  });

  it('still rejects malformed JSON', async () => {
    expect((await post('{"messages":')).status).toBe(400);
  });
});
