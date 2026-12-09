# remote-workspace-feature-add-computer

`@pi-kit/remote-workspace/feature-add-computer`: `AddComputerPage` (the route component: team, computer and step come from the address and follow the wizard) and `AddComputerWizard`, the guided flow that takes a team owner from connecting a computer to its first session, in the shell of the design system's `pk-wizard`.

- Steps: Where pi-kit runs, Connect, Get a model, Add a project, First session. Every step after Connect can be skipped; the rail is derived from the computer's real state (`ComputerSetup` in `@pi-kit/remote-workspace/data`), so closing the wizard loses nothing and "Finish setup" in Fleet reopens it at the first missing step.
- `request.only` opens one step by itself for a computer that is already set up: `models` (Add provider), `project` (Add project), `skills` (Add skills).
- Get a model follows the desktop "Add a provider" steps (`addProvider` in `@pi-kit/ui`): subscription sign-in, API key, or a local model, either a model server that already runs (`LocalModelServer`) or the guided manager (`LocalModelManager` with its job card and the panels `LocalModelsInstalled`, `LocalModelDownload` and `LocalModelEngines`), then the default model. The components bind to the setup classes of `@pi-kit/remote-workspace/data` and send nothing themselves.
- Add a project and First session embed `WorkspaceCheckoutForm` (`feature-setup`) and `NewWorkspaceSessionForm` (`feature-thread`).

The boundary rules are in `eslint.config.mjs` at the repository root; `doc/docs/structure.md` has the tree and the rule per type.
