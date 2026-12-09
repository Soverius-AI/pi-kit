# remote-teams-feature-settings

`@pi-kit/remote-teams/feature-settings`: `TeamSettings` with its tabs and the session archive.
The tabs of other domains (credentials, runners, usage) are `ng-template` slots (`pkTeamWorkspaceCredentials`, `pkTeamRunners`, `pkTeamUsage`) that the app fills.
Adding a computer and setting one up belong to the Workspace domain: Team settings lists the computers and emits `addComputer` and `computerSetup`, which the app answers with the Add a computer wizard.
