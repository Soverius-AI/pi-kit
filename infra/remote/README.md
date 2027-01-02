# pi-kit remote add-on

With Keycloak and a team database configured, the relay serves a browser workspace for all the remotes a user can access. Fleet shows connection status across teams and opens waiting threads directly. The Sessions pane uses the desktop search and session rows and groups sessions by the project names reported by the selected host. An owner or operator can send prompts, stop runs and answer approval dialogs on a host that has enabled remote commands.

The add-on stays opt-in. The desktop and direct remote paths start as before. The separate connector uses the existing backend token on loopback and connects to the relay over WSS. The browser connects to the relay over HTTPS. Both network connections validate TLS. Personal pairing works independently of teams and defaults to viewing only.

## Verify locally

From the repository root, with Node 26 LTS, pnpm, OpenSSL and Docker Compose available, run:

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm exec nx run remote-api:verify-local
```

The target builds the Cloud image from [Dockerfile](Dockerfile) and runs the relay and the migration job from it, beside Keycloak in production mode, its database and a separate team database in Docker. Keycloak and PostgreSQL run the image digests pinned in [compose.coolify.yaml](compose.coolify.yaml). Set `PI_KIT_CLOUD_IMAGE` to verify an image you have already built. A local scratch pi-kit backend uses a deterministic model fixture. The suite applies the Drizzle migrations to an empty team database and verifies TLS, runtime permissions, and relay ownership. It also covers Keycloak admission, personal pairing, cross-team denial, key rotation, policy enforcement, command audit, session activity and transfer, owner handover and operator recovery, direct access with the relay stopped, the mobile Keycloak handoff and team isolation, and browser sessions and sign-out across a graceful stop and a killed relay. The stack and scratch data are removed at the end.

Run `pnpm exec nx run remote-api:verify-workbench` to check the hosted workbench on the same stack: the desktop workbench opened through Cloud, an image attachment, owner-only Rooms with live replies and reload, workspace-scoped access, opt-in session recording and the one-time native workbench handoff. The `cloud` workflow runs both targets on pull requests that change Cloud code.

Run `pnpm exec nx run remote-api:verify-desktop` with a graphical session to exercise desktop sign-in and Unified view against local Keycloak and two enrolled team computers. It verifies the browser sidebar across both hosts, switching between threads, pinning and the saved view preference. It mounts the pi-kit theme, verifies the Google broker redirect without contacting Google, then uses a fixture account to open the remote thread inside the desktop window.

On macOS or Linux, run `pnpm exec nx run remote-api:verify-acp-inbox` to test two simultaneous ACP permissions on a linked desktop. The local Cloud workbench approves the frontend request, reloads, and denies the backend request. The test checks the dialog and native option ID for each process and verifies that each receives one prompt and one reply. The Codex and Claude Code presets use the repository's fixture agent in temporary projects. No provider account is needed.

Add `--manual` to open Chromium with both decisions pending. Close the test window to stop the stack and discard the temporary projects.

The mobile fixtures scan the invitation QR code through a simulated camera, sign in through Keycloak, and verify that **Sessions** opens with the invited team selected. The Docker suite also verifies that mobile session renewal survives a relay restart.

## Use pi-kit on mobile

Open **pi-kit Remote** and choose **Open pi-kit host** to use an existing computer over the private phone gateway.
Paste the pairing link from **Settings → Remote access** and have the computer owner approve the device. The app
reopens that computer's pi-kit workbench in an in-app view. **Sign in to pi-kit Cloud** connects team workspaces
through their enrolled Cloud connectors.

Cloud workspaces running the current connector can open the same pi-kit workbench. The relay checks team
membership for reads, role and host control for writes, and supplies the effective team policy for each agent
run. The browser and app receive session data over the relay without receiving the backend credential or team
provider keys.

Update the relay, workbench bundle, connector and backend together for Rooms. The relay limits room access to
team owners. The connector lists only rooms hosted on the enrolled computer. Host settings and team policy
must allow Rooms. Queued Cloud prompts keep their model policy in memory. After a backend restart, review and
retry them to authorize a fresh run.

In a signed-in browser, the Cloud workbench turns on **Unified view** when the account lists more than one computer.
Change it from the thread filter or the computer switcher. The browser remembers the choice. Opening a thread
keeps the machine groups, search and sidebar in place. Mobile workbench tickets remain scoped to one computer.

Use **+** beside an approved Cloud project to start a thread on that computer, even if the project is empty.
The host resolves the project and checks trust, the default model and team policy. Folders that appear only
in older thread previews do not grant permission to create new sessions.

Unified view uses the same permissions for thread actions. On computers with control enabled, owners and
operators can pin, rename, archive, restore, fork and clone sessions. A connector that advertises session
deletion also accepts a confirmed delete. Both the relay and connector check the target. These commands
keep the working directory and branch on the host. Viewers can open sessions without changing them.

Team owners can enable recording in **Team settings → Policy → Session history**. Managed hosts then send
redacted pi-kit transcript snapshots for analysis, even without an open viewer. Saved messages are encrypted
with the team keyring. Team members can download JSON from Session history. Stopping recording halts uploads
and preserves saved history. Owners can delete one saved conversation or clear the team's entire history,
including sessions outside the most recent 100. This erases the transcript, title, computer name and time.
Cloud keeps the team, computer and thread IDs to prevent subsequent uploads from restoring deleted content.
The original sessions stay on their computers. New sessions still follow the team's recording setting.
An archive marks its snapshot as truncated when a conversation exceeds the recording limit.

## Open pi-kit Cloud from desktop or mobile

- On desktop, open **Settings → Remote access → pi-kit Cloud**. Enter your organization’s HTTPS Cloud URL and select **Open pi-kit Cloud**. Sign in with Keycloak in the Cloud window. Fleet lists your teams’ remotes and their connection status.
- On Android or iOS, open **pi-kit Remote** and paste the invitation link into **Invitation link or Cloud URL**. If the invitation is open on another screen, select **Show invitation QR code** there and **Scan invitation QR code** in the app. The app scans the code on the device and fills in the Cloud address. You can also enter the Cloud URL directly.
- Select **Sign in with your work account** and use the invited email address. After sign-in, accept the invitation to open the team's **Sessions** or see how to get started if the team has no computers yet. **Pair with a host** is available on the welcome screen for accountless access.

Both apps remember the Cloud address. Mobile stores the signed-in session in Keychain on iOS and in encrypted, Keystore-backed storage on Android. The Cloud and identity provider certificates must be trusted by the device. Mobile sign-in uses the same Keycloak client and callback as browser sign-in and requires a Cloud relay that supports the mobile handoff.

On a Cloud deployment with registration enabled, choose **Create an account** on the welcome screen or on the invitation screen. Keycloak verifies the email address before Cloud opens the workspace. On **Set up your workspace**, choose **Create team** to add your first computer, or **Use invitation link** to review and join an existing team. If you started from an invitation, verify your email in the sign-up tab to continue directly to the invitation. You can also reopen the original invite or paste it into Cloud after signing in.

A mobile work session starts with a 30-minute lease. While the app is active, it can renew the lease for up to eight hours from sign-in. If the lease expires while a session draft is open, the app can recover the draft in memory after you sign back in to the same Cloud with the same account.

## Manage account security

On the Cloud website, open **Account security** in the sidebar. Under **Signing in**, set up a passkey on your device or scan the authenticator app QR code and enter the six-digit code. A configured authenticator app is required on subsequent password sign-ins.

Existing Keycloak realms can enable passkeys in **Authentication → Policies → WebAuthn Passwordless Policy**. Use the Cloud hostname as the relying party ID, require user verification and discoverable credentials, and enable the **Webauthn Register Passwordless** action. Keep **Configure OTP** available and the **OTP Form** enabled in the browser's conditional second-factor flow. These settings let each user enroll from their account.

For Google sign-in, create a Google OAuth **Web application** client with the redirect URI `https://<cloud-host>/identity/realms/pi-kit/broker/google/endpoint`. Add it as the Keycloak **Google** identity provider with alias `google`. Keep the default **first broker login** flow so existing accounts require explicit linking and verification before reuse. Keep the client secret in Keycloak's vault: set it as the `PI_KIT_KEYCLOAK_GOOGLE_CLIENT_SECRET` release secret and enter `${vault.googleClientSecret}` as the provider's client secret. With `compose.coolify.yaml`, Keycloak writes the vault at each start from that secret and from `PI_KIT_KEYCLOAK_SMTP_PASSWORD`, which the realm's SMTP settings reference as `${vault.smtpPassword}`. Leave **Trust email** off so Cloud keeps its verified-email requirement, and use a post-login flow that challenges users who already enrolled an authenticator app.

