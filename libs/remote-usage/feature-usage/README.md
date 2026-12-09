# remote-usage-feature-usage

`@pi-kit/remote-usage/feature-usage`, library type `type:feature` of the `remote-usage` domain (tags `scope:remote-usage`, `type:feature`).

`TeamUsage` (`pk-team-usage`): the Usage tab of Team settings, with its overview, breakdown, runner report and email button. Only
`TeamUsage` is exported; the app's Team settings composes it and it ships in the deferred Team settings chunk. May use `feature`,
`ui`, `data`, `util` of this domain, `scope:shared`, and the `api` of other domains.

The boundary rules are in `eslint.config.mjs` at the repository root; `doc/docs/structure.md` has the tree and the rule per type.
