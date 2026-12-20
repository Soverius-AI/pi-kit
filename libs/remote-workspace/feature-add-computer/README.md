# remote-workspace-feature-add-computer

`@pi-kit/remote-workspace/feature-add-computer`: `AddComputerPage` (the route component: team, computer and step come from the address and follow the wizard) and `AddComputerWizard`, the guided flow that takes a team owner from connecting a computer to its first session, in the shell of the design system's `pk-wizard`.

- The steps are Choose your computer, Connect, Choose your AI, Choose a project and Start chatting. The desktop rail and the compact mobile progress indicator follow the same state from `ComputerSetup`. You can finish later from Fleet.
- `ComputerConnect` groups instructions by where the person acts. For Desktop, copy the private code or scan the QR code displayed on a phone. Desktop asks the person to check the destination before connecting. For a terminal or Docker, run the install command before copying the code at the prompt. Codes never appear in a command. An installed CLI can also connect directly. Without a systemd user session, the Linux installer keeps pi-kit running in the terminal.
- Refreshing the same tab keeps the computer ID and discards the secret. The person can use the code they copied or request a new one. Continue becomes available when the computer is online.
- `request.only` opens one step by itself for a computer that is already set up: `models` (Add provider), `project` (Add project), `skills` (Add skills).
- Choose your AI starts with signing in, using an API key or running a local model. Advanced options include custom endpoints and ACP agents. A connected provider or team configuration allows the person to choose a default model. `LocalModelServer` connects an existing server and `LocalModelManager` guides a local installation. The setup classes in `@pi-kit/remote-workspace/data` own the requests.
- Choose a project and Start chatting use `WorkspaceCheckoutForm` and `NewWorkspaceSessionForm`.

The boundary rules are in `eslint.config.mjs` at the repository root; `doc/docs/structure.md` has the tree and the rule per type.
