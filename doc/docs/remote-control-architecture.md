---
title: Remote control service architecture
---

# Remote control service architecture

**Status: Pilot implemented · proposed sections marked · 2026-12-04**

This page describes the shipped Cloud pilot first, then the target design. Sections and rows marked **Proposed** describe planned work.

## What ships today

- **Hosted browser workspace.** `apps/remote-api` serves the Angular `remote-client` bundle and its API from one HTTPS origin. Users sign in with Keycloak through the relay’s OIDC flow and receive an HttpOnly session cookie. They then see persistent teams and grants, Fleet across their teams’ enrolled hosts, recent transcripts, prompts, stop, approvals, session activity, session transfer, runners and usage. Team owners administer membership, ownership handover, encrypted provider keys, required skills and managed host settings.
- **Desktop and mobile entry points.** The desktop app opens the hosted workspace in a separate window. The Capacitor iOS and Android app has a start screen with **Pair with a host** and **Open pi-kit Cloud**. The second option opens the same hosted workspace, with its browser cookie, in a system browser view. The hosted browser workspace owns Cloud authentication and calls the Cloud API.
- **Personal pairing.** A personal host’s connector shows a one-time code. Redeeming it gives a 30-minute, view-only bearer session that the relay keeps in memory only.
- **Local and direct access stay independent.** Desktop, the host backend and [private remote access](remote-access.md) over Tailscale start and work without the relay or Keycloak. The connector is a separate, opt-in process. The local verification stops the relay and checks direct access.

