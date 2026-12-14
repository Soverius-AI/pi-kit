import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

writeFileSync('args.json', JSON.stringify(process.argv.slice(2)));
let sessionId;
const write = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
const reply = (id, result) => write({ id, result });
const update = (sessionUpdate, data) =>
  write({ method: 'session/update', params: { sessionId, update: { sessionUpdate, ...data } } });
const text = (value) => update('agent_message_chunk', { content: { type: 'text', text: value } });
const modes = {
  currentModeId: 'native-default',
  availableModes: [
    { id: 'native-default', name: 'Default' },
    { id: 'native-review', name: 'Review' },
  ],
};
const configOptions = [
  {
    type: 'select',
    id: 'effort.native',
    name: 'Effort',
    category: 'thought_level',
    currentValue: 'low',
    options: [
      { name: 'Low', value: 'low' },
      { name: 'High', value: 'high-v2' },
    ],
  },
  {
    type: 'select',
    id: 'model',
    name: 'Model',
    category: 'model',
    currentValue: 'provider/first',
    options: [
      { name: 'First', value: 'provider/first' },
      { name: 'Second', value: 'provider/second' },
    ],
  },
];
let prompt;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  appendFileSync('wire.log', line + '\n');
  if ((method === 'session/cancel' || result?.outcome?.outcome === 'cancelled') && existsSync('slow-cancel'))
    await new Promise((resolve) => setTimeout(resolve, 200));
  switch (method) {
    case 'initialize':
      reply(id, {
        protocolVersion: params.protocolVersion,
        agentCapabilities: existsSync('no-load')
          ? {}
          : existsSync('resume')
            ? { sessionCapabilities: { resume: {} } }
            : { loadSession: true },
      });
      break;
    case 'session/new':
      sessionId = 'server-private-id-' + randomUUID();
      reply(id, { sessionId, configOptions, modes });
      break;
    case 'session/load':
    case 'session/resume':
      if (existsSync('pause-restore')) break;
      sessionId = params.sessionId;
      text('duplicate from history');
      reply(id, { configOptions });
      break;
    case 'session/set_mode':
      modes.currentModeId = params.modeId;
      reply(id, {});
      break;
    case 'session/set_config_option':
      configOptions.find((o) => o.id === params.configId).currentValue = params.value;
      reply(id, { configOptions });
      break;
    case 'session/prompt': {
      prompt = id;
      const message = params.prompt[0].text;
      if (existsSync('reject-next-prompt')) {
        unlinkSync('reject-next-prompt');
        reply(id, { stopReason: 'refusal' });
        break;
      }
      if (message === 'die') process.exit(1);
      if (message === 'block') break;
      if (message.split('\nNew user message\n').at(-1) === 'check') {
        const toolCallId = randomUUID();
        update('tool_call', { toolCallId, title: 'Run checks', kind: 'execute', status: 'in_progress' });
        update('tool_call_update', {
          toolCallId,
          status: 'completed',
          content: [{ type: 'content', content: { type: 'text', text: 'test-ok' } }],
        });
        text('done');
        reply(id, { stopReason: 'end_turn' });
        break;
      }
      if (message !== 'ask') {
        text('answer ' + message);
        reply(id, { stopReason: 'end_turn' });
        break;
      }
      text('first');
      update('agent_thought_chunk', { content: { type: 'text', text: 'thinking' } });
      text('second');
      const toolCall = {
        toolCallId: 'native-tool',
        title: 'Edit file',
        kind: 'edit',
        status: 'pending',
        rawInput: { path: 'a.ts' },
      };
      update('tool_call', toolCall);
      update('tool_call_update', {
        toolCallId: 'native-tool',
        status: 'in_progress',
        content: [{ type: 'diff', path: 'a.ts', oldText: 'old', newText: 'new' }],
      });
      write({
        id: 900,
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall,
          options: [
            { name: 'Once', kind: 'allow_once', optionId: 'ok:17' },
            { name: 'Once', kind: 'reject_once', optionId: 'deny:8' },
          ],
        },
      });
      break;
    }
    case 'session/cancel':
      if (existsSync('ignore-cancel')) break;
      if (prompt !== undefined) reply(prompt, { stopReason: 'cancelled' });
      break;
    default:
      if (id !== 900) break;
      if (result?.outcome?.outcome === 'cancelled') {
        reply(prompt, { stopReason: 'cancelled' });
        prompt = undefined;
        break;
      }
      if (!result?.outcome?.optionId) break;
      update('tool_call_update', {
        toolCallId: 'native-tool',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: result.outcome.optionId } }],
      });
      text('done');
      reply(prompt, { stopReason: 'end_turn' });
  }
}
