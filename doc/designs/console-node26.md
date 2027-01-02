# pi-kit console and the TypeScript migration

## Decision

Use Node.js and TypeScript for the terminal client. The CLI loads the console on demand. The terminal viewer and workbench menus use the same service contracts as Angular.
It uses the published pi-tui components for terminal input and drawing. The service runs the coding
agent, tools and project trust checks. The Angular renderer and console can join the same thread.
See the [console commands and limitations](../docs/server.md#code-in-a-terminal).

| Boundary | Responsibility |
|---|---|
| Service | Own thread history, runs, tool execution, approvals, cancellation and credentials. |
| Wire protocol | Use AG-UI over SSE at `/api/copilotkit` for runs and replay. Use the [OpenAPI contract](../api/openapi.yaml) for thread and session operations. |
| TypeScript clients | Share `@pi-kit/agent-client` for connection and replay, `@pi-kit/protocol` for event shapes and the generated API client for HTTP. Use a per-thread cache in Angular and a single active checkpoint in the console. |
| Presentation | The terminal owns keyboard input and text output. Both clients send image attachments. Angular owns graphical surfaces. |

For a future Rust client, start with the [connection sequence](../docs/structure.md#coding-clients),
the [event contract](../docs/agui-events.md) and OpenAPI.
Authenticate with the service, load a thread, connect with hydration enabled, then consume live events.
Support a fresh replay first. Add cursor checkpoints only after testing reset, reconnect during a run,
and pending approvals. Test that answering an approval from one client updates the others and that
detaching leaves the run alive. A Rust implementation is outside this estimate.

## File budget

Claude Opus 5.5 estimated **six net-new permanent files** relative to main at `a15cf5f`,
with a range of **four to ten** and 3–6 engineer-days for the full plan. This was an estimate
from a scope brief and inventory. The current change adds **five** net files.

| Scope | Opus range | Most likely | Added so far |
|---|---:|---:|---:|
| Console, shared project metadata, PTY smoke test | 3 | 3 | 3 |
| Runtime configuration and import enforcement | 0–2 | 1 | 0 |
| Additional compatibility tests or fixtures | 0–2 | 1 | 0 |
| Design and protocol documentation | 1–2 | 1 | 1 |
| Retained migration script | 0–1 | 0 | 0 |
| Shared session commands and reducers | — | — | 1 |
| **Total** | **4–10** | **6** | **5** |

Moving the diff row builder and search helpers into the protocol’s existing diff model offsets the two terminal modules `viewer.ts` and `workbench.ts`. The five net additions include `apps/cli/src/console.ts`, `libs/shared/agent-client/project.json`,
`libs/shared/agent-client/src/commands.ts`, `scripts/console-smoke.ts` and this plan. The turn and transcript models moved into that shared client. A scoped build plugin in `apps/cli/esbuild.cjs` replaces
the global URL override. The shared agent entry point combines the former chat replay agent and
threads event retry module, removing one file to offset the build configuration. The review range migration is offset by moving the
review formatter into the existing protocol module. Count those moves and config renames separately. Prefer existing lint,
test and generation targets. Discard the one-time conversion script if the checks enforce the rule.

## Rollout

### 1. Runtime and CLI pilot — implemented

- Pin [Node 26.15.1 LTS](https://nodejs.org/en/blog/release/v26.15.1) in `.nvmrc`, CI, containers
  and server archives. Match the root engine minimum and verify the six official archive checksums.
- Target Node 26 for standalone remote services. Keep Electron 44 bundles and shared APIs compatible
  with its embedded Node 24. Run the same terminal smoke test under both runtimes.
- Load `./console.ts` explicitly. Enable [relative extension rewriting](https://www.typescriptlang.org/tsconfig/rewriteRelativeImportExtensions.html)
  in the CLI build and keep the shipped entry point `pi-kit.cjs`. Use erasable TypeScript for scripts
  executed directly by Node.

### 2. Establish the source convention — planned

- Name TypeScript implementations, tests and configs `.ts`. Preserve declaration files such as
  `.d.ts`. Rename the 15 `vitest.config.mts` files, update their references, and change the domain-lib
  generator template and its tests. Check ESM loading, `import.meta.url` and Nx target discovery.
- Use explicit `.ts` in relative imports and re-exports resolving to TypeScript. Write directory
  targets as `./folder/index.ts`. Leave package names, workspace aliases, real JavaScript modules,
  built artifacts, JSON and assets intact.
- Test one emitting package, an Angular library and a Node script before enabling the compiler
  setting more broadly. Inspect emitted JavaScript and type declarations from a consumer project.
  Keep the published package entry points runnable without TypeScript source.

### 3. Migrate imports in one isolated change — planned

The post-pilot scan found 2,522 TypeScript-family files and **5,937 candidate references in
1,796 files**. These are edits to existing files. Recount against the merge base before converting.

| Resolved target | References |
|---|---:|
| Extensionless file | 5,731 |
| Implicit directory index | 113 |
| JavaScript suffix resolving to TypeScript | 93 |

1. Change OpenAPI generation first. Regenerate the 38 references in 11 generated files included
   in the total. Run generation twice to check that the second pass produces no changes.
2. Resolve literal specifiers with TypeScript and edit only confirmed source targets. The inventory
   includes 5,905 static references, 28 dynamic imports and four import types. Review mocks,
   computed paths and ambiguous targets separately. Keep formatting and unrelated changes out.
3. Add a check to the existing lint or repository checks for new violations. Include cases for
   directory indexes, declaration files, real JavaScript and package aliases.

### 4. Acceptance checks

- Install with the frozen lockfile. Run repository checks, generator tests and affected unit tests.
  Build Angular, CLI, backend, desktop and both standalone remote services without cached results.
- After building, run `node scripts/console-smoke.ts` under Node 26 and repeat with Electron in
  Node mode. Verify a tool writes a file, two terminals see the same thread, and approval, replay,
  follow-up, cancellation and shell execution work.
- Validate the packaged server and native modules on every release OS and architecture before
  release. Local packaging verification covers macOS arm64. Run Linux and Windows checks in CI.
- Re-run the import scan and confirm zero unexplained candidates. Keep the mechanical rewrite
  independently revertible so rolling it back preserves the runtime upgrade and console.
