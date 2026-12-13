# ADR-0041: A2UI 1.0 on CopilotKit 2.0's standard catalog, with pi-kit keeping only the tool and the mapping

Status: Accepted
Date: 2026-12-10

## Context

CopilotKit 2.0 replaces its A2UI v0.9 support with generative UI on A2UI 1.0: a standard catalog of about seventy components (`standardUI`, catalog id `copilotkit/standard@1`), the `render_ui` tool, the `generative-ui-surface` activity, and a validator and a model guide that ship with the catalog (`@copilotkit/shared/generative-ui`). The v0.9 entry points pi-kit built on (`@copilotkit/angular/a2ui`, `createAngularCatalog`, the runtime's A2UI middleware) are gone or deprecated. pi-kit's own catalog ([ADR-0011](0011-generative-ui-and-mcp.md)) and its framed `render_a2ui` tool ([ADR-0031](0031-agent-authored-ui-and-standard-interrupts.md)) were written against them.

CopilotKit's own path gives the agent `render_ui` as a client tool through the runtime's generative UI middleware, builds surfaces from the streamed arguments and keeps them in the runtime's memory. pi runs its tools itself and never receives client tools (`PiAgent` advertises `clientProvided: false`); its sessions are the record of a thread ([ADR-0003](0003-pi-sessions-are-the-source-of-truth.md)), so a surface must come back after a restart and appear in runs no browser started (background agents, rooms, headless verifications).

## Decision

1. **No catalog of pi-kit's own.** The renderer provides `provideGenerativeUI({ ui: standardUI, theme, chatCard })`. The theme maps CopilotKit's `--a2ui-*` variables to the daisyUI tokens with `var(...)`, so light and dark follow the active theme. Surfaces are drawn by CopilotKit's own components. Only the card around a surface is pi-kit's (`PkGenUiCard`): the transcript's `pk-turn` with the turn attributes, and the generated-UI frame MCP Apps use, with CopilotKit's `copilot-generative-ui-surface-view` inside and the reasons of any operation the runtime rejected.
2. **pi keeps a thin `render_ui` tool.** It takes A2UI 1.0 operations (and the optional `target: "chat"` the guide names), and one call shows one new surface: a `createSurface` first, every operation on that surface, no `deleteSurface` or `callRendererFunction`. The surface id becomes `ui-<toolCallId>`, so ids the model repeats never collide. Every operation is checked with CopilotKit's `validateOperation` against the standard catalog's manifest, which the backend builds from `standardDeclarations`; the first problem goes back to the model as the tool's error. The operations are kept in the result's `details.a2ui_operations`.
3. **pi-kit maps the result to CopilotKit's activity.** `@pi-kit/pi-adapter` turns `details.a2ui_operations` (or a result text that is the JSON container) into a `generative-ui-surface` activity, `{ surfaceId, target, catalogId, operations, status, rejected }`, under the message id `generative-ui-surface-<toolCallId>`, live and from the stored session alike. Operations of another A2UI version, written by older releases, become an `error` surface that says the interface was made with an older A2UI version.
4. **The runtime's generative UI middleware is off** (`generativeUI: false`): it would give pi a second `render_ui` it cannot run. A click on a surface reaches pi as the user message CopilotKit adds (the event's `userMessage`, then its context), so pi-kit has no action conversion of its own.
5. **The model's documentation is CopilotKit's.** The `pi-ui` skill explains the tool and its one-surface rule and links `standard-ui.md`, CopilotKit's guide to the operations and every component (`buildGenerativeUIPrompt`). The guide is generated and kept in the repository as a file snapshot; a CopilotKit update that changes it fails the backend spec until `-u` rewrites it. A spec keeps pi-kit's wire constants (catalog id, A2UI version, activity type, target, tool name) equal to CopilotKit's.

## Consequences

- Inside the frame, surfaces look like CopilotKit's components, not daisyUI markup; the frame's bar no longer takes a title or badge from the surface.
- Surfaces stored by earlier releases show an error card instead of their v0.9 content.
- A CopilotKit update can change the catalog, the guide and the validator together; the snapshot and the constants spec make that visible in review.
- The parts of [ADR-0011](0011-generative-ui-and-mcp.md) about the A2UI catalog, frame and middleware and the `render_a2ui` contract in [ADR-0031](0031-agent-authored-ui-and-standard-interrupts.md) are superseded; MCP Apps, Open Generative UI and the interrupts are unchanged.
