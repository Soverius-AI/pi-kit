# chat-ui

`@pi-kit/chat/ui`, library type `type:ui` of the `chat` domain (tags `scope:chat`, `type:ui`).

Presentational components: inputs and outputs, no feature-domain store or HTTP orchestration. Shared theme and translation services provide presentation preferences. May use `ui`, `util` and `scope:shared`.

The boundary rules are in `eslint.config.mjs` at the repository root; `doc/docs/structure.md` has the tree and the rule per type.

The markdown renderer (`Prose`) is kernel code in `@pi-kit/markdown`; the model panel and the composer frame are in `@pi-kit/ui`.
