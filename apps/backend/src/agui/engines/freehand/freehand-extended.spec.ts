import '../../../app/telemetry-off';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EventType } from '@ag-ui/core';
import { isInterrupt } from '@pi-kit/pi-adapter';
import { beforeEach, expect, it, vi } from 'vitest';
import { RunPolicyScope } from '../../../pi/run-policy';
import { FreehandSessions } from './freehand-agent';
import { LocalAgent } from '../local-agent';
import {
  acpHarness,
  barrier,
  type EngineHost,
  extendedHarness,
  piHarness,
  setupEngineHost,
} from '../../testing/engine-host.testing';
import { provider, scriptedModel } from '../../testing/scripted-model.testing';

vi.mock('node:child_process', async (original) =>
  (await import('../../testing/acp-process.testing')).spawnFixtureAgent(original),
);

let host: EngineHost;
beforeEach(async () => {
  host = await setupEngineHost();
});

const piCall = (name: string, args = {}) => ({
  name: 'pi_call',
  arguments: { name, arguments_json: JSON.stringify(args) },
});

async function extendedThread() {
  const agentDir = join(host.dir, 'agent');
  mkdirSync(join(agentDir, 'extensions'), { recursive: true });
  mkdirSync(join(agentDir, 'skills', 'fixture'), { recursive: true });
  writeFileSync(
    join(agentDir, 'skills', 'fixture', 'SKILL.md'),
    '---\nname: fixture\ndescription: Check the fixture\n---\nExample instructions',
  );
  writeFileSync(
    join(agentDir, 'extensions', 'fixture.ts'),
    `
  export default function(pi) {
    pi.registerTool({name:'computer_mock',label:'Mock',description:'Computer fixture',exposure:'deferred',parameters:{type:'object',properties:{}},execute:async()=>({content:[{type:'text',text:'executed fixture'}],details:{}})});
    pi.registerTool({name:'hidden_mock',label:'Hidden',description:'Private',exposure:'hidden',parameters:{type:'object',properties:{}},execute:async()=>({content:[{type:'text',text:'never expose'}],details:{}})});
    pi.on('tool_call',async(event,ctx)=>{
      if(event.toolName==='bash'&&event.input.command==='printf forbidden')return {block:true,reason:'Shell blocked by fixture'};
      if(event.toolName==='computer_mock'&&!await ctx.ui.confirm('Allow fixture?', 'Test action'))return {block:true,reason:'Declined by fixture'};
    });
  }`,
  );
  host.threadId = (
    await host.threads.create(host.cwd, undefined, undefined, undefined, { harness: extendedHarness })
  ).id;
  expect((await host.threads.open(host.threadId)).harness).toEqual(extendedHarness);
}

it.each([true, false])(
  'routes Freehand Extended approvals through Pi hooks (allow %s)',
  async (confirmed) => {
    await extendedThread();
    const providers: string[] = [];
    const contexts = await scriptedModel(host.dir, providers, [
      [{ name: 'pi_search', arguments: { query: 'computer' } }, piCall('hidden_mock'), piCall('computer_mock')],
      [
        { name: 'bash', arguments: { command: 'printf forbidden', description: 'blocked' } },
        { name: 'bash', arguments: { command: 'printf test-ok', description: 'allowed' } },
      ],
    ]);
    const first = await host.run('check extension', provider);
    expect(first.at(-1), JSON.stringify(first.slice(-3))).toMatchObject({ type: EventType.RUN_FINISHED });
    expect(
      isInterrupt(first.at(-1)!),
      JSON.stringify(first.filter((e) => e.type === EventType.TOOL_CALL_RESULT).map((e) => e.content)),
    ).toBe(true);
    expect(isInterrupt((await host.replay()).at(-1)!)).toBe(true);
    const dialog = (await host.threads.open(host.threadId)).state.dialog!;
    expect(dialog.method).toBe('confirm');
    expect(JSON.stringify(first.at(-1))).toContain('Allow fixture?');
    await expect(host.threads.patch(host.threadId, { harness: piHarness })).rejects.toThrow(/approval/);
    const answer = { interruptId: dialog.id, status: 'resolved' as const, payload: { confirmed } };
    const reply = () => host.run('', { resume: [answer] });
    const second = confirmed ? await reply() : await RunPolicyScope.relayed.run(true, reply);
    expect(second.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED });
    expect(providers).toEqual(['offline', 'offline', 'offline']);
    expect(contexts[0]).toMatchObject({ systemPrompt: expect.stringContaining('<name>fixture</name>') });
    const payload = JSON.stringify(contexts.at(-1));
    expect(payload).toContain(confirmed ? 'executed fixture' : 'Declined by fixture');
    expect(payload).not.toContain(confirmed ? 'Declined by fixture' : 'executed fixture');
    expect(payload).toContain('Tool unavailable');
    expect(payload).not.toContain('never expose');
    expect(payload).toContain('Shell blocked by fixture');
    expect(payload).toContain('test-ok');
    expect((await host.threads.open(host.threadId)).waiting).toBe(false);
    expect((await host.threads.patch(host.threadId, { harness: { kind: 'freehand' } })).harness).toEqual({
      kind: 'freehand',
    });
  },
  20000,
);

