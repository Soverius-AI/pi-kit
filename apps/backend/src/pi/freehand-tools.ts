import { setTimeout as delay } from 'node:timers/promises';
import type { ModelRuntime, ToolDefinition } from '@earendil-works/pi-coding-agent' with {
  'resolution-mode': 'import',
};
import { bashTool, type ExtendedTools } from '@pi-kit/freehand';
import { z } from 'zod';
import { loadPiMcp, type PiModule } from './load-pi';
import { createMcpTransport } from './mcp-transport';
import { RunPolicyScope } from './run-policy';
import { createSessionUi } from './session-ui';
import type { TrustService } from './trust.service';
import type { UiBridge } from './ui-bridge';

const search = z.strictObject({ query: z.string() });
const invoke = z.strictObject({ name: z.string().min(1), arguments_json: z.string() });
const tools = [
  {
    name: 'pi_search',
    description:
      'Search enabled Pi extension and MCP tools by keyword. Returns names, descriptions and schemas. Empty query lists names.',
    parameters: z.toJSONSchema(search),
  },
  {
    name: 'pi_call',
    description:
      'Invoke a tool discovered with pi_search. Supply its exact name and a JSON object encoded as arguments_json.',
    parameters: z.toJSONSchema(invoke),
  },
];

/** One in-memory SDK tool host per Freehand prompt. No Pi model turn or on-disk Pi conversation. */
export async function openFreehandTools(
  pi: PiModule,
  cwd: string,
  threadId: string,
  trust: TrustService,
  modelRuntime: ModelRuntime,
  model: NonNullable<ReturnType<ModelRuntime['getModel']>>,
  attach: (ui: UiBridge) => void,
  signal: AbortSignal,
) {
  const agentDir = pi.getAgentDir();
  const mcp = await loadPiMcp();
  const connecting = new Set<string>();
  const bridge = createSessionUi(pi, threadId, {
    dialogsChanged: () => undefined,
    unattached: () => undefined,
    treeChanged: () => undefined,
    toolStarting: () => undefined,
  });
  const services = await pi.createAgentSessionServices({
    cwd,
    agentDir,
    modelRuntime,
    settingsManager: pi.SettingsManager.create(cwd, agentDir, { projectTrusted: false }),
    resourceLoaderOptions: {
      eventBus: bridge.bus,
      extensionFactories: [
        pi.createMcpExtension({
          ...(process.env['PI_KIT_NO_BROWSER'] === '1' ? { openUrl: () => undefined } : {}),
          createTransport: (entry, dir, auth) => {
            connecting.add(entry.name);
            return createMcpTransport(mcp as never, entry as never, dir, auth) as never;
          },
        }),
        RunPolicyScope.extension,
      ],
    },
    resourceLoaderReloadOptions: {
      resolveProjectTrust: ({ extensionsResult }) => trust.resolveForOpen(cwd, extensionsResult),
    },
  });
  signal.throwIfAborted();
  // Only the currently dispatched Bash call can reach Freehand's shell and its restricted environment.
  let runBash: Parameters<ExtendedTools['execute']>[2] | undefined;
  const shell: ToolDefinition = {
    ...bashTool,
    label: 'Bash',
    parameters: bashTool.parameters as ToolDefinition['parameters'],
    async execute(_id, args) {
      if (!runBash) throw new Error('Bash is only available as a direct Freehand call.');
      const execute = runBash;
      runBash = undefined;
      const result = await execute(args);
      if (result.isError) throw new Error(result.output);
      return { content: [{ type: 'text', text: result.output }], details: {} };
    },
  };
  const { session } = await pi.createAgentSessionFromServices({
    services,
    sessionManager: pi.SessionManager.inMemory(cwd),
    model,
    noTools: 'builtin',
    customTools: [shell],
  });
  const close = async () => {
    bridge.ui.cancelAll();
    try {
      await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
    } finally {
      session.dispose();
    }
  };
  try {
    attach(bridge.ui);
    const currentCall = bridge.ui.activeToolCallId;
    await bridge.bind(session);
    // Approval cards reference the outer AG-UI call, not the SDK's nested call ID.
    bridge.ui.activeToolCallId = currentCall;
    signal.throwIfAborted();
    if (
      typeof session.getCallableToolNames !== 'function' ||
      typeof session.extensionRunner.createToolContext !== 'function'
    )
      throw new Error('Update Pi to use Freehand Extended.');
    const deadline = Date.now() + 2000;
    const extended: ExtendedTools = {
      instructions:
        'Freehand Extended also provides pi_search and pi_call. Search for relevant tools before using them. MCP tools often start with mcp__ and Computer Use tools with computer_. Respect declined approvals.' +
        pi.formatSkillsForPrompt(services.resourceLoader.getSkills().skills, 'bash'),
      tools,
      async execute(call, signal, bash, issuingMessage) {
        signal.throwIfAborted();
        try {
          // Re-evaluate the live catalog on every call. MCP connects asynchronously and extensions can hide tools.
          if (call.name !== 'bash') {
            while (connecting.size && Date.now() < deadline) {
              for (const name of session.getCallableToolNames())
                if (name.startsWith('mcp__')) connecting.delete(name.split('__')[1]);
              if (connecting.size) await delay(40, undefined, { signal });
            }
          }
          const names = new Set(session.getCallableToolNames());
          names.delete('bash');
          if (call.name === 'pi_search') {
            const query = search.parse(call.arguments).query.trim().toLowerCase();
            const hits = query
              ? session
                  .getAllTools()
                  .filter((t) => names.has(t.name) && (t.name + ' ' + t.description).toLowerCase().includes(query))
                  .slice(0, 12)
                  .map(({ name, description, parameters, promptGuidelines }) => ({
                    name,
                    description,
                    parameters,
                    promptGuidelines,
                  }))
              : [...names];
            return { output: JSON.stringify(hits), isError: false };
          }
          let name = call.name;
          let args = call.arguments;
          if (name === 'bash') runBash = bash;
          else {
            const input = invoke.parse(args);
            if (!names.has(input.name))
              return { output: 'Tool unavailable. Check pi_search for enabled tools.', isError: true };
            name = input.name;
            args = z.record(z.string(), z.json()).parse(JSON.parse(input.arguments_json));
          }
          // The SDK validates arguments, runs tool_call and tool_result hooks, and honors blocked calls.
          session.agent.state.messages = [issuingMessage];
          const ctx = session.extensionRunner.createToolContext(call.id, signal);
          const { result, isError } = await ctx.executeTool(name, args, { signal });
          const images = result.content.filter((part) => part.type === 'image');
          const output = result.content
            .filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join('\n');
          if (images.length && !model.input?.includes('image'))
            return { isError, output: output + '\n[Image omitted because this model accepts text only.]' };
          return { isError, output: output || (images.length ? '[Image]' : '[No output]'), images };
        } catch (error) {
          signal.throwIfAborted();
          return { isError: true, output: error instanceof Error ? error.message : 'Tool failed.' };
        } finally {
          runBash = undefined;
        }
      },
    };
    return { extended, close };
  } catch (error) {
    await close();
    throw error;
  }
}