## Build the Capacitor app locally

- Android (JDK 21 and Android SDK 36) — `pnpm exec nx run remote-client:cap-build-android` produces `apps/remote-client/android/app/build/outputs/apk/debug/app-debug.apk`. Install the debug APK on a test device or emulator with `adb install -r`.
- iOS 17 or later (macOS and Xcode) — `pnpm exec nx run remote-client:cap-build-ios` produces `dist/apps/remote-client-ios/Build/Products/Debug-iphonesimulator/App.app`. To sign and run on an iPhone, open `apps/remote-client/ios/App/App.xcodeproj` in Xcode and select a signing team.

Each target builds and copies the shared Angular client and syncs the Capacitor plugins for its platform. Use `pnpm exec nx run remote-client:cap-sync` to sync both projects before building in Android Studio or Xcode.

### Build with Fastlane

Install the workspace's pnpm dependencies and use Ruby 3.3 or later with Bundler. iOS builds require macOS and Xcode. For Android, set `JAVA_HOME` to your JDK 21 installation and `ANDROID_HOME` to your Android SDK 36 installation.

Run the lanes from `apps/remote-client`.

```sh
bundle install
bundle exec fastlane ios build build_number:1
bundle exec fastlane ios simulator
bundle exec fastlane android build version_code:1
bundle exec fastlane android apk
```

Each lane builds the Angular client and syncs Capacitor for its platform. The iOS `build` lane produces an unsigned device archive. The Android `build` lane produces an AAB, and `apk` produces an installable debug APK. Find the artifacts under `dist/mobile-fastlane` at the workspace root.

### Prepare a beta build

- **Apple TestFlight** — Set `PI_KIT_IOS_TEAM_ID` to the Apple Developer team authorized for `ai.soverius.pikit.remote`. With the distribution certificate and provisioning profile available to Xcode, run `bundle exec fastlane ios release build_number:2` from `apps/remote-client`. Use an unused build number for each upload. The profile needs the Push Notifications entitlement. The lane exports `dist/mobile-fastlane/ios/release/pi-kit-remote.ipa` for upload to App Store Connect.
- **Google Play internal testing** — Supply `PI_KIT_ANDROID_UPLOAD_KEYSTORE` as an absolute path, along with `PI_KIT_ANDROID_UPLOAD_STORE_PASSWORD`, `PI_KIT_ANDROID_UPLOAD_KEY_ALIAS`, and `PI_KIT_ANDROID_UPLOAD_KEY_PASSWORD`, from the release secret store. Run `bundle exec fastlane android build version_code:2` with an unused version code. The lane signs `dist/mobile-fastlane/android/pi-kit-remote.aab` when the signing credentials are present. Keep the upload keystore outside the checkout.