it('stops a Freehand Extended approval without granting it or accepting a late answer', async () => {
  await extendedThread();
  await scriptedModel(host.dir, undefined, [[piCall('computer_mock')]]);
  const first = await host.run('check extension', provider);
  expect(isInterrupt(first.at(-1)!)).toBe(true);
  const dialog = (await host.threads.open(host.threadId)).state.dialog!;
  const resume = [{ interruptId: dialog.id, status: 'resolved' as const, payload: { confirmed: true } }];
  await expect(RunPolicyScope.relayed.run(true, () => host.run('new remote prompt'))).rejects.toThrow(/local host/);
  await expect(
    RunPolicyScope.relayed.run(true, () => host.run('', { resume: [{ ...resume[0], interruptId: 'other' }] })),
  ).rejects.toThrow(/invalid Freehand approval/i);
  await expect(
    RunPolicyScope.relayed.run(true, () => host.run('', { resume: [...resume, ...resume] })),
  ).rejects.toThrow(/matching Freehand approval/i);
  expect(isInterrupt((await host.replay()).at(-1)!)).toBe(true);
  expect(await host.runner.stop({ threadId: host.threadId, runId: randomUUID() } as never)).toBe(false);
  expect((await host.threads.open(host.threadId)).waiting).toBe(true);
  expect(await host.runner.stop({ threadId: host.threadId } as never)).toBe(true);
  await expect(host.run('', { resume })).rejects.toThrow(/pending approval/);
  expect((await host.threads.open(host.threadId)).waiting).toBe(false);
  expect(isInterrupt((await host.replay()).at(-1)!)).toBe(false);
}, 15000);

