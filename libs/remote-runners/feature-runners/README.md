# remote-runners-feature-runners

`@pi-kit/remote-runners/feature-runners`, library type `type:feature` of the `remote-runners` domain (tags `scope:remote-runners`, `type:feature`).

`RunnerSettings` (`pk-runner-settings`): the Runners tab of Team settings. The app's Team settings composes it and passes the team;
it ships in the deferred Team settings chunk. It does not import the usage domain. May use `feature`, `ui`, `data`, `util` of this
domain, `scope:shared`, and the `api` of other domains.

The boundary rules are in `eslint.config.mjs` at the repository root; `doc/docs/structure.md` has the tree and the rule per type.
