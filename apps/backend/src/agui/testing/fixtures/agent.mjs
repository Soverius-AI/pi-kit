import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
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
// Reuse the effort option as a mode, from the "start" or once a "model" is selected.
const effortAsMode = existsSync('effort-as-mode') ? readFileSync('effort-as-mode', 'utf8') : undefined;
if (effortAsMode === 'start') configOptions[0].category = 'mode';
// Offer the "High" effort only while the second model is selected.
const effortByModel = existsSync('effort-by-model');
const offered = () =>
  effortByModel && configOptions[1].currentValue !== 'provider/second'
    ? [{ ...configOptions[0], options: configOptions[0].options.slice(0, 1) }, configOptions[1]]
    : configOptions;
const v2 = existsSync('v2');
const availableCommands = [{ name: 'review', description: 'Review changes with subagents', input: { hint: 'scope' } }];
const settings = () =>
  v2
    ? {
        configOptions: offered().map(({ id, ...option }) => ({ ...option, configId: id })),
        availableCommands: availableCommands.map((command) => ({
          ...command,
          type: 'command',
          input: { ...command.input, type: 'text' },
        })),
      }
    : { configOptions: offered(), modes };
const child = (sessionId, sessionUpdate, data) =>
  write({ method: 'session/update', params: { sessionId, update: { sessionUpdate, ...data } } });