Run `pnpm exec nx run remote-api:verify-local` from the workspace to verify the Docker Compose slice against a real pi-kit backend. The setup is described in the [remote implementation README](https://github.com/Soverius-AI/pi-kit/tree/main/infra/remote). Physical-device validation and multi-relay verification are follow-up work.

**Proposed:** native Capacitor sign-in and session storage, renewable device credentials for pairing, project discovery and thread creation over the relay, cursor-based stream resume, team archival, and high availability across relays.

### Ownership and operation boundaries

| Owner | Decides | Code |
| --- | --- | --- |
| Identity | Sign-in through Keycloak, browser, mobile and paired sessions, their limits, expiry and revocation, and who a request is. Browser sessions persist through the `BrowserSessionStore` port, with a PostgreSQL adapter when a team database is configured. Keeps when a session last signed in (the ID token's `auth_time`), and deletes a sign-in account in Keycloak through the realm's admin API when an admin address is configured | `apps/remote-api/src/identity` |
| Accounts | Deleting an account: what the person is shown first, the confirmation, and what happens to the teams, sessions and computers that go with it | `apps/remote-api/src/accounts` |
| Teams | Memberships, the single owner and its handover, invitations, team policy and revisions, encrypted keys, team audit | `apps/remote-api/src/teams` |
| Hosts | Enrollment of a computer, connector connections and presence, policy delivery and receipts, Fleet. The owner can renew a setup code that no computer has redeemed (`renew` on `POST teams/:team/workspace-enrollments`): the computer id stays, the earlier code stops working, and the renewal is audited | `apps/remote-api/src/hosts` |
| Threads | What a signed-in person does on a computer: streams, commands, activity, workbench, transfer, checkout and configuration. `AuthorizedDispatch` checks the grant before and after every dispatch and audits every command and every workbench write except `seen` and `feedback` | `apps/remote-api/src/threads` |
| Archive, Credentials, Notifications | Recorded sessions, saved repository tokens, push devices and deliveries | `apps/remote-api/src/archive`, `credentials`, `notifications` |
| Runners and Usage | Job queue and leases for enrolled runners, the append-only usage ledger and reports. A runner that cannot read a job gives it back without spending one of its three attempts and is not offered it again; after three such releases, or when no runner that could take the job is left, the job fails with `runner.job-unreadable` in its outcomes. Cancelling takes the lock of the runner group, as a claim does | `apps/remote-api/src/runners`, `apps/remote-api/src/usage` |
| Execution host | Projects, threads, runs, transcripts, approvals, project trust and the cached Cloud policy | `apps/backend`, `apps/remote-connector` |
| Deployment operator | Schema migration (`--migrate`) and recovering a team whose owner is unavailable (`--recover-owner`). Both use the migration credential, require the relay to be stopped and run from the command line, never through Cloud | `apps/remote-api/src/app` |

Team operations resolve current membership in PostgreSQL. Thread commands recheck the grant before dispatch and before returning the result. Ownership changes and membership edits for a team run one at a time under a lock on the team row. Each team has one owner, enforced by a unique index. An owner hands the team to an existing member, who becomes the sole owner, while the former owner stays on as an operator. A repeated request from the former owner succeeds without another change. Member edits, moves and removals can’t change the owner. A handover ends both people’s live streams on the relay so that they reopen with their new role. Operator recovery names the owner it replaces. It refuses if the owner has since changed or the recipient isn’t a member. It records `deployment:<operator>` as the audit actor and adds no Cloud-wide administrator role. See [Follow-up](#follow-up) for team archival and deletion.

A person deletes their own account with `POST /api/remote/cloud/account/deletion` after `GET` on the same path showed what goes with it. The relay asks for the account's email address and for a sign-in at most five minutes old, measured from the ID token's `auth_time` that the session keeps; an older session gets `identity.recent-sign-in-required`, and the client sends the person through the identity provider with a forced login. One PostgreSQL function, `remote_delete_account`, then does the Cloud side in one transaction: it deletes the teams the person owns through `remote_delete_team`, removes the account, its memberships, sessions, push devices and the invitations addressed to its email, and replaces the account ID with `deleted-account` in the audit, usage, runner and team-deletion records that stay, and in invitations the person sent, which remain valid because they belong to the team. It refuses when the owned teams differ from the list the person confirmed. A session is issued only while the account exists, so a sign-in that races the deletion gets none.

When `PI_KIT_REMOTE_OIDC_ADMIN_URL` is set, the same transaction writes a row to `remote_account_deletion`, and the relay then deletes the Keycloak user with the service account of its own client, which holds the `manage-users` role of `realm-management` and nothing else. Keycloak has no narrower permission for deletion, so the role also allows creating and changing the realm's users; the relay fetches a token per call and keeps none. Teams deleted with their owner leave the same `remote_team_deletion` row as any deleted team, with `deleted-account` as the actor, and the relay logs `account.deleted` with the team IDs and without the person. The row goes when Keycloak confirms. Until then the relay refuses that account's sign-in and retries every minute and at start, so the Cloud data is never reachable again and the identity is never left usable. Without the admin address, or when Keycloak says the service account may not manage the user, only the Cloud data is deleted and the preview says so. `PI_KIT_REMOTE_PRIVACY_URL` reaches the client in the sign-in status it reads before anyone signs in.

The Angular app uses separate root stores for sign-in, the account, the open team, and the active computer and session. The router decides which page is shown; the stores own the relay requests, the membership polling and what survives a page change. A policy receipt comes from the enrolled backend after it has cached and applied the revision.

### Data stores and schema ownership

| Store | Library and schema | Migration rule |
| --- | --- | --- |
| Cloud PostgreSQL, one per relay deployment | Drizzle over `postgres.js` with verified TLS. Each feature declares its tables in a `*.schema.ts` file beside its repository; `apps/remote-api/src/database` owns the connection, migration and startup check | Migrations are generated by `drizzle-kit` into `apps/remote-api/drizzle` (`nx run remote-api:db-generate`; `db-check` fails when schema files and migrations disagree). Only `--migrate` with a separate migration login applies them and grants the runtime role its privileges. The relay’s restricted runtime login verifies every applied migration against the bundled journal, the issuer and its exact privileges before it listens |
| Execution host SQLite, one per backend profile | Drizzle table types over SQL files in `apps/backend/src/db/migrations` | The backend applies its own numbered migrations at start and refuses a database with changed or unknown migrations |

The two stores never share tables or migrations. Transcripts and run state stay in host SQLite and pi session files. Cloud PostgreSQL holds identities as Keycloak subjects, grants, enrollment, policy, runner jobs, usage metadata, audit records and browser session digests. Released migrations are never edited. A schema change adds a new version.

### Sharing local usage

The team report counts prompts sent through Cloud and runner jobs. To include local work, open **Settings → Remote access → pi-kit Cloud** on the linked desktop and enable **Share local usage with this team**. This defaults to off for each enrollment. The option applies to all projects on that computer.

The host checks for completed pi-kit turns from the last 30 UTC days and then sends new totals in the background. Each turn contributes a run ID for deduplication, its UTC date, provider and model identifiers, request and token counts, and estimated costs when available. The usage endpoint accepts no messages, file paths, project names or thread titles. Session archiving is a separate setting.

**Team settings → Usage → Whole team** includes these turns. Choose **Filters → Source → Local turns** to isolate them. The relay skips runs already dispatched through Cloud and leaves local turns out of personal reports. Imported history, deleted session files and turns without recorded usage cannot supply these metrics. Turning off sharing stops new uploads. Previously reported totals remain in the team ledger.

### Restart and availability

The supported topology is one active relay per Cloud database. A dedicated PostgreSQL session holds an advisory lock. A second relay refuses to start, and a relay that loses the lock closes its connections. Restart behavior:

| State | After a graceful stop or a killed relay |
| --- | --- |
| Teams, grants, enrollment, policy, keys, runner jobs, usage, audit | Durable in PostgreSQL. |
| Browser sessions with a team database | Durable. Only the cookie digest, normalized claims and fixed expiry are stored. The new lease holder loads unexpired sessions before it serves requests and applies its current viewer and mail settings, which can only narrow them. Issue, replacement and sign-out write to PostgreSQL before responding, and a write failure fails sign-in or reports sign-out as unfinished. Revocation ends live streams on the running relay immediately. |
| Browser sessions without a team database, paired sessions, pending pairing codes | Lost. Users sign in or pair again. |
| In-progress OIDC logins | Lost. The user selects **Sign in** again. |
| Connector routes and live browser streams | Lost. Connectors and the browser workspace retry about every two seconds. The workspace then loads a fresh overview with the restored session. |

A killed relay can only be replaced after PostgreSQL ends its lock session. This is restart recovery for a single relay. Requests fail while no relay is running.

## Target design

Run pi-kit on a workstation or server and attach from a phone or browser over the internet. The JetBrains Gateway analogy is a thin client attached to an execution host: the host owns the workspace and runs, and the client shows state and sends actions. For pi-kit, the first client is an agent console for threads, prompts and approvals. Screen sharing and a remote IDE editor are outside that scope. [JetBrains Gateway](https://www.jetbrains.com/remote-development/gateway/)

The pi-kit relay is an optional add-on, off by default. When an owner enables it for a host, the host opens an outbound HTTPS/WebSocket connection on port 443. Clients connect to the relay over HTTPS. This gives users a way to connect across separate networks without Tailscale, port forwarding or a public listener on the workstation. Existing direct remote connections, including those carried over Tailscale, continue to use their configured endpoints. The [private remote access guide](remote-access.md) describes the existing Tailscale topology.

## How this fits the Soverius checkout

| Current feature | Private remote access | Cloud relay |
| --- | --- | --- |
| Identity and connectivity | Owner-approved devices and signed peer sessions over Tailscale Serve | Keycloak accounts and PostgreSQL team grants over the relay |
| Where work appears | The regular pi-kit application. An environment owns projects and threads, including paired peer instances | Fleet shows enrolled hosts across teams and opens the selected host's threads |
| What a user can do | Use the reviewed private routes for new threads, chat, approval, files, diffs, and the terminal | View recent transcripts and, with the appropriate role and host opt-in, send prompts, stop runs, and answer approvals |
| How the host stays online | The existing service host can be installed as a [background service](server.md#the-service) | The same execution host can run in service mode. Run its outbound connector alongside it for cloud access |
| Team controls | Device and peer approval belong to the instance owner | The single owner manages membership, enrolled hosts, provider keys, required skills and host settings, and can hand ownership to a member. Personal relay pairing uses a one-time code and does not create a team role |

The service host already keeps the backend alive after the desktop closes. [Rooms](adr/0038-rooms-for-cross-machine-work.md) coordinate owner-approved tasks across paired machines, pin work to a Git commit, and return changes as Git bundles. [Background agents](background-agents.md) persist their run state on the host. Team runners reuse those execution and recovery patterns. The relay assigns team-scoped jobs, tracks runner leases in PostgreSQL and requires owner approval before Git publication.

The existing [environment → project → thread model](remote-access.md#environments-and-paired-instances) also gives cloud project selection a starting point. Project discovery and thread creation would need explicit relay operations and team authorization.

## Compatibility with existing installations

- Start the existing desktop and backend the same way after an upgrade. Their endpoint configuration, authentication, API routes and SSE/NDJSON behavior remain the compatibility baseline. An upgrade requires no enrollment, credentials migration or Keycloak setup for existing users. With the add-on disabled, the connector makes no service connection.
- Enroll and disable the relay independently of direct remote access. Both paths can attach to the same host backend and observe the same runs. A team owner can require Cloud sign-in for the team's computers (`directAccessLocked` in the host policy); the service host then suspends direct access until the policy is lifted or the computer is disconnected, and restores the owner's saved setting afterwards. If the relay or Keycloak is unavailable, the host and existing direct clients keep operating. Disabling the relay closes its sessions and connector without restarting the execution backend. Per-user host service mode is an explicit install, separate from relay enrollment.
- Enforce tenant and SSO policy on the relay path. An organization that requires SSO for all remote access must provision its hosts with direct remote access restricted through its own host and network policy. Relay enrollment does not rewrite existing listener, proxy or network configuration.

## Topology and Nx projects

The diagram shows the shipped pilot. Dashed lines are browser navigation, not API calls from native code.

```mermaid
flowchart LR
  subgraph Clients
    native["Capacitor shell: pairing screen"]
    web["Hosted Angular workspace in a browser or system browser view"]
  end
  subgraph Service["Hosted or self-hosted relay, one active process"]
    api["NestJS: access, teams, sessions, runners, usage"]
    relay["Connector gateway and live routes"]
    db[("PostgreSQL: grants, enrollment, audit, usage, session digests")]
    idp["Keycloak"]
    api --> db
    api -->|"OIDC"| idp
    api <-->|"Authorized operations and streams"| relay
  end
  subgraph Host["Execution host"]
    connector["Outbound host connector"]
    backend["Existing NestJS + pi runtime"]
    data[("Projects, pi sessions, SQLite, credentials")]
    connector <-->|"Loopback, backend token"| backend
    backend --- data
  end
  native -->|"Pairing over HTTPS"| api
  native -.->|"Open pi-kit Cloud"| web
  web -->|"HTTPS, session cookie"| api
  connector -->|"Outbound WSS on 443"| relay
  web -.->|"Login redirect"| idp
```

| Nx location | Responsibility |
| --- | --- |
| `apps/remote-client` | Angular 22 composition root: the shell, the route table with its guards, and mobile layout. One web bundle serves the hosted workspace and the Capacitor iOS and Android shells. The shells pair with personal hosts and open the hosted workspace in a system browser view. **Proposed:** Capacitor adapters for native sign-in, secure storage and app lifecycle. |
| `apps/remote-api` | Independently deployable NestJS 12 application with one module per bounded context. Serves the web app and API on the same origin and runs the relay in the same process. Splitting the relay out is **proposed**. |
| `libs/shared/remote-protocol` | Framework-independent Zod schemas for the public API and connector messages. |
| `libs/remote-access/data`, `libs/remote-teams/data`, `libs/remote-workspace/data` | Root SignalStores for sign-in and pairing, the account and the open team, and the active computer and session; `remote-access/api` and `remote-teams/api` are what the other Cloud domains import. |
| `libs/remote-runners/*`, `libs/remote-usage/*` | The Runners and Usage tabs of Team settings (`feature-runners`, `feature-usage`) and their team-scoped requests (`data`). |
| `libs/shared/remote-cloud-http`, `libs/shared/remote-ui` | Kernel code of the Cloud client: the cookie-authenticated Cloud HTTP client, and the presentation more than one Cloud domain shows (`CloudDialog`, `CloudUsageFormatter`). |
| `apps/remote-connector` | Optional host process. Connects outbound and calls the existing backend over loopback for the overview, transcript, prompt, stop, approval, session activity and transfer operations. |
| `apps/backend` and `apps/backend-runtime` | The execution backend and bundled runtime. Cloud code lives in four backend folders (`cloud-host`, `cloud-workspace`, `session-transfer`, `runner-work`) and reaches the rest through two generic hooks: the per-run policy scope in `pi/run-policy.ts` and the settings overlay on `MetaRepository`. No other backend folder imports Cloud. The service host keeps the backend running after Electron closes. |

### Cloud client domains

Each Cloud client domain keeps the screens and requests for the entities it owns. The
tags and import rules follow the [repository structure](structure.md#tags-and-the-rule).

| Domain | Owns | Code | Future work goes |
| --- | --- | --- | --- |
| Access | Pairing, browser and mobile sign-in and sign-out, session expiry, the mobile entry, tour and app lock, the language. | `RemoteAccessStore` (features in `access/`: the session, and mobile restore, renewal and sign-out), `MobileCloudSession`, `DirectRemote`, `CloudLanguage` in `@pi-kit/remote-access/data`, re-exported for other domains by `@pi-kit/remote-access/api`; `NativeRemoteEntry`, `NativeCloudAccess`, `PairDeviceDialog`, `MobileTour`, `MobileAppLockSettings`, `LanguageSwitch` in `@pi-kit/remote-access/feature-entry`. | `libs/remote-access/*` |
| Teams | The account, teams, members and roles, ownership, the list of a team's computers, host policy, skills and provider keys, invitations. Team settings composes the tabs and edits team policy. | `CloudAccountStore` (the account, Fleet's computers and the membership polling), `TeamStore` (the open team, one typed method per change, computer removal), `TeamInvitationStore`, `TeamRoles` in `@pi-kit/remote-teams/data`, re-exported for other domains by `@pi-kit/remote-teams/api`; `TeamOnboarding`, `CreateTeamDialog`, `JoinTeamDialog`, `ComputerRemovalDialog` in `@pi-kit/remote-teams/feature-account`; `InvitationPage` with `TeamSettings` (with the session archive and the slots the app fills with other domains' tabs) in `@pi-kit/remote-teams/feature-settings`; `CloudInvitation`, `TeamInvitations`, `InvitationQr`, `InvitationCamera` in `@pi-kit/remote-teams/feature-invitations`. | `libs/remote-teams/*` |
| Workspace | Computers and the open computer: enrollment, the overview stream, commands, transcripts, session activity, session transfer, and a computer's setup (models including local ones, projects, skills). | `RemoteWorkspaceStore` (a facade over the features in `workspace/`: connection and overview, transcript, composer drafts, commands and models, and the session feature that resets or rescues drafts when the connection ends), `ComputerEnrollmentStore`, `ComputerReadinessStore`, `ComputerSetup`, the request classes, `WorkspaceReadingPositions`, `WorkspaceView` (Fleet filters and the session list's search, which outlive a page change), `ManagedWorkbench` in `@pi-kit/remote-workspace/data`; `FleetPage` and `Fleet` in `feature-fleet`; `AddComputerPage`, `AddComputerWizard` and its steps (where pi-kit runs, connect, models, project, first session) in `feature-add-computer`; `WorkspacePage`, `WorkspaceApproval`, `NewWorkspaceSession`, `CloudWorkbench`, `CloudSessionsPane` in `feature-thread`, with `WorkspaceTranscript` and `WorkspaceComposer` behind its second entry `feature-thread/conversation` so the markdown renderer and CopilotKit load when a session opens; `SessionActivityPage`, `SessionActivity`, `SessionTransfer` in `feature-activity`; `WorkspaceCheckout`, `WorkspaceCredentials` in `feature-setup`. The pieces these share with the desktop are kernel code: the session row, search field and project heading in `@pi-kit/design-system`, the model panel and composer frame in `@pi-kit/ui`, the markdown renderer in `@pi-kit/markdown`. | `libs/remote-workspace/*` |
| Notifications | The mobile app's notifications for sessions that wait, and their setting. | `MobileNotifications` in `@pi-kit/remote-notifications/data`; `MobileNotificationSettings` in `@pi-kit/remote-notifications/feature-settings`. | `libs/remote-notifications/*` |
| Runners | Runner groups, enrollment and pool credentials, machines, jobs and their attempts. | `CloudRunnersApi` in `@pi-kit/remote-runners/data`; `RunnerSettings` in `@pi-kit/remote-runners/feature-runners`. | `libs/remote-runners/*` |
| Usage | The team and personal usage report (including its runner reliability section), CSV export and the usage email. | `CloudUsageApi` in `@pi-kit/remote-usage/data`; `TeamUsage` in `@pi-kit/remote-usage/feature-usage`. | `libs/remote-usage/*` |

The app (`apps/remote-client`) stays the composition root: the shell (`app.ts`: the desktop and mobile navigation with the team picker, the router outlet and the
global dialogs), the route table (`app.routes.ts`), the guards, `CapacitorCloudPlatform` and `NativeShellTexts`. A library that needs the device (native shell or browser,
secure session storage, the system sign-in browser, the workbench view, app lock, notifications) injects `CloudPlatform` from `@pi-kit/remote-platform`; `app.config.ts`
provides the Capacitor or the web implementation, and no library imports `@capacitor/*`. A new Cloud request uses `@pi-kit/remote-cloud-http` from its own domain's `data`
and parses with `@pi-kit/remote-protocol`, which stays the one source of wire schemas. Use `@pi-kit/remote-ui` for components, formatting, global classes
(`cloud-primitives.css`), the address builders (`CloudRoutes`) and the shell notice (`CloudNotices`) used by two or more Cloud domains.

At desktop width every page has the same chrome: one header row (`--cloud-header`, 44 px) with the sidebar switch, the breadcrumb whose last part is the page's only
`h1`, and at the right the role and what the page offers. A page puts its title details and its actions there with `<ng-template pkCloudHeader="details">` and
`<ng-template pkCloudHeader="actions">` (`CloudHeader` in `@pi-kit/remote-ui`); the shell renders them, so a lazily loaded page needs no title bar of its own. The
header stays in place and the page scrolls under it; a session view fills the rest of the window. Page padding and the gap between panels are `--cloud-page` and
`--cloud-gap` in `cloud-primitives.css`. The compact layout and the native apps keep their in-page headings and the computer bar.

At desktop width the shell has two layout choices, each remembered per browser. The navigation collapses to an icon rail like the desktop's sidebar (the switch at the
left of the top bar, or ⌘B / Ctrl+B; `ShellLayout` in the app). A session on a computer can fill the browser tab (the button in the computer bar, or ⌘. / Ctrl+.):
the navigation, the top bar and the computer bar give way to one slim strip with the computer's name, its state and the way back. That choice is `WorkspaceView.focused`
in `@pi-kit/remote-workspace/data`, which the shell and `WorkspacePage` both read; it only applies while a session on a computer is shown at desktop width. Both
shortcuts work while the keyboard is in the Cloud shell, not inside the hosted workbench. The compact layout and the native apps have neither.

#### Routes

Team, computer, session, settings tab and wizard step are in the address, so a reload or a shared link opens the same place. Everything else (drafts, Fleet filters, the
one-time codes of a pending enrollment) stays in the stores and does not survive a reload. Every page is a lazily loaded route component.

| Address | Page | Guard |
| --- | --- | --- |
| `/`, `/?signIn=<result>`, `/#invite=<token>` | No page: restores the session, keeps the sign-in result or the invitation, and redirects to the entry, the invitation, Fleet (browser), Sessions (mobile session) or the personal workspace | `CloudGuards.home` |
| `/sign-in` | The signed-out entry (`pages/sign-in-page`, web and native) | signed out, otherwise home |
| `/invitation` | `InvitationPage` (`remote-teams/feature-invitations`) | signed in with a held invitation |
| `/fleet` | `FleetPage` (`remote-workspace/feature-fleet`) | member of a team, otherwise the personal workspace |
| `/sessions?team=<id>` | `SessionActivityPage` (`remote-workspace/feature-activity`) | member of a team |
| `/workspace`, `/workspace/sessions/<session>` | Personal computers and the first-team cards (`pages/personal-workspace-page`) | signed in |
| `/teams/<team>`, `/teams/<team>/computers/<computer>`, `…/sessions/<session>` | `WorkspacePage` (`remote-workspace/feature-thread`) | member of that team, otherwise Fleet with "Your team access changed" |
| `/teams/<team>/settings`, `/teams/<team>/settings/<tab>` | Team settings with the tabs of Workspace, Runners and Usage (`pages/team-settings-page`) | member of that team |
| `/teams/<team>/add-computer`, `/teams/<team>/computers/<computer>/setup[/<step>]`, `…/extend/<models\|project\|skills>` | `AddComputerPage` (`remote-workspace/feature-add-computer`), a full-window dialog | owner of that team |
| `/setup/desktop#<code>` | Says that the link belongs in the desktop app (`pages/desktop-setup-page`); the code never leaves the fragment | none |
| anything else | redirects to `/` | |

Several addresses of one page share one route (a matcher in `routing/cloud-route-matchers.ts`), so opening another session or tab keeps the page and its state. A page
that composes two domains (the entry with the invitation QR code, Team settings with its slots, the personal workspace with the first-team cards) is a small file under
`apps/remote-client/src/app/pages`, because only the app may import two domains' features; the others live in their feature library. `CloudNavigation` (in the app)
sends a person to the entry when the session ends, home when one begins, and back to Fleet when the account stops listing the team in the address.

The relay serves `index.html` for every `GET` that is not under `/api/`, `/workbench/` or `/workbench-assets/`, is not a probe and has no file extension
(`apps/remote-api/src/app/client-index.ts`), so these addresses can be loaded directly. It compares the address without regard to case or a trailing slash, as
the routes do, so `/readyz/` and `/Api/...` reach their handlers. The page goes out with a Content-Security-Policy that limits images to the relay, `data:` and
`blob:`, forbids plugins and a foreign `<base>`, and lets only the relay frame it; scripts, styles, fonts and connections are not restricted yet. The Capacitor shells use the same path addresses: both platforms serve
`index.html` for a path without an extension, and no identifier in an address contains a dot. `/workbench/<computer>` stays a page of the relay, not of the client.

Stores throw a `CloudProblem` when an action fails, and the caller shows it with the `cloudText` pipe; `error` state on a store describes what is loaded (a team that could
not be opened or refreshed, a stream that reconnects or cannot be read), not the outcome of an action.

Use the versions already pinned in `package.json` and follow the existing [API contract convention](adr/0027-api-contract-zod-swagger-typed-client.md). **Proposed:** before moving any Cloud traffic into native code, test streaming with the WebView's Fetch API on real devices and then choose a native HTTP adapter. [Capacitor Angular integration](https://capacitorjs.com/docs/guides/angular)

## Domain-driven design

Use domain-driven design (DDD) for both new apps. Use the same terms for concepts that cross the boundary, such as environment, device grant and access session. Each app owns models for its own decisions. The shared protocol contains the data exchanged over the network, with mappers at each boundary.

**NestJS.** Within `apps/remote-api/src/<context>/`, keep the domain model and policies in plain TypeScript, application use cases behind the module's public interface, and controllers, database repositories, Keycloak clients and WebSocket gateways at the edges. Application use cases own transaction boundaries and call external systems through ports. Keep the existing execution backend's [module conventions](adr/0034-backend-domain-folders-four-roles.md) for the opt-in host adapter.

| Backend context | Owns |
| --- | --- |
| Identity and organization | Mapping Keycloak principals to local identities, memberships and organization policy. |
| Environment registry | Stable environment identity, ownership, enrollment and transfer. |
| Access | Pairing challenges, device grants and authorization decisions. Redemption is atomic and a revoked grant cannot open a new session. |
| Remote session | Connector presence and ownership, access session lifecycle and dispatch of authorized operations. The relay is a transport adapter within this context. |
| Audit | Recording and querying access and administrative events within the owning organization. |

**Angular.** Follow the existing [domain library convention](adr/0026-domain-structure-and-boundaries.md). Give each context its own routes or feature containers, SignalStores and pure client rules. `api` exposes the context's public interface, `data` maps responses and manages workflows, `feature-*` wires screens, and `ui` renders inputs and emits actions. The access context owns sign-in, pairing and credential lifecycle. Environments owns selection, reachability and capability display. Workspace owns the selected environment's transcript, composer and stream lifecycle. For example, an environment switch invalidates old results in the workspace; NestJS and the host still authorize every operation on the new environment.

Enforce dependencies with Nx scope and type tags for the Angular libraries and import rules for backend modules. Cross-context calls use public APIs or exported use cases. Domain code stays independent of framework, network and persistence adapters. Check these rules in lint and verify domain invariants with focused tests, including pairing redemption, revoked access, cross-tenant dispatch and isolation after switching environments.

## Enrollment and identity

**Shipped:** an owner enrolls a team host from Team settings and receives a one-time-displayed connector key, which the relay stores only as a digest. Personal pairing uses a single-use code shown by the connector and gives a 30-minute in-memory viewer session. Browser sign-in uses the NestJS OIDC exchange (Authorization Code with PKCE S256) and a `__Host-` HttpOnly, `SameSite=Lax` cookie, with an `Origin` check on every write. **Proposed:** the rest of this section, including device-bound host credentials, QR pairing with local approval, renewable device credentials, and native Capacitor sign-in with app links and secure storage.

1. **Register a host.** The owner enables remote access and chooses the service URL. The host generates a persistent environment ID and a host credential stored through the platform secret store. The service binds the credential to that environment and deployment. The host proves possession of its credential when opening the connector. Managed enrollment also requires a short-lived grant issued by an authorized organization administrator. Support disabling remote access locally even during a service outage. Use a single host owner for the environment's session history and data directory.
2. **Pair without an account.** An online personal host requests a short-lived pairing challenge and displays it as a QR code. The challenge is single-use, bound to the service and environment, and redeemed atomically after explicit local approval of the requesting device. Rate limit challenges and redemption. The mobile app stores the resulting renewable device credential in Keychain or Keystore-backed storage and uses short-lived access credentials. Store only digests of opaque device credentials on the service. An unpaired client cannot list hosts. Show paired devices and allow revocation from the host.
3. **Sign in with Keycloak.** Keycloak is the identity provider and brokers enterprise OIDC or SAML where needed. For the browser, NestJS handles the OIDC exchange and issues a secure, HttpOnly session cookie with CSRF protection. For Capacitor, use the system browser and Authorization Code with PKCE S256, returning on a verified app or universal link. Store refresh credentials in native secure storage. Validate issuer, audience, expiry and signatures, and key user records by issuer and subject. NestJS owns app grants and checks them separately from Keycloak identity. [Keycloak administration guide](https://www.keycloak.org/docs/latest/server_admin/index.html) · [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252) · [Capacitor deep links](https://capacitorjs.com/docs/guides/deep-links)

Start with **Keycloak and thin app session handling in NestJS**. Better Auth can consume Keycloak as an OIDC provider. Revisit it if there is a concrete benefit for browser sessions or account lifecycle, and keep Keycloak as the sole identity provider if it is adopted. Pairing and environment authorization belong to pi-kit either way. [Better Auth Generic OAuth](https://better-auth.com/docs/plugins/generic-oauth)

## Operation and reconnect path

**Shipped:** a fixed, Zod-validated operation set (overview, transcript, prompt, stop, approval answer, session activity and session transfer). The relay rechecks the grant before and after dispatch, and prompts and answers carry operation IDs that the connector deduplicates within its replay window. Clients reload a fresh snapshot after reconnecting. **Proposed:** signed per-operation grants verified by the host adapter, project and thread creation, and cursor-based stream resume.

1. The client selects an environment and opens a short-lived access session. NestJS resolves the principal (user or paired device), tenant, environment and current capabilities. The mobile and browser clients see whether the host is online, offline or running an incompatible connector.
2. Each request hits an explicit versioned operation for that environment. Start with listing projects and threads, reading and replaying a transcript, sending a prompt to an existing thread, stopping a run and answering its current approval. NestJS validates the request and its permission, then sends a bounded operation to the connected host. The host adapter verifies the service's short-lived signed grant, environment, operation and resource scope and applies local policy and project trust before calling domain services. Expose a fixed operation set with typed input and output, independently of the desktop API surface.
3. The client receives the backend's existing thread status (NDJSON) and chat events (AG-UI SSE) over HTTPS. The host connection multiplexes requests and streams with protocol versions, request IDs, bounded frames, cancellation and backpressure. Set heartbeat and timeout behavior through the ingress and relay. When the client wakes or changes networks, reopen streams and resume from a host cursor or hydrate a fresh snapshot if the cursor expired. The host keeps running the work while the client is disconnected.
4. Persist idempotency keys alongside mutating operations on the host so a dropped response cannot create a duplicate run. Bind an approval to its interruption ID and let the host atomically accept the first valid answer. Expiry and revocation close subscriptions and block future dispatch. Unsent drafts stay on the client until explicitly sent.

Pi session files and the existing SQLite database remain the execution source of truth. The relay forwards live payloads and does not persist transcripts. PostgreSQL holds identities, memberships, environment ownership, device grants and audit metadata. In `remote-client`, an environment switch cancels in-flight client requests and recreates the connected UI scope. The current `BackendConnection` seam helps with REST, but the renderer's CopilotKit setup captures its endpoint and headers at bootstrap. Give the remote client its own session context across state and transport, rebuilding its chat instance on switch and ensuring both REST and stream reconnects use current credentials. Namespace drafts and replay caches by service, environment and principal.

## Enterprise boundary

- **Ownership and policy.** Bind each managed environment to one organization. Scope every registry lookup, grant, connector route and audit record to that organization. Start with viewer, operator and environment administrator capabilities. A viewer reads; an operator can prompt and respond within the host's policy; an environment administrator manages enrollment and grants. Treat operator access as potentially equivalent to running code under the host service account. Use isolated execution hosts or users for separate trust groups, and retain host project trust and approval gates. Keep terminal, raw filesystem access, arbitrary uploads, computer use and secret/settings routes outside the initial remote API. Render transcripts in a read-only form that does not activate arbitrary embedded tools or origin privileges.
- **Transport trust.** The v1 service terminates TLS and can see live commands and transcripts. It is part of the trust boundary. Keep content and credentials out of relay logs and tracing. Use dedicated host credentials with rotation, small request and stream limits, and narrowly scoped session grants. Keep the existing desktop bearer token on loopback. For customers that cannot delegate content trust to a hosted relay, ship the same service for self-hosting inside their boundary. End-to-end encryption would require a separate design for key enrollment and revocation.
- **Revocation and audit.** Keep app grants in PostgreSQL and enforce them at session establishment and dispatch. On device revocation, membership removal or policy change, expire the affected sessions, stop their streams and fence their queued or in-flight messages before future dispatch. Host-local disable takes effect even without the relay. Already accepted runs remain host-owned and can be stopped explicitly. Audit enrollment, access decisions, policy changes, connection lifecycle and privileged commands with organization, actor, device, environment, operation ID and outcome. Define audit retention independently of workspace data.
- **Deployment.** The relay connects to PostgreSQL over verified TLS with `postgres.js`. A separate migration job applies numbered SQL migrations with a checksum ledger. The runtime login has narrower table-level privileges and the relay verifies the schema and issuer before listening. The supported topology uses one active relay per Cloud database. A dedicated PostgreSQL session holds an advisory lock, and the relay closes its connections if that session loses ownership. Browser sessions are durable in PostgreSQL as described in [Restart and availability](#restart-and-availability). Connector routes, live streams, pairing and in-progress logins stay in the active process. **Proposed:** an HA topology would also need routing to the node holding each connector, revocation fan-out across nodes for live streams, and ownership fencing across nodes. Keep PostgreSQL authoritative for grants, sessions and audit. [Keycloak reverse proxy guidance](https://www.keycloak.org/server/reverseproxy.html)

## Local verification with Docker Compose

The `remote-api:verify-local` Nx target starts a scratch backend and connector on the workstation and the relay, Keycloak, and separate identity and team databases in Docker. The relay and the migration job run from the Cloud image built from `infra/remote/Dockerfile`, and Keycloak runs in production mode from the image digest pinned for the deployment. A migration job applies the Drizzle migrations to an empty team database before the relay starts with its restricted login. The fixture verifies database TLS, the shared HTTPS issuer, browser access, and host connectivity over WSS. It also exercises duplicate relay startup and loss of relay ownership, then checks that the original direct remote path still works. With the relay stopped, it recovers a team owner through the operator command. It then restarts the relay against the same database after the lease loss, after `docker kill`, and after a stop. Each time it checks that a signed-in browser session still works, that signed-out sessions stay revoked, and that only the cookie digest is stored. The fixture uses one relay container and does not test HA. [Docker Compose startup order](https://docs.docker.com/compose/how-tos/startup-order/)

Add a test profile with the real pi-kit backend and connector, an isolated workspace and a deterministic model fixture. Keep the host API bound to loopback in its container and publish only the test ingress. Use separate Compose networks for client/service traffic and the host connector, with the TLS ingress accessible from both. The suite should verify that the client cannot reach the host API directly and that the host connects outbound to the relay. Exercise existing direct access separately through a local or private test endpoint that bypasses the relay. [Docker Compose networking](https://docs.docker.com/compose/how-tos/networking/)

Provide one Nx target to start the stack, wait for migrations and health checks, seed fixtures, run browser and API scenarios, and clean up its containers. Run the same target in CI. The `cloud` workflow runs it on pull requests that change Cloud paths, with the schema drift check, the PostgreSQL-backed relay specs and the hosted workbench (`remote-api:verify-workbench`); on other pull requests its first job reports that nothing Cloud changed and the suite is skipped, so the check never stays pending. The `cloud-nightly` workflow runs `remote-api:verify-workspaces` and `remote-api:verify-runners`. The acceptance scenarios are:

| Scenario | Expected result |
| --- | --- |
| Personal pairing and managed sign-in | Pair a device without signing in. Separately sign in through Keycloak and discover only the environments the user is granted. A managed environment rejects personal pairing when policy forbids it. |
| Tenant and device isolation | Cross-tenant reads, commands and streams are denied. Revocation ends the live stream and blocks the next command. Switching environments drops old stream events and restores the correct draft. |
| Transport, retries and recovery | Valid TLS succeeds and an untrusted certificate is rejected. Browser sessions and sign-out persist across a relay restart. Repeated prompt and approval requests apply only once. **Proposed:** stream a run across a relay restart and replay from a cursor. |
| Existing direct access | An upgraded host with the add-on disabled keeps its direct endpoint, credentials and streams. A direct client can join the same run as a relay client. Relay shutdown or Keycloak unavailability leaves direct control usable. |

The Docker suite covers browser-to-host behavior, service integration and network boundaries. Test native sign-in callbacks, credential storage, WebView streaming and background/resume on physical iOS and Android devices as a separate acceptance check. Verify the internet path from a separate network with the workstation's inbound ports closed.

## Implementation order and acceptance

1. **Scaffold and prove the transport.** Create the two Nx apps and shared contract with their initial domain boundaries. Bring up the local Compose stack. Pair one client and stream a thread through the outbound connector, then verify the existing direct path with the add-on disabled.
2. **Complete personal remote control.** Add prompt, stop, approval, replay, connection states, per-device revocation and host service packaging for the first supported OS. Confirm Electron can close during a run, a phone can reconnect after switching Wi-Fi to cellular, and retries cannot send or approve twice. Confirm a revoked device loses both existing streams and future access.
3. **Ship a managed pilot.** Add Keycloak login and organization enrollment, SSO-only policy, roles and audit export. Verify cross-tenant denial for reads, commands and streams, removal of an active member, and an administrator switching a host from personal to managed. Exercise the self-hosted deployment and test recovery across service restarts. Add redundant relay routing and capacity targets before promising an HA service.

At each milestone, run the relevant Compose scenarios and the existing direct client's connection, prompt, event stream, approval and replay flows. Include disabling the relay during a shared run before shipping personal remote control.

The first implementation should prove one host, one phone and durable reconnection. Broader workspace controls should extend the same typed operation and authorization boundary once the pilot is dependable.

## Follow-up

- **Team archival.** Not implemented. Owner-controlled archival needs an audited state on the team that every grant check reads, so archived teams get no new Cloud access, connector routes, prompts, transfers or usage email. It also needs runner queued and running jobs cancelled and fenced, runner enrollment and leases refused, live streams ended, and a defined retention for audit and usage. Hard deletion stays out of scope until retention is defined.
- **Ownership.** Teams have exactly one owner. Co-owners and organization administrators would need their own roles and audit, and are not planned here.
- **Physical devices and HA.** Native session integration, renewable pairing and multi-relay operation each need their own design and device or failover acceptance runs before they are described as supported.
