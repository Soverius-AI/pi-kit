# remote-teams-data

`@pi-kit/remote-teams/data` owns the Cloud account's teams, memberships, the list of a team's computers, and policy. Three root stores:

- `CloudAccountStore`: the account with its teams and Fleet's computers, polled while a browser or mobile session is active (every 5 s, every 1.5 s while the add-a-computer wizard waits for its computer), team creation.
- `TeamStore`: the open team, one typed method per change (`saveMember`, `setHostPolicy`, ...), computer removal. It re-reads the team when the account reports another role or another set of computers, closes it when the account stops listing it, and tries a team that failed to open again with the next read of the account.
- `TeamInvitationStore`: the invitation a person is reviewing, and where to go after joining. It drops an invitation of another Cloud than the one signed in, and on sign-out unless the person switches accounts.

`CloudSessionArchiveApi` reads and switches a team's session archive.

A method that changes something rejects with a `CloudProblem`; `TeamStore.error` says that the open team could not be read or refreshed. `TeamRoles` holds the role labels.
Other Cloud domains import these through `@pi-kit/remote-teams/api`. Enrolling a computer is `ComputerEnrollmentStore` in `@pi-kit/remote-workspace/data`.
