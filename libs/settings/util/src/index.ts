// Public API of @pi-kit/settings/util (`type:util`, `scope:settings`): pure functions of the settings domain (the connectors' states, the rows of the Providers and MCP servers
// lists, the rows and the page of a project, and the step machine of the "+" Add a server wizard, a namespace because its function names repeat: `addServer.chooseServer`; the Add a provider one is `addProvider` in `@pi-kit/ui`).
export * from './lib/alignment';
export * from './lib/connectors';
export * from './lib/mcp-rows';
export * from './lib/server-form';
export * from './lib/projects';
export * from './lib/providers';
export * as packages from './lib/packages';
export * as addServer from './lib/add-server';
