# shared-remote-ui

`@pi-kit/remote-ui` (tags `scope:shared`, `type:ui`): pi-kit Cloud presentation that several Cloud domains show.

- `CloudDialog` (`pk-cloud-dialog`): the dialog used by the app shell, Team settings, session transfer, Runners and Usage.
- `QrCamera` and `QrImage`: scanning and showing a QR code. Like the dialog, they take every text they show as an input.
- `CloudText` and the `cloudText` pipe: turn a `CloudMessage` (a translation key with parameters, or text received from a server) into text. A key the catalog does not have shows the message's `fallback`: a relay error arrives as `cloud.errors.<code>` with the relay's own sentence behind it. `cloud-text.spec.ts` fails when a `CloudErrorCode` has no sentence in either catalog.
- `CloudConfirmation`: the one confirmation of the Cloud client, in the look of the desktop's destructive dialogs. A heading that names the action, a sentence that names the object and what is lost, the problem as text, then Cancel (where the keyboard starts) and the action, filled in the error colour when `destructive` and in the primary colour otherwise. Escape and the backdrop cancel unless it is `busy`; while busy the action shows `busyAction` and both buttons are disabled. Content inside it (the typed team name) sits between the sentence and the buttons. Every action that deletes, removes, revokes or archives goes through it, and its success shows one `CloudNotices` notice; opening a confirmation takes the notice of the action before it away. `CloudCompactLayout`: whether the layout is compact (the mobile app or a narrow window), and the `compact-layout` class the dialog styles read.
- `CloudInvitationLink` (reading, writing and remembering an invitation link) and `HostPolicy.label`: used by Access, Teams and Workspace.
- `CloudRoutes` (the addresses of the Cloud client's pages as router commands, and what a navigation carried in its state) and `CloudNotices` (the one-line notice the shell shows above a page).
- `CloudHeader` and the `pkCloudHeader` template directive: how a page puts its title details and actions into the shell's one header row. `BrowserFlag` (a choice remembered in this browser) and `CloudShortcut` (the shell's two shortcuts and their labels).
- `src/cloud-primitives.css`: the spacing tokens of every page (`--cloud-header`, `--cloud-page`, `--cloud-gap`) and the global classes Cloud templates share (`.panel`, `.notice`, `.field-group`, `.actions`, `.badge`, headings); the app imports it in `styles.css`.
- `CloudUsageFormatter`: counts, tokens, cost, durations and runner stop labels displayed in both Runners and Usage, in the active locale.

Keep data and transport in their own libraries. Presentation used by a single Cloud domain stays in that domain.

The boundary rules are in `eslint.config.mjs` at the repository root; `doc/docs/structure.md` has the tree and the rule per type.
