import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionAPI, ToolDefinition } from '@earendil-works/pi-coding-agent' with {
  'resolution-mode': 'import',
};
import { EventType } from '@ag-ui/core';
import { EventSchemas } from '@ag-ui/core/schemas';
import { createMapContext, mapEvent, sessionToMessages } from '@pi-kit/pi-adapter';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GenerativeUISurfaceContentSchema } from '@copilotkit/core/generative-ui';
import * as copilotkit from '@copilotkit/shared/generative-ui';
import {
  A2UI_VERSION,
  GENUI_CHAT_TARGET,
  GENUI_SURFACE_ACTIVITY,
  RENDER_UI_TOOL,
  STANDARD_CATALOG_ID,
} from '@pi-kit/protocol';
import { createGenUiExtension, GENUI_SECTION, genUiSkillPath, StandardUi } from './genui-extension';

afterEach(() => vi.unstubAllEnvs());
function mount() {
  const tools: ToolDefinition[] = [];
  const hooks = new Map<string, (event: { systemPromptOptions: { sections: Record<string, string> } }) => void>();
  const getActiveTools = vi.fn(() => ['render_ui', 'generateSandboxedUi']);
  createGenUiExtension()({
    registerTool: (tool: ToolDefinition) => tools.push(tool),
    getActiveTools,
    on: (name: string, handler: never) => hooks.set(name, handler),
  } as unknown as ExtensionAPI);
  return { tools, hooks, getActiveTools };
}
const execute = (tool: ToolDefinition, args: unknown) =>
  tool.execute('c1', args, new AbortController().signal, undefined, {} as never);

