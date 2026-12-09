# shared-remote-protocol

`@pi-kit/remote-protocol` (tags `scope:shared`, `type:util`): the zod schemas and types of everything the Cloud relay, the connector, the runner and the Cloud client exchange, one topic per file.
It imports the desktop protocol only through `@pi-kit/protocol/{session,workspace,packages}`, so the Cloud client does not bundle the rest of `@pi-kit/protocol`.
