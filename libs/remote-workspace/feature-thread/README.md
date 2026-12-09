# remote-workspace-feature-thread

`@pi-kit/remote-workspace/feature-thread`: `WorkspacePage`, the route component of an open computer (its team, computer and session come from the address), and what belongs to one session: the sessions pane, the approval prompt, the new session dialog and the workbench.
`@pi-kit/remote-workspace/feature-thread/conversation` is a second entry with the transcript and the composer, so the markdown renderer and CopilotKit load when a session opens and not with the sessions pane.
The pieces shared with the desktop come from `@pi-kit/design-system` (session row, search, project heading), `@pi-kit/ui` (model panel, composer frame) and `@pi-kit/markdown` (`Prose`).
