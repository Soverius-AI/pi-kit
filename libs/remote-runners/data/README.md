# remote-runners-data

`@pi-kit/remote-runners/data`, library type `type:data` of the `remote-runners` domain (tags `scope:remote-runners`, `type:data`).

`RunnersRefreshStore` beats every four seconds while the Runners tab is open, and the tab reloads on each beat. `RunnerJobRequest` keeps one request id for a job that is sent again unchanged. `CloudRunnersApi`: a team's runner requests (dashboard, groups, enrollment, pool credentials, drain/resume/revoke, jobs, cancel,
publish) over `@pi-kit/remote-cloud-http`, parsed with the canonical schemas of `@pi-kit/remote-protocol`. May use `data`, `util`,
`scope:shared` and the `api` of other domains.

The boundary rules are in `eslint.config.mjs` at the repository root; `doc/docs/structure.md` has the tree and the rule per type.
