# ADR-0001: Embed pi through its SDK as the agent engine

Status: Accepted
Date: 2026-10-15

## Context

pi (`@earendil-works/pi-coding-agent`) is the coding agent the desktop UI drives. It can be
driven three ways: the interactive TUI, `--mode rpc` (JSONL over stdio of a child process) and
the TypeScript SDK (`createAgentSession()`, `session.prompt()`, `subscribe()`, `steer()`,
`followUp()`, `abort()`, `SessionManager`). RPC mode gives crash isolation and language
independence, neither of which a Node backend needs. The SDK gives typed access to the session
tree, resource loading (skills, prompt templates, extensions, MCP), model switching, compaction
and tree navigation, which the RPC surface does not expose completely.

## Decision

- The NestJS backend embeds pi as the default engine, one `AgentSession` per open pi thread, created with
  `createAgentSession({ cwd, sessionManager, resourceLoader })`.
- MCP, codemode and tool search are added through `DefaultResourceLoader.extensionFactories`, so
  the UI sees the same tool set as the CLI.
- Session lifecycle is owned by `PiSessionService`; configuration, trust and attendant services
  also use pi through the shared loader in `apps/backend/src/pi/load-pi.ts`.
- Choosing an ACP agent when creating a local thread binds it to that agent. Its tools and
  account belong to the external agent. The backend uses the [same AG-UI runner](0002-ag-ui-over-copilotkit-runtime.md)
  and never creates a pi session for it.

## Consequences

- A pi crash can take the backend down. The service host restarts the backend process; threads survive
  because pi persists sessions on every entry.
- The shared loader resolves the configured, managed or bundled pi installation and checks the
  supported SDK range declared in `package.json`.
- The CLI's built-in slash commands are TUI-only and are reimplemented on SDK methods.
