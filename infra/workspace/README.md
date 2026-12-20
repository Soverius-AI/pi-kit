# Always-on pi-kit workspaces

Run several interactive pi-kit workspaces on one Docker machine. Each appears as a separate remote in Cloud Fleet and keeps its projects, sessions, and agent profile in its own Docker volume. Use a separate enrollment and Compose project name for each workspace. The machine needs outbound HTTPS access to pi-kit Cloud. No incoming port or Tailscale connection is required.

## Set up the first workspace

1. As a team owner, choose **Set up a computer** in Cloud. For another computer, open the account menu and choose **Connect a computer**.
2. Select **Desktop app**, **Terminal or SSH (CLI)**, or **Docker**. Keep the suggested computer name or edit it, then choose **Continue**.

**Desktop**

In pi-kit Desktop, choose **Connect to pi-kit Cloud** on the welcome screen or open **Settings → Remote access → pi-kit Cloud → Connect**. Paste the code or full setup link, or scan the QR code. Check the Cloud address before connecting. Return to your original Cloud tab after Desktop confirms the connection.

**CLI or Docker**

Copy the install command and run it on the computer. If pi-kit is already running, expand **Already have the pi-kit CLI?** and use the connect command instead. Wait for the prompt, then copy and paste the setup code. Keep the code out of shell commands. A code lasts 30 minutes. Refreshing the same tab keeps the computer ID and discards the displayed code. **Get a new code** replaces the old code.

**Continue in Cloud**

When the computer is online, choose **Continue**. Select your AI and project, then choose **Start chat**. Use **Name this chat** if you want to change the title. **Set up later** lets you skip the AI step and finish from Fleet.

## Terminal setup

```sh
curl -fsSL https://cloud.example.com/install-workspace.sh | sh -s -- https://cloud.example.com
```

Replace both addresses with your Cloud HTTPS origin, or copy the command from the setup dialog. The installer requires the origin as its first argument. For a private CA, set `CURL_CA_BUNDLE` for curl, `NODE_EXTRA_CA_CERTS` for the CLI or `PI_KIT_WORKSPACE_CA_FILE` for a Docker workspace. The Docker installer stores files in `~/.config/pi-kit/workspaces/` and keeps each workspace in a separate Docker volume. Use `PI_KIT_SETUP_CODE_FILE` to read the code from a private file during unattended setup.

The command above asks how pi-kit should run. To choose without a menu, pass `docker`, `desktop` or `headless` after the Cloud origin. Docker needs Docker Compose. On macOS, desktop setup opens the installed app or the release download page.

The headless installer reuses a running host or starts the user service. It installs the official npm CLI if needed. On Linux without a systemd user session it runs pi-kit in the foreground. Keep that terminal open or run `pi-kit serve` under your own supervisor to stay online after signing out.

If the CLI is already running, use `pi-kit remote cloud connect --url https://cloud.example.com` and paste the code at the prompt. The CLI also accepts a full setup link for that same Cloud address. Native projects use a dedicated directory and run as the user running pi-kit. Docker supplies container isolation.

## Choose a model

In **Providers**, use **Connect ChatGPT / Codex** on OpenAI or **Connect token plan** on the Qwen Token Plan edition and region matching your key. Choose **Choose default model** after connecting. Credentials are saved by the selected workspace. Existing team provider restrictions still apply.

For a custom Chat Completions server, open **Add provider → OpenAI-compatible endpoint** as the team owner. Enter a name, the API base URL, one model ID per line and an optional API key. The workspace stores the connection. Cloud shows the saved provider name and never displays the saved key. If the option is disabled, update pi-kit on the connected computer. Changing the base URL requires re-entering the key or selecting no authentication.

## Manual setup

Choose **Docker container, manual setup** to use an organization's image or a local build. Build the image from the repository root, or set `PI_KIT_WORKSPACE_IMAGE` in the workspace's environment file to an image supplied by your organization.

```sh
pnpm exec nx run-many -t build -p backend remote-connector
docker build --target workspace -f infra/runner/Dockerfile -t pikit-workspace:local dist/apps
```

1. In Cloud, choose **Connect a computer**, expand the advanced options and choose **Docker container, manual setup**. Name it for the team or project it serves.
2. Save the environment and connector key separately using the paths in the dialog. Keep the key outside the repository in a private directory. The container runs as UID 1000 and needs read access to that file.
3. Use the command from the dialog to start the workspace. Each workspace needs its own enrollment, environment file, and Compose project name. Set control to `0` for view-only access. With `1`, Cloud owners and operators can start and control sessions according to team policy.