For Android builds that use push notifications, provide the Firebase app configuration at `apps/remote-client/android/app/google-services.json` before running Fastlane.

For platform-sized team screenshots with seeded test data, set `PI_KIT_STORE_CAPTURE_DIR` to an absolute output directory and run `node infra/remote/verify-local.mjs --phone-web` after building the remote client, relay and renderer. The mobile fixture writes separate App Store and Google Play phone screenshots.

## Release pi-kit Cloud with a tag

Push a tag named `cloud-v<version>` from the commit to release. The version has three numbers.

```sh
git tag cloud-v1.0.1
git push origin cloud-v1.0.1
```

The `cloud-release` workflow then does the rest:

1. **Preflight.** It reads the version from the tag and stops with one line per missing setting.
2. **Build and verify.** It builds [Dockerfile](Dockerfile) once from the tagged commit, with the workspace installer bundle, and runs the schema drift check, the PostgreSQL relay specs, `remote-api:verify-local` and `remote-api:verify-workbench` against that image.
3. **Publish.** It pushes the verified image to `ghcr.io/soverius-ai/pi-kit-cloud:<version>` and records its digest in the run summary.
4. **Deploy.** It replaces the Coolify service's compose file with [compose.coolify.yaml](compose.coolify.yaml) from the tagged commit, sets the settings below and `PI_KIT_CLOUD_IMAGE` to `ghcr.io/soverius-ai/pi-kit-cloud:<version>@sha256:<digest>` (creating any variable the service does not have yet), asks Coolify to pull and restart the service, and waits up to ten minutes until `https://<host>/healthz` reports the version and `/readyz` answers. The job fails otherwise. Nothing about the service has to be changed by hand in Coolify.

A manual run (**Actions → cloud-release → Run workflow**, with a version) builds, verifies and publishes the image and deploys nothing. It refuses a version whose tag already names another commit.

