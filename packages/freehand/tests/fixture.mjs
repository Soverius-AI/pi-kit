import { mkdtemp, mkdir, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const model = { provider: 'offline', id: 'test', contextWindow: 8192 };
export const tool = (command, id = 'call-1', timeout_s = 8) => ({
  type: 'toolCall',
  id,
  name: 'bash',
  arguments: { command, timeout_s },
});
export const say = (text) => ({ type: 'text', text });

export async function session(t, ...script) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'freehand ü ')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, 'my project');
  await mkdir(cwd);
  const sessionDir = join(root, 'private');
  const path = join(sessionDir, 'transcript.json');
  const requests = [],
    events = [];
  const options = {
    cwd,
    sessionDir,
    retryDelayMs: 0,
    model,
    onEvent: (event) => events.push(event),
    bash: {
      exec: async () => {
        throw new Error('Unexpected shell call');
      },
    },
    runtime: {
      async *streamSimple(_model, context, { signal, onResponse }) {
        signal.throwIfAborted();
        requests.push(structuredClone(context));
        const input = script.shift();
        if (!input) throw new Error('Unexpected model request');
        const response = typeof input === 'function' ? await input(context) : input;
        if (response.error) {
          if (response.status) onResponse({ status: response.status, headers: response.headers ?? {} });
          if (response.delta) yield { type: 'text_delta', delta: response.delta };
          yield { type: 'error', error: { errorMessage: response.error, usage: response.usage } };
          return;
        }
        const content = Array.isArray(response) ? response : response.content;
        for (const part of content) if (part.type === 'text') yield { type: 'text_delta', delta: part.text };
        const reason = response.stopReason ?? (content.some((x) => x.type === 'toolCall') ? 'toolUse' : 'stop');
        yield {
          type: 'done',
          reason,
          message: {
            content,
            role: 'assistant',
            model: model.id,
            provider: model.provider,
            api: 'test',
            timestamp: Date.now(),
            stopReason: reason,
            rawStopReason: response.rawStopReason,
            usage: {
              input: response.inputTokens ?? 8,
              cacheRead: 2,
              cacheWrite: 1,
              output: 4,
              totalTokens: (response.inputTokens ?? 8) + 7,
              cost: { input: 0.01, output: 0.01, cacheRead: 0, cacheWrite: 0, total: 0.02 },
            },
          },
        };
      },
    },
  };
  return { options, requests, events, path, read: async () => JSON.parse(await readFile(path, 'utf8')).items };
}
