/**
 * "Failing specs": a pi extension that answers with an A2UI surface instead of prose (pi-kit).
 *
 * The tool returns a fixed A2UI 1.0 payload on CopilotKit's standard catalog in `details.a2ui_operations`. pi-kit's
 * backend turns that into a `generative-ui-surface` activity in the transcript and CopilotKit draws it with its standard
 * components: a table of specs (a button per row) and a "Rerun all" button. Pressing a button sends the model a user
 * message: the button's `userMessage`, then the event's context, one `key: value` line each.
 *
 * Nothing here needs a remote agent or an LLM-generated UI: the model only decides when to call the tool. Ask it
 * "Which e2e specs fail right now?" or "Show the failing specs".
 *
 * Install it where pi looks for extensions, for example
 *   mkdir -p <project>/.pi/extensions && cp -r examples/a2ui-failing-specs <project>/.pi/extensions/
 * (a project extension loads once pi trusts the folder; for development PI_KIT_TRUSTED_CWDS=<project> does that
 * in pi-kit), or copy it to ~/.pi/agent/extensions/. See examples/README.md.
 */
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

/** CopilotKit's standard catalog, the one pi-kit renders. */
const CATALOG_ID = 'copilotkit/standard@1';
const SURFACE_ID = 'failing-specs';

const SPECS = [
  { spec: 'export.spec.ts:41', assertion: 'expected status "ready"' },
  { spec: 'export.spec.ts:58', assertion: 'PDF has 2 pages' },
  { spec: 'download.spec.ts:102', assertion: 'file name ends with .pdf' },
];

/** A2UI 1.0 operations, flat component list (children are referenced by id), data model in createSurface. */
function failingSpecsSurface(specs: typeof SPECS): Record<string, unknown>[] {
  return [
    {
      version: '1.0',
      createSurface: {
        surfaceId: SURFACE_ID,
        catalogId: CATALOG_ID,
        dataModel: { specs },
        components: [{ id: 'root', component: 'Column', children: ['heading', 'specs', 'footer'] }],
      },
    },
    {
      version: '1.0',
      updateComponents: {
        surfaceId: SURFACE_ID,
        components: [
          { id: 'heading', component: 'Row', align: 'center', children: ['title', 'count'] },
          { id: 'title', component: 'Title', text: 'Failing specs', size: 'lg' },
          { id: 'count', component: 'Badge', label: String(specs.length), color: 'danger' },
          { id: 'specs', component: 'Table', caption: 'Failing specs', children: ['head', 'body'] },
          { id: 'head', component: 'TableSection', header: true, children: ['head-row'] },
          { id: 'head-row', component: 'TableRow', children: ['h-spec', 'h-assertion', 'h-run'] },
          { id: 'h-spec', component: 'TableCell', header: true, text: 'Spec' },
          { id: 'h-assertion', component: 'TableCell', header: true, text: 'Assertion' },
          { id: 'h-run', component: 'TableCell', header: true, text: 'Rerun', align: 'end' },
          { id: 'body', component: 'TableSection', children: { componentId: 'row', path: '/specs' } },
          { id: 'row', component: 'TableRow', children: ['c-spec', 'c-assertion', 'c-run'] },
          { id: 'c-spec', component: 'TableCell', children: ['spec-code'] },
          { id: 'spec-code', component: 'Code', text: { '@path': 'spec' } },
          { id: 'c-assertion', component: 'TableCell', text: { '@path': 'assertion' } },
          { id: 'c-run', component: 'TableCell', align: 'end', children: ['run'] },
          {
            id: 'run',
            component: 'Button',
            label: 'Run',
            onClick: {
              event: { name: 'rerun_spec', userMessage: 'Rerun this spec', context: { spec: { '@path': 'spec' } } },
            },
          },
          { id: 'footer', component: 'Row', justify: 'end', children: ['rerun-all'] },
          {
            id: 'rerun-all',
            component: 'Button',
            label: `Rerun all ${specs.length}`,
            variant: 'primary',
            onClick: {
              event: { name: 'rerun_all', userMessage: 'Rerun all failing specs', context: { count: specs.length } },
            },
          },
        ],
      },
    },
  ];
}

export default function failingSpecs(pi: ExtensionAPI): void {
  pi.registerTool({
    name: 'show_failing_specs',
    label: 'Failing specs',
    description:
      'Shows the user a table of the failing e2e specs with a button to rerun each one. Call it when the user asks which specs fail. It needs no arguments.',
    promptSnippet: 'Show the failing e2e specs to the user as an interactive table',
    parameters: Type.Object({}),
    async execute() {
      const lines = SPECS.map((s) => `- ${s.spec}: ${s.assertion}`);
      return {
        content: [
          {
            type: 'text',
            text: `Showed the user a table of ${SPECS.length} failing specs with Run buttons:\n${lines.join('\n')}\nWait for the user to press a button; do not repeat the table in your answer.`,
          },
        ],
        // pi-kit reads `a2ui_operations` from `details`; the model only sees the text above.
        details: { a2ui_operations: failingSpecsSurface(SPECS) },
      };
    },
  });
}
