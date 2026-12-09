# shared-remote-cloud-http

`@pi-kit/remote-cloud-http` (tags `scope:shared`, `type:api`, `layer:transport`).

`CloudHttp`, `CloudRequestError` and `CloudMessage` (what a failure says: a translation key, or text the server sent; `CloudHttp.problem` turns the relay's `code` into the key `cloud.errors.<code>` and keeps the relay's sentence as the `fallback`; `CloudHttp.signal` gives a request its deadline): the cookie-authenticated `/api/remote/cloud` requests of this origin, used by the Teams and
Workspace data (`@pi-kit/remote-workspace/data`), `@pi-kit/remote-runners/data` and `@pi-kit/remote-usage/data`. Transport only:
no store and no schema; callers parse responses with `@pi-kit/remote-protocol`. Kernel code never imports a domain.

The boundary rules are in `eslint.config.mjs` at the repository root; `doc/docs/structure.md` has the tree and the rule per type.