const state = (state, extra = {}) => update('state_update', { state, ...extra });
const content = (text) => ({ type: 'text', text });
function review() {
  update('subagent_update', {
    sessionId: 'a',
    title: 'Crash recovery',
    description: 'Check whether an interrupted session can reconnect without repeating work.',
    capabilities: { cancel: {} },
    state: { state: 'running' },
  });
  update('subagent_update', { sessionId: 'b', title: 'Windows compatibility', state: { state: 'running' } });
  update('session_message', {
    recipientSessionId: 'a',
    messageId: 'task',
    recipientMessageId: 'received',
    content: [content('Check the recovery tests.')],
  });
  child('a', 'session_message', {
    senderSessionId: sessionId,
    messageId: 'received',
    senderMessageId: 'task',
    content: [content('Check the recovery tests.')],
  });
  child('a', 'available_commands_update', { availableCommands: [] });
  child('a', 'tool_call_update', { toolCallId: 'read', title: 'Read session.ts', status: 'completed' });
  child('a', 'agent_message_chunk', { messageId: 'partial', content: content('Checking replay behavior') });
  update('session_message', {
    senderSessionId: 'b',
    recipientSessionId: sessionId,
    senderMessageId: 'sent-report',
    messageId: 'report',
    content: [content('Windows paths with spaces are covered.')],
  });
  child('b', 'session_message', {
    senderSessionId: 'b',
    recipientSessionId: sessionId,
    recipientMessageId: 'report',
    messageId: 'sent-report',
    content: [content('Windows paths with spaces are covered.')],
  });
  update('subagent_update', { sessionId: 'b', state: { state: 'idle', stopReason: 'end_turn' } });
  if (v2)
    update('agent_message', {
      messageId: 'reply',
      content: [content('I started both reviews. I’ll check the release notes while they run.')],
    });
  else text('I started both reviews.');
  write({
    id: 901,
    method: 'session/request_permission',
    params: {
      sessionId: 'a',
      ...(v2
        ? {
            title: 'Run recovery tests?',
            subject: { type: 'command', command: 'pnpm test recovery', cwd: process.cwd() },
          }
        : { toolCall: { toolCallId: 'run', title: 'Run recovery tests?' } }),
      options: [
        { name: 'Once', kind: 'allow_once', optionId: 'test' },
        { name: 'Once', kind: 'reject_once', optionId: 'no' },
      ],
    },
  });
}
/** With "reset-after-mode", give up a mode that was just set once the test removes that file. */
function resetOnRemoval(reset) {
  if (!existsSync('reset-after-mode')) return;
  const timer = setInterval(() => {
    if (existsSync('reset-after-mode')) return;
    clearInterval(timer);
    reset();
  }, 5).unref();
}
let prompt;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  appendFileSync('wire.log', line + '\n');
  if ((method === 'session/cancel' || result?.outcome?.outcome === 'cancelled') && existsSync('slow-cancel'))
    await new Promise((resolve) => setTimeout(resolve, 200));
  switch (method) {
    case 'initialize':
      if (v2) {
        reply(id, { protocolVersion: 2, capabilities: {}, info: { name: 'fixture', version: '1' } });
        break;
      }
      if (existsSync('strict-v1') && params.protocolVersion !== 1) {
        write({ id, error: { code: -32602, message: 'Only v1' } });
        break;
      }
      reply(id, {
        protocolVersion: 1,
        agentCapabilities: existsSync('no-load')
          ? {}
          : existsSync('resume')
            ? { sessionCapabilities: { resume: {}, options: {} } }
            : { loadSession: true },
      });
      break;
    case 'session/new':
      sessionId = 'server-private-id-' + randomUUID();
      if (!v2) update('available_commands_update', { availableCommands });
      reply(id, { sessionId, ...settings() });
      break;
    case 'session/load':
    case 'session/resume':
      if (existsSync('pause-restore')) break;
      sessionId = params.sessionId;
      if (v2) {
        state('idle', { stopReason: 'end_turn' });
        reply(id, settings());
        break;
      }
      text('duplicate from history');
      // With "restore-review", come back in the mode the session was left in. A new session starts on the default.
      if (existsSync('restore-review')) {
        modes.currentModeId = 'native-review';
        reply(id, { configOptions, modes });
        break;
      }
      reply(id, { configOptions });
      break;
    case 'session/set_mode':
      modes.currentModeId = params.modeId;
      if (existsSync('reset-before-reply')) {
        update('current_mode_update', { currentModeId: modes.currentModeId });
        modes.currentModeId = 'native-default';
        update('current_mode_update', { currentModeId: modes.currentModeId });
      }
      reply(id, {});
      resetOnRemoval(() => {
        modes.currentModeId = 'native-default';
        update('current_mode_update', { currentModeId: modes.currentModeId });
      });
      break;
    case 'session/set_config_option':
      if (!existsSync('ignore-mode-change'))
        configOptions.find((o) => o.id === params.configId).currentValue = params.value;
      if (effortAsMode === params.configId) configOptions[0].category = 'mode';
      reply(id, settings());
      if (params.configId === 'effort.native')
        resetOnRemoval(() => {
          configOptions[0].currentValue = 'low';
          update('config_option_update', { configOptions: settings().configOptions });
        });
      break;
    case 'session/prompt': {
      prompt = id;
      const message = params.prompt[0].text;
      if (v2) {
        if (message === 'reject') {
          write({ id, error: { code: -32602, message: 'Rejected prompt' } });
          break;
        }
        const messageId = randomUUID();
        reply(id, { messageId });
        update('user_message', { messageId, content: params.prompt });
        state('idle', { stopReason: 'end_turn' });
        state('running');
        if (message === 'block') break;
        if (message === 'fail') {
          state('idle', { stopReason: 'error', error: { code: -32603, message: 'Failure after insertion' } });
          break;
        }
        if (message === 'background') {
          update('terminal_update', { terminalId: 'term', command: 'pnpm watch', capabilities: { cancel: {} } });
          update('tool_call_update', {
            toolCallId: 'watch',
            title: 'Watch',
            status: 'in_progress',
            content: [{ type: 'terminal', terminalId: 'term' }],
          });
          update('tool_call_update', { toolCallId: 'tool', title: 'Build', status: 'in_progress' });
          state('idle', {
            stopReason: 'end_turn',
            background: [
              { type: 'terminal', terminalId: 'term' },
              { type: 'tool_call', toolCallId: 'tool' },
            ],
          });
          update('terminal_output_chunk', { terminalId: 'term', data: Buffer.from('watching').toString('base64') });
          break;
        }
        if (message === 'launch') {
          update('agent_message', { messageId: 'launch', content: [content('Both running')] });
          state('idle', { stopReason: 'end_turn' });
          for (const report of ['First report', 'Second report']) {
            state('running');
            update('agent_message', { messageId: randomUUID(), content: [content(report)] });
            state('idle', { stopReason: 'end_turn' });
          }
          break;
        }
        if (message === 'revise') {
          update('agent_message', { messageId: 'reply', content: [content('draft')] });
          update('agent_message', { messageId: 'reply', content: null });
          update('agent_message_chunk', { messageId: 'reply', content: content('final') });
          state('idle', { stopReason: 'end_turn' });
          break;
        }
        if (message.startsWith('/review')) review();
        else {
          update('tool_call_update', {
            toolCallId: 'edit',
            title: 'Update settings',
            rawInput: { path: 'demo.ts' },
            status: 'in_progress',
          });
          update('tool_call_content_chunk', {
            toolCallId: 'edit',
            content: {
              type: 'diff',
              changes: [{ operation: 'modify', path: process.cwd() + '/demo.ts' }],
              patch: { format: 'git_patch', text: '@@ -1 +1 @@\n-old\n+new\n' },
            },
          });
          update('tool_call_update', { toolCallId: 'edit', status: 'completed' });
          update('agent_message_chunk', { messageId: 'reply', content: content('answer ') });
          update('agent_message', { messageId: 'reply', content: [content('answer ' + message)] });
        }
        state('idle', { stopReason: 'end_turn' });
        break;
      }
      if (message.startsWith('/review')) {
        review();
        reply(id, { stopReason: 'end_turn' });
        break;
      }
      if (existsSync('reject-next-prompt')) {
        unlinkSync('reject-next-prompt');
        reply(id, { stopReason: 'refusal' });
        break;
      }
      if (message === 'delegate') {
        for (const role of ['Range review', 'Price review', 'Rejected']) {
          const toolCallId = randomUUID();
          update('tool_call', {
            toolCallId,
            name: 'invoke_subagent',
            title: 'Run invoke_subagent',
            kind: 'other',
            status: 'in_progress',
            rawInput: { Role: role, TypeName: 'explorer', Prompt: 'Read ' + role.split(' ')[0].toLowerCase() + '.ts' },
          });
          const status = role === 'Rejected' ? 'failed' : 'completed';
          update('tool_call_update', { toolCallId, status });
          update('tool_call_update', { toolCallId, status });
        }
        text('Reviews requested.');
        reply(id, { stopReason: 'end_turn' });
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
    case 'terminal/cancel':
      state('idle', { stopReason: 'end_turn', background: [] });
      reply(id, {});
      break;
    case 'session/close':
      reply(id, {});
      break;
    case 'session/cancel':
      if (params.sessionId === 'a') {
        update('subagent_update', { sessionId: 'a', state: { state: 'idle', stopReason: 'cancelled' } });
        break;
      }
      if (v2) {
        state('idle', { stopReason: 'cancelled' });
        break;
      }
      if (existsSync('ignore-cancel')) break;
      if (prompt !== undefined) reply(prompt, { stopReason: 'cancelled' });
      break;
    default:
      if (id === 901) {
        child('a', 'agent_message_chunk', { messageId: 'running', content: content('Reviewing recovery tests…') });
        break;
      }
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