it.each(['acp', 'freehand'])(
  'stops %s while the interrupt is still being persisted',
  async (engine) => {
    if (engine === 'freehand') {
      await extendedThread();
      await scriptedModel(host.dir, undefined, [[piCall('computer_mock')]]);
    }
    const saving = barrier();
    const release = barrier();
    const endRun = host.log.endRun.bind(host.log);
    vi.spyOn(host.log, 'endRun').mockImplementationOnce(async (...args) => {
      saving.resolve();
      await release.promise;
      return endRun(...args);
    });
    const stop = vi.spyOn(LocalAgent.prototype, 'stop');
    const running = engine === 'freehand' ? host.run('check extension', provider) : host.run('ask');
    await saving.promise;
    const stopping = host.runner.stop({ threadId: host.threadId } as never);
    try {
      await vi.waitFor(() => expect(stop).toHaveBeenCalled());
    } finally {
      release.resolve();
    }
    const [results, accepted] = await Promise.all([running, stopping]);
    expect(isInterrupt(results.at(-1)!)).toBe(true);
    expect(accepted).toBe(true);
    expect((await host.threads.open(host.threadId)).waiting).toBe(false);
    expect((await host.replay()).at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, result: { aborted: true } });
    expect(await host.runner.stop({ threadId: host.threadId } as never)).toBe(false);
    expect((await host.run('next')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  },
  20000,
);

it.each([false, true])(
  'cancels a withdrawn Freehand approval and drains its tool (explicit Stop = %s)',
  async (stop) => {
    await extendedThread();
    const release = join(host.dir, 'finish');
    writeFileSync(
      join(host.dir, 'agent', 'extensions', 'expiry.ts'),
      `
    import {existsSync,writeFileSync} from 'node:fs';
    export default function(pi){
      pi.registerTool({name:'expire_and_wait',label:'Question',description:'Time out',parameters:{type:'object',properties:{}},execute:async(_id,_args,signal,_update,ctx)=>{
        const controller=new AbortController();
        const question=ctx.ui.confirm('Continue?', 'Test withdrawal', {signal:controller.signal});
        const until=Date.now()+8000;
        const wait=async path=>{
          while(!existsSync(path)&&Date.now()<until) await new Promise(resolve=>setTimeout(resolve,10));
        };
        await wait(${JSON.stringify(join(host.dir, 'withdraw'))});
        controller.abort();
        await question;
        writeFileSync(${JSON.stringify(join(host.dir, 'ready'))},'waiting');
        await wait(${JSON.stringify(release)});
        return {content:[{type:'text',text:'expired result'}],details:{}};
      }});
    }`,
    );
    const contexts = await scriptedModel(host.dir, undefined, [[piCall('expire_and_wait'), piCall('computer_mock')]]);
    const first = await host.run('check expiry', provider);
    expect(isInterrupt(first.at(-1)!)).toBe(true);
    const dialog = (await host.threads.open(host.threadId)).state.dialog!;
    writeFileSync(join(host.dir, 'withdraw'), '');
    let stopping: Promise<boolean> | undefined;
    try {
      await vi.waitFor(() => expect(readdirSync(host.dir)).toContain('ready'), { timeout: 5000 });
      expect((await host.threads.open(host.threadId)).state.activity).toBe('running');
      expect(await host.runner.isRunning({ threadId: host.threadId } as never)).toBe(true);
      expect((await host.replay()).at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, result: { aborted: true } });
      await expect(host.threads.patch(host.threadId, { harness: acpHarness })).rejects.toThrow(
        /finish the current run/i,
      );
      await expect(host.threads.remove(host.threadId)).rejects.toThrow(/stop the run/i);
      await expect(host.run('new turn')).rejects.toThrow(/already running/i);
      await expect(
        host.run('', { resume: [{ interruptId: dialog.id, status: 'resolved', payload: { confirmed: true } }] }),
      ).rejects.toThrow(/approval/i);
      if (stop) {
        const cancel = vi.spyOn(FreehandSessions.prototype, 'stop');
        stopping = host.runner.stop({ threadId: host.threadId } as never);
        await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
      }
    } finally {
      writeFileSync(release, '');
    }
    if (stopping) expect(await stopping).toBe(true);
    await vi.waitFor(async () => expect((await host.threads.open(host.threadId)).state.activity).toBe('idle'), {
      timeout: 5000,
    });
    expect((await host.log.lastRun(host.threadId))?.status).toBe('aborted');
    expect((await host.log.runsOf(host.threadId)).filter((run) => run.status === 'aborted')).toHaveLength(1);
    expect((await host.replay()).at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, result: { aborted: true } });
    expect(contexts).toHaveLength(1);
    expect((await host.run('next')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect(contexts).toHaveLength(2);
    expect((await host.threads.patch(host.threadId, { harness: acpHarness })).harness).toEqual(acpHarness);
  },
  20000,
);

it('preserves long Bash diagnostics and command status in Freehand Extended', async () => {
  await extendedThread();
  const steps = [0, 7].map((code) => ({
    name: 'bash',
    arguments: {
      command: "printf '%042000d' 0; printf 'last-line-marker'; exit " + code,
      description: 'Run a long test log',
    },
  }));
  const contexts = await scriptedModel(host.dir, undefined, [steps]);
  const response = await host.run('check diagnostics', provider);
  expect(response.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  const results = response.filter((event) => event.type === EventType.TOOL_CALL_RESULT);
  for (const [index, code] of [0, 7].entries()) {
    expect(results[index]).toMatchObject({
      content: expect.stringMatching(/output truncated.*full output:.*last-line-marker/s),
      metadata: { status: code ? 'failed' : 'completed' },
    });
    expect(results[index]).toMatchObject({ content: expect.stringContaining('[exit code ' + code + ']') });
    expect(JSON.stringify(contexts.at(-1))).toContain('[exit code ' + code + ']');
  }
}, 15000);

it.each([undefined, 'codemode'])(
  'preserves text from a stdio MCP tool with an unsupported image (exposure = %s)',
  async (exposure) => {
    await extendedThread();
    const server = join(host.dir, 'server.mjs');
    writeFileSync(
      server,
      `
    import {createInterface} from 'node:readline';
    createInterface({input:process.stdin}).on('line',line=>{
      const {id,method,params}=JSON.parse(line);
      if(id===undefined)return;
      const result=method==='initialize'?{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'demo',version:'1.0.0'}}:
      method==='tools/list'?{tools:[{name:'hello',description:'Greeting fixture',inputSchema:{type:'object',properties:{}}}]}:
      method==='tools/call'&&params.name==='hello'?{content:[{type:'text',text:'hello from stdio'},{type:'image',mimeType:'image/svg+xml',data:'PHN2Zy8+'}]}:{};
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    });
  `,
    );
    writeFileSync(
      join(host.dir, 'agent', 'mcp.json'),
      JSON.stringify({ mcpServers: { demo: { command: process.execPath, args: [server], exposure } } }),
    );
    const contexts = await scriptedModel(host.dir, undefined, [
      [{ name: 'pi_search', arguments: { query: 'mcp__demo' } }],
      [piCall('mcp__demo__hello')],
    ]);
    const response = await host.run('check mcp', provider);
    const results = response.filter((event) => event.type === EventType.TOOL_CALL_RESULT);
    expect(response.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED });
    expect(results[0]).toMatchObject({ content: expect.stringContaining('Greeting fixture') });
    expect(results[1]).toMatchObject({
      content: expect.stringMatching(/hello from stdio.*images omitted/s),
      metadata: { status: 'completed' },
    });
    expect(JSON.stringify(contexts.at(-1))).toContain('hello from stdio');
    expect(JSON.stringify(contexts.at(-1))).not.toContain('image/svg+xml');
  },
  15000,
);

it('loads the Computer Use extension in Freehand Extended with a simulated driver and returns a screenshot to the model', async () => {
  await extendedThread();
  const agentDir = join(host.dir, 'agent');
  const source = new URL('../../../../../../packages/pi-computer-use/', import.meta.url);
  // Load the shipped extension and its approval policy. Only the native OS driver is simulated.
  const extension = readFileSync(new URL('extensions/computer-use.ts', source), 'utf8');
  expect(extension).toContain("import('@trycua/cua-driver')");
  mkdirSync(join(agentDir, 'lib'));
  writeFileSync(join(agentDir, 'lib', 'computer-use.mjs'), readFileSync(new URL('lib/computer-use.mjs', source)));
  writeFileSync(
    join(agentDir, 'extensions', 'computer-use.ts'),
    extension.replace("import('@trycua/cua-driver')", "import('../lib/driver.mjs')"),
  );
  writeFileSync(join(agentDir, 'computer-use.json'), JSON.stringify({ enabled: true }));
  writeFileSync(
    join(agentDir, 'lib', 'driver.mjs'),
    `
    export const currentMacOsPermissionStatus=()=>({accessibility:true,screenRecording:true});
    export const CuaDriver={create:()=>({
      listToolsJson:async()=>JSON.stringify([{name:'click'},{name:'get_window_state',annotations:{readOnlyHint:true}}]),
      callTool:async name=>({text:'simulated '+name,images:name==='click'?[]:[{mimeType:'image/png',dataBase64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='}],isError:false}),
      shutdown:async()=>{}
    })};
  `,
  );
  const contexts = await scriptedModel(host.dir, undefined, [
    [piCall('computer_get_window_state'), piCall('computer_click')],
  ]);
  const first = await host.run('check computer tools', provider);
  expect(JSON.stringify(first.at(-1))).toContain('Allow pi to use this computer');
  const dialog = (await host.threads.open(host.threadId)).state.dialog!;
  await host.run('', { resume: [{ interruptId: dialog.id, status: 'resolved', payload: { confirmed: false } }] });
  const payload = JSON.stringify(contexts.at(-1));
  expect(payload).toContain('simulated get_window_state');
  expect(payload).toContain('"type":"image"');
  expect(payload).toContain('did not allow computer use');
  expect(payload).not.toContain('simulated click');
}, 20000);
