# remote-usage-data

`@pi-kit/remote-usage/data`, library type `type:data` of the `remote-usage` domain (tags `scope:remote-usage`, `type:data`).

`CloudUsageApi`: a team's usage report, CSV export (a URL for the browser session, a download with the app's token) and usage email over `@pi-kit/remote-cloud-http`, parsed with the
canonical schemas of `@pi-kit/remote-protocol`. May use `data`, `util`, `scope:shared` and the `api` of other domains.

The boundary rules are in `eslint.config.mjs` at the repository root; `doc/docs/structure.md` has the tree and the rule per type.