| Setting | Kind | Value |
| --- | --- | --- |
| `COOLIFY_URL` | Secret | Base URL of Coolify. The desktop release already uses it. |
| `COOLIFY_TOKEN` | Secret | Coolify API token with the `write` and `deploy` permissions, scoped to the Cloud project; the desktop release deploys remote.pi-kit.dev with its own `COOLIFY_ONBOARDING_TOKEN`. With `read` and `read:sensitive`, the run summary also names the image it replaced. |
| `COOLIFY_CLOUD_UUID` | Secret | UUID of the Cloud Docker Compose service in Coolify. |
| `PI_KIT_CLOUD_DOMAIN` | Variable | Public Cloud hostname. Set on the Coolify service by the workflow. |
| `PI_KIT_REMOTE_TRUSTED_PROXIES` | Variable | Traefik's address on the shared Coolify network. Set on the service by the workflow. |
| `PI_KIT_KEYCLOAK_GOOGLE_CLIENT_SECRET`, `PI_KIT_KEYCLOAK_SMTP_PASSWORD` | Secrets | Client secret of the Google sign-in client and the password of Keycloak's SMTP server. Set on the service by the workflow; Keycloak writes them into its vault at each start. |
| `PI_KIT_REMOTE_PRIVACY_URL` | Variable, optional | Privacy policy address shown in the Cloud client. |
| `PI_KIT_REMOTE_OIDC_ADMIN_URL`, `PI_KIT_REMOTE_OIDC_ADMIN_CA_FILE` | Variables, optional | Keycloak admin address and CA file for account deletion; see [Let people delete their account](#let-people-delete-their-account). Set them only after the relay's client has the `manage-users` role. |
| `PI_KIT_REMOTE_OIDC_REGISTRATION_ENABLED` | Variable, optional | `1` shows **Create account** on the Cloud's sign-in page. Keycloak's realm must allow sign-up too; new accounts get the realm's default groups (**Cloud members** and **Cloud team creators**), so they can create their own teams and join others by invitation. |
| `cloud-production` | Environment | The deploy job runs in it. Add required reviewers there to approve each deployment. |

Keep the three secrets at repository level so that preflight can check them. Optional variables that are not set leave the service's current value alone. Secrets of the relay, Keycloak and the databases stay in `/data/pi-kit-cloud` on the server and never pass through the workflow.

The server pulls the image itself. A package that the workflow creates is private, so sign the server in once as the user Coolify connects with: `docker login ghcr.io` with a GitHub token that has `read:packages`. A public package needs no sign-in.

### What a deployment does

Coolify recreates every container of the service, so Cloud is unavailable for about one to two minutes while Keycloak starts. The previous relay stops first. The migration job then runs from the new image, and the relay starts only after it succeeds. Connectors and browsers reconnect by themselves.

If the migration fails, the relay stays stopped and Cloud is down until a working image is deployed. A failed migration is rolled back in the database, so the previous image starts again.

### Roll back

Open the `cloud-release` run of the previous tag and re-run its `deploy` job. It deploys the image that run verified, by digest. You can also set `PI_KIT_CLOUD_IMAGE` in Coolify to the previous reference from that run's summary and restart the service with **Pull latest images**.

A rollback is safe only while the database schema is unchanged. Once a release has applied a migration, an older image refuses the newer schema and its relay does not start. Restore the Cloud database from a backup taken before that release, or fix forward with a new tag.

## Deploy a local build with Coolify

Use this route when GitHub Actions or the registry is unavailable. Build the relay and browser client from the checkout, then package their outputs for the deployment server's CPU architecture.

```sh
pnpm exec nx run-many -t build -p remote-api remote-client renderer backend remote-connector
node infra/workspace/package-install.mjs
docker build --platform linux/amd64 --provenance=false -f infra/remote/Dockerfile -t pi-kit-cloud:beta dist/apps
docker image save pi-kit-cloud:beta | gzip -c | ssh your-coolify-server 'docker image load'
```

In Coolify, set `PI_KIT_CLOUD_IMAGE` to the loaded image and `PI_KIT_CLOUD_PULL_POLICY` to `never`, then restart the service. Remove `PI_KIT_CLOUD_PULL_POLICY` again before the next tag release. An image built this way reports no version on `/healthz`.

## Prepare the Coolify server

Run [init-coolify.py](init-coolify.py) as root on the deployment server, next to the three files it reads. Pass your public hostname with `--domain`. It provisions certificates and credentials under `/data/pi-kit-cloud`, installs the database role setup from [database-roles.sql](database-roles.sql) and [pg_hba.conf](pg_hba.conf), and prepares a Keycloak realm import with verified email and group claims. Rerunning the script keeps existing credentials and certificates. Use the same hostname and host directory in the script and in Coolify.

```sh
tar -C infra/remote -c init-coolify.py database-roles.sql pg_hba.conf traefik.coolify.yaml |
  ssh your-coolify-server 'dir=$(mktemp -d) && tar -x -C "$dir" && python3 "$dir/init-coolify.py" --domain cloud.example.com; rm -rf "$dir"'
```

Build the Keycloak themes with `node infra/remote/build-keycloak-theme.mjs` and copy the `pi-kit-cloud` directory from `dist/apps/remote-identity/themes` to `/data/pi-kit-cloud/keycloak/themes` on the deployment server. The Compose service mounts the theme directory read-only. For an existing realm, set both **Login theme** and **Account theme** to **pi-kit-cloud** under **Realm settings → Themes** over private administration access.

In Coolify, use a **Docker Compose Empty** service with [compose.coolify.yaml](compose.coolify.yaml). Set `PI_KIT_CLOUD_IMAGE` to a released image such as `ghcr.io/soverius-ai/pi-kit-cloud:1.0.1` (each tag release then replaces it), `PI_KIT_CLOUD_DOMAIN` to the public hostname, and `PI_KIT_REMOTE_TRUSTED_PROXIES` to Traefik's address on the shared network. All three are required. The stack starts two PostgreSQL services with independent named volumes, runs the Cloud migration once, and starts Keycloak and the relay. Each app uses its own database role, and migrations use a separate login. Keep `/data/pi-kit-cloud` alongside the database volumes when moving or restoring this deployment, since it holds the team keyring and identity client secret.

Copy the CA certificate from `/data/pi-kit-cloud/pki/ca.pem` to `/data/coolify/proxy/pi-kit-cloud-ca.pem`. `init-coolify.py` renders [traefik.coolify.yaml](traefik.coolify.yaml) for your hostname to `/data/pi-kit-cloud/proxy/pi-kit-cloud.yaml`. Add that file's contents under **Servers → Proxy → Dynamic Configurations**. Traefik obtains the public certificate and verifies the upstream certificates of both services. The public route exposes the pi-kit realm and its sign-in assets. Use private server access for Keycloak administration.

Store the SMTP URL in a relay secret file and set `PI_KIT_REMOTE_SMTP_URL_FILE` to its path inside the container, such as `/run/pi-kit/secrets/smtp-url`. Set `PI_KIT_REMOTE_MAIL_FROM` to the sender approved by the mail provider. Configure SMTP in the Keycloak realm too if Keycloak should send email verification and password messages.

### Enable self-service registration

1. Configure and test SMTP under **Realm settings → Email** in Keycloak. This sends email verification. Configure the relay’s SMTP settings too so team owners can send invitations.
2. Under **Realm settings → Login**, enable **User registration**, **Email as username**, and **Verify email**. Keep duplicate email addresses disabled.
3. Configure the realm’s default groups to include **Cloud members** and **Cloud team creators** so new accounts can create their own team. Joining an existing team still requires an invitation. On a fresh host, `init-coolify.py --enable-registration` sets these realm defaults in the import file. Change the settings in Keycloak directly for an existing realm.
4. Set `PI_KIT_REMOTE_OIDC_REGISTRATION_ENABLED=1` on the relay and redeploy it. This exposes **Create an account** on the Cloud welcome screen. Complete a sign-up with a new email address and verify that it reaches **Set up your workspace**.

Check `/readyz`, the realm discovery endpoint under `/identity/realms/pi-kit/.well-known/openid-configuration`, and the invitation flow before testing on a physical device.

### Let people delete their account

Every signed-in person can delete their Cloud account from the account page, and both app stores require it. The relay removes the account, its memberships, sessions, push devices and the invitations addressed to it, deletes the teams the person owns the same way **Delete team** does, and replaces the person's account ID with `deleted-account` in the audit, usage and runner records of the teams that remain. It asks for the account's email address and for a sign-in that is at most five minutes old.

The relay can delete the sign-in account in Keycloak in the same step. This gives the relay's client one added privilege, so it is off until you configure it:

1. Give the relay's client a service account with the `manage-users` role of the `realm-management` client and no other role. `init-coolify.py` writes this into the realm import of a new host. For a realm that already runs, open the client **pi-kit-remote** over private administration access, turn on **Service accounts roles** under **Settings → Capability config**, then assign `manage-users` under **Service accounts roles → Assign role → Filter by clients**. Keycloak has no permission for deleting alone, so this role is broader than the relay's use of it: whoever holds the client secret can also create users in this realm, change their email address and groups, set their password and end their sessions. It can't grant administrator roles or reach other realms. The relay only reads and deletes the one user who confirmed the deletion. It requests a token for each call and neither stores nor logs it. Keep the client secret as closely held as the Keycloak administrator password, and leave the admin address unset if you don't want the relay to hold this privilege.
2. Set `PI_KIT_REMOTE_OIDC_ADMIN_URL` on the relay to the admin address of the realm. The public route doesn't expose the admin API. In the Coolify stack the relay reaches Keycloak on the internal `identity-admin` network: use `https://pi-kit-identity.internal:8443/identity/admin/realms/pi-kit` and set `PI_KIT_REMOTE_OIDC_ADMIN_CA_FILE=/run/pi-kit/tls/ca.pem`.
3. Redeploy the relay, sign in with a test account and open the deletion page. It states whether the sign-in account is deleted too.

Without the admin address, with another identity provider, or when the role is missing, the relay deletes the Cloud data only and says so before the person confirms. The sign-in account then stays at the identity provider, and signing in again creates an empty Cloud account.

The relay deletes the Cloud data first and the sign-in account second. If Keycloak doesn't answer, the person is told that the sign-in account follows, the relay refuses that account's sign-in, and it retries every minute and at each start until Keycloak confirms. Deleting the Keycloak user also removes its link to an external provider such as Google. It doesn't touch the Google account.

Set `PI_KIT_REMOTE_PRIVACY_URL` to the HTTPS address of your privacy policy. The Cloud website and the mobile app link to it before and after sign-in.

### Renew the internal certificates

`init-coolify.py` prints when each internal certificate and the deployment CA expire. The certificates of the relay, Keycloak and both databases are valid for 825 days, the CA for ten years. Before a certificate expires, rerun the script with `--renew` and the same `--domain`:

```sh
tar -C infra/remote -c init-coolify.py database-roles.sql pg_hba.conf traefik.coolify.yaml |
  ssh your-coolify-server 'dir=$(mktemp -d) && tar -x -C "$dir" && python3 "$dir/init-coolify.py" --domain cloud.example.com --renew; rm -rf "$dir"'
```

It reissues the four certificates from the existing CA with their existing private keys and changes nothing else: passwords, the team keyring, the realm import and the proxy configuration stay as they are. Restart the stack in Coolify afterwards so the relay, Keycloak and both databases load the new certificates. Traefik trusts the CA, which does not change, so its configuration needs no update.

## Mobile App lock

Open **App lock** from the welcome screen or **Account and workspace**. Turn it on and confirm with Face ID,
Touch ID, or your Android device biometrics. After you leave pi-kit or reopen it, tap **Unlock**. If biometrics
are unavailable at unlock time, use your device PIN or passcode. App lock also covers the workbench when you
pair directly with a computer.

App lock protects the app on that device. Signing in to Cloud still uses your organization's normal sign-in.
Android 12 and earlier protect the app window from screenshots while App lock is on so the app stays private in Recents.

## Mobile session notifications

In the mobile app, open **Account and workspace → Notifications → Enable alerts** and allow notifications
when the device asks. Pi and ACP sessions can both send alerts for questions and approvals in the Inbox.
Tap an alert to open the waiting session and respond. The status **Alerts are on, including when the app is closed**
confirms that Cloud has registered the device for background alerts.
If push registration fails, local alerts work while the app is connected to a Cloud workspace.
Paired relays with remote control enabled support local alerts while connected.
The private phone gateway runs in an isolated view. Its sessions are outside the mobile notification feed.

For background delivery, update the Cloud relay and its workspace connectors. Check that an unauthenticated
`GET /api/remote/cloud/notifications` returns `401`. A `404` means the deployed relay does not serve the notification API.
The relay uses the team
database and keyring to store encrypted delivery tokens. Each delivery checks current team membership,
verified email and remote-control access. Alerts contain a generic message, the Cloud origin and session
routing IDs. They expire at the push provider after five minutes. Installations refresh on app use, expire
after 30 days without refreshing, and are removed on sign-out. After session expiry, sign in again to answer.

- **iOS** — Enable Push Notifications for `ai.soverius.pikit.remote` in Apple Developer and use a provisioning
  profile with the corresponding entitlement. Mount an APNs token-signing key and set
  `PI_KIT_REMOTE_APNS_KEY_FILE`, `PI_KIT_REMOTE_APNS_KEY_ID` and `PI_KIT_REMOTE_APNS_TEAM_ID`.
  Use `PI_KIT_REMOTE_APNS_ENVIRONMENT=development` for development-signed devices.
  TestFlight and App Store builds use the default `production` environment.
- **Android** — Register `ai.soverius.pikit.remote` under the Firebase project and put its
  `google-services.json` in `apps/remote-client/android/app/` before building. Enable the Firebase Cloud
  Messaging API, grant a dedicated relay service account `roles/firebasecloudmessaging.admin` on that
  Firebase project, and set
  `PI_KIT_REMOTE_FCM_SERVICE_ACCOUNT_FILE` to the mounted JSON secret.
- In Coolify, put deployment secrets under the relay's mounted secrets directory and use their container paths
  under `/run/pi-kit/secrets/`. Run the migration and deploy the relay. Verify with a controlled team session
  on each physical-device beta. Enable alerts, close the app, trigger an approval, and tap the delivered alert.
  Confirm that the waiting session opens and accepts your answer.

## Connect to a development relay

The Compose file takes `PI_KIT_REMOTE_TLS_DIR` containing `cert.pem` and `key.pem`, and `PI_KIT_REMOTE_CONNECTOR_KEY` containing a random 32-byte base64url value. The relay runs as UID 1000 and needs read access to both files. Build `remote-api`, `remote-client` and `renderer`, then run `docker compose -f infra/remote/compose.yaml up -d --build` with those variables set. Compose builds the Cloud image from the same [Dockerfile](Dockerfile) as a deployment. Get the local address with `docker compose -f infra/remote/compose.yaml port remote-api 8443`.

Build `remote-connector` and run `node dist/apps/remote-connector/main.cjs --pair` on the execution host. Supply the same connector key, the relay's HTTPS origin as `PI_KIT_REMOTE_URL`, and the localhost backend's `PI_KIT_PORT` and `PI_KIT_TOKEN`. Use a trusted certificate or set `NODE_EXTRA_CA_CERTS` to your development CA for the connector process. Open the HTTPS address in the browser and enter the newly generated pairing code. Codes are single use. Paired viewer sessions expire after 30 minutes or when the relay restarts.

## Enable browser sign-in on a relay

In Keycloak, create a confidential OIDC client with Standard Flow enabled, PKCE S256 required and the exact callback `https://your-relay.example/api/remote/auth/callback`. Configure the relay with these values:

| Variable | Value |
| --- | --- |
| `PI_KIT_REMOTE_PUBLIC_URL` | The relay's browser origin, such as `https://your-relay.example`. |
| `PI_KIT_REMOTE_OIDC_ISSUER` | The Keycloak realm's HTTPS issuer URL. |
| `PI_KIT_REMOTE_OIDC_CLIENT_ID` | The confidential client's ID. |
| `PI_KIT_REMOTE_OIDC_CLIENT_SECRET` | The confidential client's secret, injected from the deployment's secret store. |
| `PI_KIT_REMOTE_OIDC_VIEWER_SUBJECTS` | Comma-separated Keycloak `sub` values permitted to view this relay's host. Use the user's stable subject ID. |
| `PI_KIT_REMOTE_OIDC_REQUIRED_GROUP` | Optional exact Keycloak group path required for Cloud sign-in, such as `/Cloud members`. |
| `PI_KIT_REMOTE_OIDC_TEAM_CREATOR_GROUP` | Optional exact Keycloak group path required to create teams. Admitted accounts can still join teams by invitation from an owner. |
| `PI_KIT_REMOTE_OIDC_REGISTRATION_ENABLED` | Set to `1` once the Keycloak realm supports sign-up, default group assignment and email verification. Requires OIDC and a team database. |
| `PI_KIT_REMOTE_OIDC_ADMIN_URL` | Optional HTTPS admin address of the Keycloak realm, such as `https://keycloak.internal:8443/admin/realms/pi-kit`. When set, deleting a Cloud account also deletes the Keycloak user. The client's service account needs the `manage-users` role of `realm-management`. Requires a team database. |
| `PI_KIT_REMOTE_OIDC_ADMIN_CA_FILE` | Optional CA bundle for the admin address when it uses an internal certificate. |
| `PI_KIT_REMOTE_PRIVACY_URL` | Optional HTTPS address of the privacy policy. The client shows it on the sign-in and account pages. |
| `PI_KIT_REMOTE_BROWSER_SESSION_LIMIT` | Concurrent browser sessions per relay, from 4 to 10,000. Defaults to 512, with up to four sessions per account. Personal pairing has its own capacity. |
| `PI_KIT_REMOTE_TRUSTED_PROXIES` | Optional comma-separated proxy IPs or CIDRs trusted to forward the client IP for sign-in limits. Set it to the actual ingress addresses when a reverse proxy sits in front of the relay. |

Keycloak and the relay must be reachable over HTTPS with trusted certificates. Open the relay URL, select **Sign in with Keycloak**, and use an allowed account. The relay's session stays in an HttpOnly cookie for up to 30 minutes. **Sign out** ends the pi-kit session. Keycloak may retain its own SSO session. Leave `PI_KIT_REMOTE_OIDC_ISSUER` unset to use pairing by itself.

With a team database, the relay also records each browser session in PostgreSQL as the SHA-256 digest of its cookie, the account's subject and sign-in flags, the verified email address if one was collected, and the fixed expiry. The cookie value is never stored. At startup against the same database, the relay applies its current viewer and mail settings to each stored session and keeps eligible sessions until their original expiry. Keycloak groups are checked again at the next sign-in. Sign-out and the replacement of a session at a new sign-in remove the record before the relay responds. If PostgreSQL is unavailable, sign-in fails, and sign-out ends the session on the running relay and asks the user to try again. Sign-ins that were in progress during a restart, paired sessions, and live streams don't survive it. The browser workspace reconnects its streams, and a user whose sign-in was interrupted selects **Sign in** again. Without a team database, every restart signs users out.

When using either group setting, configure a Keycloak Group Membership mapper that includes full group paths in the signed ID token's `groups` claim. Cloud checks the group at sign-in and checks pi-kit team grants on access and command requests.

## Set up the cloud workspace

Provision a Cloud PostgreSQL database separate from Keycloak's database. Create a migration login that owns the Cloud schema and tables and a restricted runtime login with database access. The runtime login must lack `CREATE` privileges on `public`. If PostgreSQL grants `CREATE` on `public` to `PUBLIC` in the Cloud database, revoke that grant. For an existing installation, transfer ownership of the Cloud tables and their sequences to the migration login and back up the database before upgrading.

1. Stop the active relay for this database. Run `node dist/apps/remote-api/main.js --migrate` with `PI_KIT_REMOTE_MIGRATION_DATABASE_URL`, `PI_KIT_REMOTE_OIDC_ISSUER`, and `PI_KIT_REMOTE_RUNTIME_DB_ROLE` set. The migration upgrades the schema and grants the runtime role table-level permissions. Repeating the command verifies already-applied migrations by checksum.
2. Start the relay with `PI_KIT_REMOTE_DATABASE_URL` using the runtime login. The relay verifies the schema and issuer at startup. Both database logins use certificate and hostname verification. Set `PI_KIT_REMOTE_DB_CA_FILE` to the mounted CA bundle if PostgreSQL uses a private CA. Use direct PostgreSQL connections or session-mode pooling so the relay can hold its advisory lock for the lifetime of the database session.
3. Configure `PI_KIT_REMOTE_TEAM_KEYRING` before managing provider credentials. Store the database URLs, confidential OIDC client secret, connector key and keyring in the deployment's secret store. Each of these settings supports a `_FILE` form with a path to a mounted secret, in place of its inline value.

Check `/readyz` for traffic readiness and `/healthz` for process liveness. `/healthz` also reports the released version of an image built by the release workflow. The deployment supports one active relay per Cloud database. A second relay refuses to start, and the serving relay closes its connections if it loses the database lock. A replacement relay starts once PostgreSQL has ended the previous relay's lock session, then loads current browser sessions before it accepts requests. Connectors and browser streams reconnect to it. This recovery procedure applies to a single relay. Requests fail until the replacement relay starts.

The schema is defined in the relay's `*.schema.ts` files and applied from generated Drizzle migrations in `apps/remote-api/drizzle`. To upgrade, stop the relay, run `--migrate`, then start the upgraded relay. The relay refuses to start on a database whose applied migrations do not match its bundled ones. Each team has exactly one owner, and browser sessions are stored in the same database.

## Onboard a team

1. Sign in with your work account and verify your email. To join an existing team, open the invitation and select **Join team**. Cloud opens the invited team and opens its session automatically when the connected computer has just one. For teams with several connected computers, Cloud opens **Sessions** filtered to the invited team.
2. After creating a team, choose **Set up a computer**. Name the computer, select **Continue**, then use **Copy connector setup** on the computer running pi-kit. The setup includes the relay URL, host ID, and connector key. Connect each backend instance to its owning team and use separate backend profiles and data directories for separate trust groups.
3. Give both the connector and the host backend the enrollment’s `PI_KIT_REMOTE_HOST_ID`, `PI_KIT_REMOTE_CONNECTOR_KEY`, and `PI_KIT_REMOTE_URL`. Start the backend with `PI_KIT_MANAGED_REMOTE=1` to enable team management. Also give the connector the local backend’s `PI_KIT_PORT` and `PI_KIT_TOKEN`. Pass `--control` to enable prompts, stop and approvals. Both processes must trust the relay certificate.
4. Save provider keys and required skills in **Team settings → Policy**. For a pinned installation, enter its source and commit once in Cloud. Enrolled hosts install that revision. If you enter a skill name only, the skill must already be available to the pi-kit project. Cloud prompts receive the team's policy and its scoped provider credentials. The host supplies required skills as model context. Key values are write-only in the browser and encrypted in PostgreSQL. Only enroll hosts trusted to use the keys.
5. In **Team settings → Members**, choose **Invite by email** and select a role. Invitations expire after seven days. Resend sends a replacement email, and Revoke invalidates the link. Viewers can read threads and transcripts. Operators can also send commands. Owners manage remotes, memberships, and policy. Moving a member requires ownership of both teams. Access moves from the source team to the destination team, where the destination policy applies.
6. To hand a team to someone else, add them as a member first. Then choose **Team settings → Members → Transfer ownership**, select the member and confirm. Each team has exactly one owner. The previous owner stays on the team as an operator, and the team audit records the handover. Member role edits, moves and removals never change the owner.

Cloud uses the stable Keycloak subject internally and binds each managed account to a unique, verified email. Disable duplicate email addresses in the realm and include the verified email claim in ID tokens. After upgrading to email invitations, existing users sign in again to register their verified address and show their name in the roster. Team membership stays linked to their Keycloak account. Configure SMTP for invitations and resends.

## Recover a team whose owner is unavailable

If the only owner has left and can't sign in, a deployment operator can make an existing member the owner. Recovery requires the deployment migration credential. Stop the active relay, then run the following with the same `PI_KIT_REMOTE_MIGRATION_DATABASE_URL` and `PI_KIT_REMOTE_OIDC_ISSUER` as the migration:

```sh
node dist/apps/remote-api/main.js --recover-owner --team <team-id> \
  --expected-owner <current-owner-subject> --new-owner <member-subject> --operator <ticket-or-handle>
```

The command checks the schema version and issuer and changes only the named team. It refuses if the relay is running, the team's owner is no longer `--expected-owner`, or the new owner isn't a member. Repeating a completed recovery changes nothing. The previous owner becomes an operator. The team audit records `owner.recovered` and `owner.replaced` with `deployment:<operator>` as the actor. To remove the previous owner, the new owner can do that in **Members** after the relay restarts.

Teams can't be archived or deleted from Cloud yet.

## Rotate encryption keys and read the audit trail

`PI_KIT_REMOTE_TEAM_KEYRING` is a JSON object with an `active` key ID and a `keys` map from IDs to random 32-byte base64url keys. Each new credential is encrypted with the active key. For existing credential data, retain previous keys in the map. To adopt a deployment that used `PI_KIT_REMOTE_TEAM_ENCRYPTION_KEY`, include its value under `legacy` in the map and set the JSON `legacy` field to `"legacy"`, or keep the existing setting during the transition. Back up the keyring separately from PostgreSQL and retain the keys required by any backup you expect to restore.

A signed-in team owner can `POST /api/remote/cloud/teams/:id/keys/rewrap` using the Cloud session cookie and the configured Cloud origin in the `Origin` header. The operation returns the number of updated model-provider keys, saved repository tokens, and session recordings in `rewrapped` and commits the team's updates together. Rewrap every team before retiring old keys from the live keyring.

Repository tokens for Cloud workspace checkouts are stored encrypted in the Cloud database. Cloud and workspace images use the same configured GitHub origin for checkout. [Workspace setup](../workspace/README.md#clone-the-repository-from-cloud)

A team owner can delete the team after confirming it. The deletion is recorded in a separate audit table that the runtime role can only read. Deleting a team removes its Cloud membership, credentials, runner history, and usage data. Workspaces retain their local files and sessions.

Team owners can query `GET /api/remote/cloud/teams/:id/audit`. Pass the response's `next` cursor as `before` to page older entries. Command entries record the operation ID and outcome. When delivery is unknown, the browser reuses the operation ID for an unchanged prompt or approval retry, and the connector can recognize it within its replay window.

## Run several always-on workspaces on one machine

With Docker, one machine can host several persistent pi-kit workspaces. Enroll each as a separate remote and use its own profile volume. Team members can switch between those workspaces in Fleet. See the [workspace setup guide](../workspace/README.md).

## Run jobs on enrolled machines

Use **Team settings → Runners** to set up a dedicated machine or Kubernetes pool and assign work to a runner group. See the [runner setup guide](../runner/README.md) for installing, scaling, publishing, and testing.

## Review team usage

Open **Team settings → Usage**. Owners can see the whole team or their own activity and export a team CSV. Operators and viewers can see their own activity. Change the date range, project, execution source, provider, or model to investigate a subset. Dates use UTC. Historical usage stays with the team that dispatched the work.

Upgrade the relay and run `--migrate` before upgrading runners. The report collects usage from the first metered run onward. An unpriced model or an attempt that did not send a measurement shows a coverage gap. The runner report includes diff validation, owner approvals, and pull requests opened. Test results and merges are unavailable.

## Review session activity

Open **Session activity** in Cloud to see recent work across remotes your account can access. Pick a team and a 7-day or 30-day window. Each report shows sessions that were updated in that window, recorded a Git outcome during it, or still need input or are running. It includes archived sessions. Select a row to open the original thread in Cloud or in the mobile app.

The connector reads the host's session list on demand and returns up to 100 sessions per remote, with project names, existing host summaries when available, the latest run status, and recorded Git outcomes. The report shows its coverage, including offline remotes, older connectors, and truncation. Finishing a run and recording a Git outcome are separate events. The relay assembles reports on demand, and the full session transcript stays on its host.

## Email a usage summary

Set `PI_KIT_REMOTE_SMTP_URL_FILE` to a mounted secret containing an SMTP URL, and set `PI_KIT_REMOTE_MAIL_FROM` to the sender address. `PI_KIT_REMOTE_SMTP_URL` is available for environments that inject secrets directly. The relay uses STARTTLS for `smtp:` and implicit TLS for `smtps:`. Mount a private CA and set `PI_KIT_REMOTE_SMTP_CA_FILE` if your mail relay uses one. Keycloak must return `email` and `email_verified` in the ID token for the `email` scope. Users with verified addresses can choose **Email this report** in Usage.

Run `pnpm exec nx run remote-api:verify-local` to exercise encrypted invitation and usage-report delivery to the local Mailpit inbox.

## Continue a session on another remote

In **Session activity**, choose **Continue on another remote**, pick a destination in the same team, and check the transfer. Both remotes need updated connectors with remote control enabled. Operators and owners can copy an idle session. The source and destination need clean Git checkouts at the same commit, with matching network origins and project paths within the repository. Open the destination project in pi-kit and approve its project trust before transferring.

The copy carries redacted text from the active conversation branch, the available handoff summary, and source provenance. The destination uses its own credentials and team policy. The original conversation keeps its other branches, attachments, tool history and live execution state. The preview shows when the transfer size limit shortens the history. The receipt opens either copy. The destination thread keeps a link to the original, and retrying an unchanged transfer reuses its destination thread.

## Manage settings across enrolled hosts

In **Team settings → Policy → Managed host settings**, team owners can disable Rooms and Attendant across configured hosts. The host checks for policy updates about every five seconds. It blocks changes to locked settings through desktop, direct remote access, and the settings API. Removing a lock restores the previously saved local setting.

Fleet and Enrolled remotes show whether the host backend confirmed the current policy revision. A different revision or a receipt older than 30 seconds shows as out of date. Older backends and newly enrolled hosts show as unconfirmed until the relay receives a receipt. A connector can be online before the backend confirms policy.

The host saves the last accepted policy for that enrollment. During a Cloud outage, including after a restart, desktop and direct pairing can still browse and edit sessions and run models already configured on the host. Local chat turns and background agents continue to load the cached required skills. Missing required skills block model turns until the skills are available. Team provider keys are delivered only for Cloud runs and stay out of the host policy cache.

A newly enrolled host keeps Rooms and Attendant disabled until it receives the first settings policy. Local model turns start after the host receives the required-skill list. Before that first sync, users can still open their local work. Update the relay and backend together to enable required-skill sync, and update the connector to forward authenticated Cloud run policy. Cached rules stay in force while the host is offline. A local administrator can disconnect Cloud management in desktop settings or remove the enrollment variables on a manually configured host. The operating system controls access to the host and its files.

Run `node infra/remote/verify-local.mjs --policy-outage` against local builds of the relay, client, renderer, backend and connector to stop and restart the Docker relay, restart the enrolled backend while Cloud is unavailable, and verify that allowed local work continues under the saved policy.

Team settings and grants persist in PostgreSQL. The relay records administrative and command metadata, while transcript history and execution stay on the host. The remote client shows a bounded recent transcript with live replies and tool status on updated connectors. The CopilotKit composer supports image attachments up to 1 MB per message, a model picker that follows team policy, and editing a turn to create a conversation branch. Update both the host backend and its connector to enable those controls. Older connectors provide a periodically refreshed transcript.

See the [remote control architecture](../../doc/docs/remote-control-architecture.md) for deployment boundaries and production follow-up.