describe('built-in UI tools', () => {
  it('loads the tools and discoverable skill through the actual pi resource loader', async () => {
    const base = mkdtempSync(join(tmpdir(), 'pk-ui-prompt-'));
    vi.stubEnv('PI_CODING_AGENT_DIR', base);
    vi.stubEnv('PI_OFFLINE', '1');
    const pi = await import('@earendil-works/pi-coding-agent');
    let session: Awaited<ReturnType<typeof pi.createAgentSession>>['session'] | undefined;
    try {
      const loader = new pi.DefaultResourceLoader({
        cwd: base,
        agentDir: base,
        noExtensions: true,
        noSkills: true,
        additionalSkillPaths: [genUiSkillPath()],
        noPromptTemplates: true,
        extensionFactories: [createGenUiExtension()],
      });
      await loader.reload();
      ({ session } = await pi.createAgentSession({
        cwd: base,
        resourceLoader: loader,
        sessionManager: pi.SessionManager.inMemory(base),
        settingsManager: pi.SettingsManager.inMemory({}),
      }));
      expect(session.getActiveToolNames()).toEqual(expect.arrayContaining(['render_ui', 'generateSandboxedUi']));
      expect(loader.getSkills().skills.find((skill) => skill.name === 'pi-ui')).toBeDefined();
      expect(session.systemPrompt).toContain('pi-ui');
      const before = await session.extensionRunner.emitBeforeAgentStart(
        { messageType: 'user', prompt: 'Show a commit chart' },
        { cwd: base, selectedTools: ['render_ui', 'generateSandboxedUi'] },
      );
      expect(before.systemPromptOptions.sections[GENUI_SECTION]).toContain('Gather real data');
      const withoutTools = await session.extensionRunner.emitBeforeAgentStart(
        { messageType: 'user', prompt: 'Draw a class diagram' },
        { cwd: base, selectedTools: [] },
      );
      expect(withoutTools.systemPromptOptions.sections[GENUI_SECTION]).toContain('fenced mermaid');
      expect(withoutTools.systemPromptOptions.sections[GENUI_SECTION]).toContain('KaTeX');
      expect(withoutTools.systemPromptOptions.sections[GENUI_SECTION]).not.toContain('Available UI tools:');
    } finally {
      session?.dispose();
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('shows one new A2UI 1.0 surface per call, the same live and restored, in the shape CopilotKit reads', async () => {
    const tool = mount().tools[0];
    const operations = [
      {
        version: '1.0',
        createSurface: {
          surfaceId: 'commits',
          dataModel: { rows: [['2026-10-18', 3]] },
          components: [{ id: 'root', component: 'Column', children: ['table'] }],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'commits',
          components: [{ id: 'table', component: 'Table', columns: ['Date', 'Commits'], rows: { '@path': '/rows' } }],
        },
      },
    ];
    const result = await execute(tool, { target: 'chat', operations });
    expect(result.details).toMatchObject({
      a2ui_operations: [
        { version: '1.0', createSurface: { surfaceId: 'ui-c1', catalogId: 'copilotkit/standard@1' } },
        { version: '1.0', updateComponents: { surfaceId: 'ui-c1' } },
      ],
    });
    const events = mapEvent(
      {
        type: 'tool_execution_end',
        toolCallId: 'c1',
        toolName: 'render_ui',
        args: { operations },
        result,
        isError: false,
      },
      createMapContext({ threadId: 't', runId: 'r' }),
    );
    const live = events.find(
      (event) =>
        event.type === EventType.ACTIVITY_SNAPSHOT &&
        (event as { activityType?: string }).activityType === 'generative-ui-surface',
    ) as unknown as { messageId: string; content: unknown };
    expect(live.messageId).toBe('generative-ui-surface-c1');
    expect(live.content).toMatchObject({ surfaceId: 'ui-c1', target: 'chat', status: 'ready', rejected: [] });
    expect(GenerativeUISurfaceContentSchema.safeParse(live.content).success).toBe(true);
    const restored = sessionToMessages([
      {
        type: 'message',
        id: 'a',
        message: {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'c1', name: 'render_ui', arguments: { operations } }],
        },
      },
      {
        type: 'message',
        id: 'r',
        message: { role: 'toolResult', toolCallId: 'c1', toolName: 'render_ui', ...result, isError: false },
      },
    ]).find((message) => message.role === 'activity' && message.activityType === 'generative-ui-surface');
    expect(restored).toMatchObject({ id: live.messageId, content: live.content });
  });

  it('refuses what is not one new surface of the standard catalog, with the reason', async () => {
    const tool = mount().tools[0];
    const create = {
      version: '1.0',
      createSurface: { surfaceId: 's', components: [{ id: 'root', component: 'Column', children: [] }] },
    };
    await expect(
      execute(tool, { operations: [{ version: '1.0', updateDataModel: { surfaceId: 's', value: {} } }] }),
    ).rejects.toThrow(/createSurface/);
    await expect(
      execute(tool, { operations: [create, { version: '1.0', deleteSurface: { surfaceId: 's' } }] }),
    ).rejects.toThrow(/deleteSurface is not allowed/);
    await expect(
      execute(tool, { operations: [create, { version: '1.0', updateDataModel: { surfaceId: 'other', value: {} } }] }),
    ).rejects.toThrow(/must target surface s/);
    await expect(
      execute(tool, {
        operations: [
          create,
          { version: '1.0', updateComponents: { surfaceId: 's', components: [{ id: 'x', component: 'Nope' }] } },
        ],
      }),
    ).rejects.toThrow(/unknown component "Nope"/);
    await expect(
      execute(tool, { operations: [{ version: 'v0.9', createSurface: { surfaceId: 's' } }] }),
    ).rejects.toThrow();
  });

  it("keeps pi-kit's wire constants equal to CopilotKit's", () => {
    expect([STANDARD_CATALOG_ID, A2UI_VERSION, GENUI_SURFACE_ACTIVITY, GENUI_CHAT_TARGET, RENDER_UI_TOOL]).toEqual([
      copilotkit.STANDARD_CATALOG_ID,
      copilotkit.A2UI_VERSION,
      copilotkit.GENERATIVE_UI_ACTIVITY_TYPE,
      copilotkit.GENERATIVE_UI_CHAT_TARGET,
      copilotkit.GENERATIVE_UI_RENDER_TOOL,
    ]);
  });

  it("ships CopilotKit's own guide to the standard catalog next to the skill", async () => {
    await expect(StandardUi.guide()).toMatchFileSnapshot('../assets/skills/pi-ui/standard-ui.md');
  });

  it('emits completed Open UI and restores identical content from the persisted result', async () => {
    const args = {
      initialHeight: 360,
      css: 'svg { width: 100% }',
      html: '<head></head><body><svg aria-label="Commit chart"></svg></body>',
      jsExpressions: ['document.body.dataset.ready = "yes"'],
    };
    const result = await execute(mount().tools[1], args);
    const events = mapEvent(
      { type: 'tool_execution_end', toolCallId: 'c1', toolName: 'generateSandboxedUi', args, result, isError: false },
      createMapContext({ threadId: 't', runId: 'r' }),
    );
    const live = events.find(
      (event) =>
        event.type === EventType.ACTIVITY_SNAPSHOT &&
        (event as { activityType?: string }).activityType === 'open-generative-ui',
    );
    expect(live).toMatchObject({
      messageId: 'c1-activity',
      content: { html: [args.html], generating: false, htmlComplete: true, jsExpressions: args.jsExpressions },
    });
    expect(events.every((event) => EventSchemas.safeParse(event).success)).toBe(true);
    const restored = sessionToMessages([
      {
        type: 'message',
        id: 'a',
        message: {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'c1', name: 'generateSandboxedUi', arguments: args }],
        },
      },
      {
        type: 'message',
        id: 'r',
        message: { role: 'toolResult', toolCallId: 'c1', toolName: 'generateSandboxedUi', ...result, isError: false },
      },
    ]).find((message) => message.role === 'activity' && message.activityType === 'open-generative-ui');
    expect(restored).toMatchObject({ id: 'c1-activity', content: (live as unknown as { content: unknown }).content });
    await expect(execute(mount().tools[1], { html: '' })).rejects.toThrow();
  });

  it('bundles native diagram examples and security guidance without replacing UI contracts', () => {
    const skill = readFileSync(genUiSkillPath(), 'utf8');
    for (const syntax of ['flowchart LR', 'flowchart TD', 'sequenceDiagram', 'classDiagram', 'gantt']) {
      expect(skill).toContain(`\x60\x60\x60mermaid\n${syntax}`);
    }
    for (const hint of [
      'dateFormat YYYY-MM-DD',
      'after req',
      '2027-01-11',
      'illustrative dates',
      '"0..*"',
      '%%{init...}%%',
      'YAML frontmatter',
      '`click`, `link`, `links`, or `callback`',
      '@{...}',
      'classDef',
      'linkStyle',
      'url()',
      '@import',
      '@font-face',
      '`properties` and `details`',
      '50,000 source characters and 500 edges',
      '## Open Generative UI',
      '## A2UI',
      'WebSandbox',
      'ask_user',
    ]) {
      expect(skill).toContain(hint);
    }
  });

  it('advertises native Markdown even without UI tools and only names enabled tools', () => {
    const { getActiveTools, hooks } = mount();
    const event = { systemPromptOptions: { sections: {} as Record<string, string> } };
    getActiveTools.mockReturnValue(['render_ui']);
    hooks.get('before_agent_start')?.(event);
    expect(event.systemPromptOptions.sections[GENUI_SECTION]).toContain('Available UI tools: render_ui.');
    getActiveTools.mockReturnValue([]);
    hooks.get('before_agent_start')?.(event);
    const native = event.systemPromptOptions.sections[GENUI_SECTION];
    expect(native).toContain('fenced mermaid');
    expect(native).toContain('KaTeX math ($...$ inline, $$...$$ display)');
    expect(native).toContain('no UI tool, HTML file, or CDN needed');
    expect(native).toContain('bundled pi-ui skill');
    expect(native).toContain('Generated UI tools are disabled');
    expect(native).not.toContain('Available UI tools:');
    expect(native).not.toContain('Prefer render_ui');
  });
});
