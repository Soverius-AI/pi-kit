# Pinned SDK adaptations

pnpm applies these patches during installation. They are scoped to the exact versions in
`pnpm-workspace.yaml`; dependency upgrades must revalidate or remove them.

- `@copilotkit/angular` (2.0.0-rc.75): replace the 40 embedded KaTeX font faces with local font asset
  URLs. Each replaced face matches the bytes of a KaTeX 0.16.47 file; browser font loading fetches only
  the faces needed by rendered math. The patch is large because upstream embeds the font bytes in one
  single-line style declaration. It also drops the `cpk-markdown` class from the assistant message's
  Markdown wrapper: pi-kit renders replies with its own `pk-prose`, and CopilotKit's unlayered
  typography for that class (light colours, margins, list markers, table and code styles) would
  otherwise override it.
- `@copilotkit/core` (2.0.0-rc.75): retain explicitly supplied local agents when runtime discovery
  reports the same id, in ESM and CommonJS builds. This keeps pi-kit's hydration/cache transport in
  place rather than replacing it with a default proxy.
- `@ag-ui/client` (1.0.5): raise both the SSE parser's accumulated-buffer limit and the protobuf
  message/frame limit from 10 MB to 512 MB in ESM and CommonJS. The client errors with
  "SSE buffer size exceeded maximum limit" when one event is larger than the limit, and a thread's
  history snapshot (`MESSAGES_SNAPSHOT`, the hydration event) is one event: a long thread with large
  tool outputs passed 10 MB and could not be opened. The backend and the renderer share a machine, so
  larger parser limits do not increase the bytes sent on the wire. Its structural-sharing
  reducer improves live updates but does not replace server snapshot hydration or cursor caching.
- `zod-to-json-schema`: route Zod 4 schemas to the native converter while retaining compatibility
  for schemas supplied by older external clients.

The dependency graph pins every Zod dependency to 4.6.7. Application imports use its current
API. External SDK compatibility code may use that package's `zod/v3` export; it does not install
another Zod version or another package copy.

Nx hashes overrides and patch files as shared inputs.

`node --test scripts/dependency-contract.spec.mjs` checks shared package resolution, schema
conversion, shared transport resolution, both parser limits, the precedence of local agents and
external font references. The production browser tests verify
that ordinary chat does not request KaTeX fonts and that requesting a math face loads a local
asset under the desktop CSP. Uncommon syntax grammars load on demand and invalidate cached
markdown through the shared grammar revision.
