import type { ExtensionAPI, ExtensionFactory, ToolDefinition } from '@earendil-works/pi-coding-agent' with {
  'resolution-mode': 'import',
};
import {
  createGenerativeUI,
  getOperationKind,
  getOperationSurfaceId,
  standardDeclarations,
  validateOperation,
  buildGenerativeUIPrompt,
  type GenerativeUIManifest,
} from '@copilotkit/shared/generative-ui';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  A2UI_OPERATIONS_KEY,
  GENUI_CHAT_TARGET,
  GenerateSandboxedUiSchema,
  OPEN_GENERATIVE_UI_TOOL,
  RENDER_UI_TOOL,
  RenderUiSchema,
  STANDARD_CATALOG_ID,
  type A2uiOperation,
} from '@pi-kit/protocol';
import { z } from 'zod';

export const GENUI_SKILL_KEY = 'skills:user:builtin:pi-kit-ui';
export const GENUI_SECTION = 'pi_kit_ui';
export function genUiSkillPath(): string {
  const paths = [
    join(__dirname, 'assets', 'skills', 'pi-ui', 'SKILL.md'),
    join(__dirname, '..', 'assets', 'skills', 'pi-ui', 'SKILL.md'),
  ];
  const path = paths.find((path) => existsSync(path));
  if (!path) throw new Error('The bundled pi-ui skill is missing from this installation.');
  return path;
}

const parameters = (schema: z.ZodType) =>
  z.toJSONSchema(schema, { target: 'draft-7' }) as unknown as ToolDefinition['parameters'];

/** Built-in pi tools: their results persist in the session, and CopilotKit renders the resulting activities. */
export function createGenUiExtension(): ExtensionFactory {
  return (api: ExtensionAPI) => {
    api.registerTool({
      name: RENDER_UI_TOOL,
      label: 'Render UI',
      description:
        "Display a native interactive interface inline in this chat with A2UI 1.0 operations on CopilotKit's standard catalog: tables, cards, charts, forms and buttons. One call shows one new surface. Read the bundled pi-ui skill and its standard-ui.md for the operations, components and props.",
      promptSnippet:
        "Render interactive tables, charts, forms and cards inline with A2UI 1.0 on CopilotKit's standard catalog.",
      parameters: parameters(RenderUiSchema),
      executionMode: 'sequential',
      async execute(toolCallId, input) {
        const { operations } = RenderUiSchema.parse(input);
        return {
          content: [
            {
              type: 'text',
              text: 'Displayed the interface inline. Its events come back to you as user messages; do not duplicate the interface in prose.',
            },
          ],
          details: { [A2UI_OPERATIONS_KEY]: StandardUi.surface(`ui-${toolCallId}`, operations) },
        };
      },
    });
    api.registerTool({
      name: OPEN_GENERATIVE_UI_TOOL,
      label: 'Generate UI',
      description:
        'Display a custom interactive HTML/CSS/JavaScript visualization inline in this chat using an isolated JetBrains WebSandbox iframe. Use for charts, dashboards, diagrams and simulations. Read the bundled pi-ui skill.',
      promptSnippet:
        'Generate charts, dashboards and interactive visualizations inline using sandboxed HTML/CSS/JavaScript.',
      parameters: parameters(GenerateSandboxedUiSchema),
      executionMode: 'sequential',
      async execute(_id, input) {
        const args = GenerateSandboxedUiSchema.parse(input);
        return {
          content: [
            {
              type: 'text',
              text: 'Displayed the generated interface inline in this chat. Do not repeat its source code or create a separate HTML file unless requested.',
            },
          ],
          details: { open_generative_ui: args },
        };
      },
    });
    api.on('before_agent_start', (event) => {
      const active = event.systemPromptOptions.selectedTools ?? api.getActiveTools();
      const tools = [RENDER_UI_TOOL, OPEN_GENERATIVE_UI_TOOL].filter((tool) => active.includes(tool));
      event.systemPromptOptions.sections[GENUI_SECTION] =
        'This chat natively renders rich Markdown, KaTeX math ($...$ inline, $$...$$ display), and fenced mermaid diagrams (flowchart LR/TD, sequenceDiagram, classDiagram, gantt). For static diagrams or math, write Markdown directly: no UI tool, HTML file, or CDN needed. Read the bundled pi-ui skill for syntax/examples and renderer restrictions, even when UI tools are disabled. Use real data; label illustrative dates and never invent schedules. Keep diagrams small; use app themes, not directives, custom styles, links/callbacks, metadata, or external resources.' +
        (tools.length
          ? ` Available UI tools: ${tools.join(', ')}. Prefer render_ui for catalog-based tables/charts/forms/cards, and generateSandboxedUi for custom interactive charts, dashboards and simulations. Gather real data with your tools first, then render it inline. The iframe cannot access Git, the filesystem, or pi-kit credentials; embed the collected data. UI generation does not require creating an HTML file.`
          : ' Generated UI tools are disabled; native Markdown diagrams and math remain available.');
    });
  };
}

export class StandardUi {
  static readonly manifest: GenerativeUIManifest = {
    catalogId: STANDARD_CATALOG_ID,
    components: createGenerativeUI({
      id: STANDARD_CATALOG_ID,
      components: Object.fromEntries(
        Object.entries(standardDeclarations).map(([name, declaration]) => [
          name,
          { ...declaration, component: () => null },
        ]),
      ) as Parameters<typeof createGenerativeUI>[0]['components'],
    }).manifestComponents,
    functions: {},
    targets: [{ id: GENUI_CHAT_TARGET, kind: 'chat' }],
    surfaces: {},
  };

  static guide(): string {
    return `${buildGenerativeUIPrompt(StandardUi.manifest).trim()}\n`;
  }

  static surface(surfaceId: string, operations: A2uiOperation[]): A2uiOperation[] {
    if (getOperationKind(operations[0]) !== 'createSurface')
      throw new Error('Start with a createSurface operation: one render_ui call shows one new surface.');
    const own = getOperationSurfaceId(operations[0]);
    const known = new Set<string>();
    return operations.map((op, index) => {
      const kind = getOperationKind(op);
      if (kind === undefined) throw new Error(`Operation ${index} is not an A2UI 1.0 operation.`);
      if (kind === 'deleteSurface' || kind === 'callRendererFunction' || (kind === 'createSurface' && index > 0))
        throw new Error(`Operation ${index}: ${kind} is not allowed; one render_ui call shows one new surface.`);
      if (getOperationSurfaceId(op) !== own) throw new Error(`Operation ${index} must target surface ${own}.`);
      const payload: Record<string, unknown> = { ...(op[kind] as Record<string, unknown>), surfaceId };
      if (kind === 'createSurface') payload['catalogId'] = STANDARD_CATALOG_ID;
      const rewritten = { ...op, [kind]: payload };
      const checked = validateOperation(rewritten, {
        manifest: StandardUi.manifest,
        knownSurfaces: known,
        createdSurfaces: known,
      });
      if (!checked.ok) throw new Error(`Operation ${index}: ${checked.reason}`);
      known.add(surfaceId);
      return rewritten;
    });
  }
}