An equivalent environment file for a workspace named `engineering` looks like this.

```dotenv
PI_KIT_REMOTE_URL=https://cloud.example.com
PI_KIT_REMOTE_HOST_ID=<host ID from Cloud>
PI_KIT_REMOTE_CONNECTOR_KEY_FILE=/absolute/path/to/engineering-connector-key
PI_KIT_WORKSPACE_CONTROL=1
PI_KIT_WORKSPACE_PROJECTS=project
```

## Clone the repository from Cloud

Start the container with the command from enrollment. When it connects, open the workspace and choose **Clone repository**. Select an empty approved project and enter a GitHub `owner/repository` or HTTPS URL. For a private repository, use a fine-grained GitHub token with **Only select repositories** and **Contents: Read**. [GitHub token setup](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)

Enter the token for a single checkout, or save it from **Team settings → Policy → Repository tokens** and select **Use saved repository token** when cloning. Team owners can list repository names, replace tokens, and remove saved credentials. Cloud encrypts saved tokens in PostgreSQL with the team keyring and binds them to the team, GitHub origin, and exact repository. The browser never receives a saved token. The workspace uses the token only for the checkout, and the repository keeps its normal credential-free Git origin.

The checkout runs on the workspace and keeps the repository in its project volume. Once it finishes, open **New session**. An authenticated team owner can automate the checkout using `POST /api/remote/cloud/hosts/:host/workspace/checkout` with `project`, `repository`, a UUID `operationId`, and either `useSavedToken: true` or a one-time `token` for private repos. Poll `GET /api/remote/cloud/hosts/:host/workspace/checkout/:operationId?project=project` for progress. The workspace remembers recent operation IDs so retries reuse the same checkout.

Use a comma-separated list in `PI_KIT_WORKSPACE_PROJECTS` to approve multiple top-level directories. An occupied project stays available as-is. You can also bind-mount a prepared checkout into an approved folder, or use `pi-kit-workspace prepare PROJECT REPOSITORY` on the Docker machine. Review project extensions and configuration before trusting them locally with `pi-kit-workspace trust PROJECT`.

## Set up the first session

Choose the default model and credentials in **Team settings → Policy → Workspace setup**. On a manually managed workspace, the CLI also sets the default model.

```sh
docker compose -f infra/workspace/compose.yaml --env-file engineering.env -p engineering exec workspace pi-kit-workspace model PROVIDER MODEL
```

Set up the model's credential in **Team settings → Policy** and install any required skills in the workspace's `/var/lib/pi-kit/agent/skills` directory. For custom models, use the provider form above or configure the workspace agent’s `models.json`. From **Fleet**, open the workspace, select **New session**, and choose an approved project. The dialog checks trust, the configured model and credential, and required skills before enabling **Start session**. Send a first message to verify the provider end to end.

`pi-kit-workspace status` checks the backend and reports the connector's Cloud connection. Fleet shows when a connected workspace still needs a project. A stopped connector process restarts independently while the backend keeps running.

## Add a second workspace

Create another Cloud enrollment for the same or a different team. Save its key separately and create `research.env` using its enrollment details. Start it with a different Compose project name.

```sh
docker compose -f infra/workspace/compose.yaml --env-file research.env -p research up -d --wait
```

Each workspace restarts when Docker restarts, unless it was explicitly stopped. To update the image or rotate the connector key, use `up -d --force-recreate --wait` with that workspace's existing project name. `down` stops and removes the workspace container and keeps its profile volume. Back up that volume to retain its sessions and files.

For private Cloud certificates, mount the trusted CA read-only in a Compose override and set the service's `NODE_EXTRA_CA_CERTS` to its path inside the container.

The workspace resolves `host.docker.internal` to the machine that runs Docker on every platform, Linux engines included. Use that name for a model server on the same machine, and let the server listen on an address containers can reach: on a Linux engine a server bound only to `127.0.0.1` is not reachable from a container.

## Package the installer for a Cloud release

Build the client, backend and connector, then run `node infra/workspace/package-install.mjs`. Serve the resulting browser directory. It contains the public shell script, the release checksum and the verified build context required to install on a fresh machine.

## Verify with local Cloud

```sh
pnpm exec nx run remote-api:verify-workspaces
```

The test enrolls two containers, clones a private repository through a local Git fixture, checks model readiness, creates a session from Cloud, and sends a prompt to a local test model. It also checks read-only access, a retried creation, independent connector recovery, and checkout and session persistence after container replacement.
