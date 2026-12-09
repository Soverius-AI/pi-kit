# pi-kit Cloud runners

Runners claim jobs from a team queue. They execute each job in a new checkout and worktree, then report back through HTTPS. Runners are enrolled separately from interactive remotes. A team owner configures the runner groups, allowed HTTPS repositories and maximum concurrent jobs. Owners and operators can submit jobs, and team members can review the results.

Run the Cloud database migration before starting the updated relay. It adds runner groups, enrollment grants, machine identities, jobs and attempt history to the existing PostgreSQL database. The relay uses the same restricted runtime login as the rest of Cloud.

## Enroll a dedicated machine

1. Open **Team settings → Runners** and create a Machine group with the exact HTTPS repository URLs the group may read.
2. Select **New runner**, enter a name, OS and architecture, and generate an enrollment token. The token is valid for 15 minutes. Enter it at the private prompt on the selected machine.
3. Use a dedicated machine or VM with Git, a local Docker engine, and an approved model configuration. Load your organization's runner image into that engine and set `PI_KIT_RUNNER_EXECUTOR_IMAGE` to its image reference. An installed pi-kit can invoke `pi-kit runner`. A source checkout can build and run the standalone command below.

```sh
pnpm exec nx run-many -t build --projects=remote-runner,backend
docker build -f infra/runner/Dockerfile -t pikit-runner:local dist/apps
node dist/apps/remote-runner/main.cjs enroll --url https://cloud.example.com
PI_KIT_RUNNER_EXECUTOR_IMAGE=pikit-runner:local node dist/apps/remote-runner/main.cjs run
```

Replace the example URL with your organization's Cloud HTTPS origin. On Linux, run `pi-kit runner service install` from the account that will execute the jobs to register and start the systemd user service. Enable systemd lingering for that account if its service needs to start at boot and stay up after sign-out. The profile defaults to `~/.config/pi-kit/runner.json`, with mode `0600` on POSIX. Use `--config` to run a separate profile.

For a custom model, point `PI_KIT_RUNNER_AGENT_CONFIG` at a directory containing `models.json`, optional `settings.json`, and the approved team skills. Each job gets a temporary copy. A model endpoint must be reachable from the executor container. When a private model uses a dedicated Docker bridge, set `PI_KIT_RUNNER_EXECUTOR_NETWORK` to that bridge. For private HTTPS checkout, set `PI_KIT_RUNNER_GIT_TOKEN_FILE` and `PI_KIT_RUNNER_GIT_TOKEN_REPOSITORY` to a read-only credential file and its exact HTTPS repository URL. When the deployment uses a private CA, point `NODE_EXTRA_CA_CERTS` and `GIT_SSL_CAINFO` at its CA bundle. Supply these settings when installing the Linux service so it uses the same configuration.

Set `PI_KIT_RUNNER_PROVIDER` to the model provider used by the runner when the team has keys for multiple providers. Cloud passes only the selected provider key into the job.

Use **Drain** to stop assigning new jobs while the current job finishes, **Resume** to accept jobs again, or **Revoke** to invalidate the machine and end its current lease. The machine runner handles enrollment and checkout. Each job runs in a separate container with a temporary workspace. The executor receives the model configuration and the files it needs for the job. The runner profile, Git token, and Docker socket stay outside the executor.

## Install and run with Docker Compose

Use Docker Engine 26 or later with Docker Compose on a dedicated runner host. In Cloud, select **Linux** and the container's architecture when generating the Machine group enrollment token. With the coordinator and executor images available, enroll from Docker and start the service.

```sh
docker compose -f infra/runner/compose.machine.yaml run --rm runner enroll --url https://cloud.example.com &&
  docker compose -f infra/runner/compose.machine.yaml up -d
```

Enter the enrollment token at the prompt. For automation, pass `-T` to Compose and `--token-stdin` to `enroll`, then supply the token through standard input. The Compose project stores the enrolled identity in its `profiles` volume. Use a distinct `-p` project name in both commands for each additional runner on the host. Docker restarts each coordinator after a daemon restart, and Cloud applies the group's concurrency limit across them.

Build the images from the workspace when you need local images.

```sh
pnpm exec nx run-many -t build --projects=remote-runner,backend
docker build --target coordinator -f infra/runner/Dockerfile -t pikit-runner-coordinator:local dist/apps
docker build --target runner -f infra/runner/Dockerfile -t pikit-runner:local dist/apps
```

Set `PI_KIT_RUNNER_COORDINATOR_IMAGE` and `PI_KIT_RUNNER_EXECUTOR_IMAGE` for registry images. If Docker uses a different socket path or group, set `PI_KIT_RUNNER_DOCKER_SOCKET` and `PI_KIT_RUNNER_DOCKER_GID`. On Linux, `stat -c '%g' /var/run/docker.sock` gives the default socket's group ID. The coordinator has Docker daemon access. Each job container receives only its own scratch subdirectory. [Docker daemon access](https://docs.docker.com/engine/security/) · [Docker volume subpaths](https://docs.docker.com/engine/storage/volumes/#mount-a-volume-subdirectory)

For a private CA, Git credential, or custom provider, use a Compose override to mount the corresponding files read-only into the coordinator and set the variables described above to their container paths. Keep the Git credential separate from the model configuration. Set `PI_KIT_RUNNER_EXECUTOR_NETWORK` if jobs need a particular Docker bridge to reach the model.

## Scale a group in Kubernetes

Build the image from the existing Nx artifacts and publish it to your organization's registry for the target cluster architecture.

```sh
pnpm exec nx run-many -t build --projects=remote-runner,backend
docker build -f infra/runner/Dockerfile -t pikit-runner:local dist/apps
```

Install KEDA on the customer cluster. The chart uses the Metrics API scaler with a bearer token. In **Team settings → Runners**, create a Kubernetes group and issue pool credentials. Create a Kubernetes Secret in the runner namespace with the keys `bootstrap` and `metrics` from the UI. Keep this Secret outside Helm values and version control. The pod enrollment container reads the bootstrap key. KEDA reads the metrics key. The worker runs with its own short-lived identity.

```sh
helm upgrade --install pi-kit-runners infra/runner/chart \
  --namespace pi-kit-runners \
  --set cloudOrigin=https://cloud.example.com \
  --set groupId=YOUR_GROUP_ID \
  --set image=YOUR_REGISTRY/pi-kit-runner:YOUR_TAG \
  --set credentialsSecret=pi-kit-runner \
  --set maxRunners=2
```

Set `agentConfigSecret` for custom models and settings, `provider` to select a team model provider, and `caSecret` if Cloud or Git uses a private CA. The private CA Secret uses the key `ca.pem`. Set `gitReadSecret` and `gitTokenRepository` together to enable read-only checkout from one exact HTTPS repository. Each pod has a coordinator and a separate executor container. The checkout secret and runner identity mounts are available only to the coordinator. Cloud reports claimable work up to the runner group's available slots. The chart also caps the pod count. The pool returns to zero after the queue clears.

The KEDA operator also needs to trust the Cloud endpoint's certificate. Add a private CA to the operator's trust store, or configure `metricsTlsSecret` when the endpoint uses client certificates. The metrics Secret contains `ca.pem`, `tls.crt`, and `tls.key`. KEDA 2.19 supports sending the client certificate alongside the bearer token.

## Run and publish a job

Choose a runner group, an allowed repository, the base branch and an exact commit SHA. Submit the instructions. The result shows the model's report, the Git diff validation result, the worktree diff and the attempt history. Cloud retries an expired lease up to three attempts. A job that reaches a normal execution failure remains available for review. The previous attempt's result is fenced when its lease expires.

Publication is a separate owner action in the job detail. Give the Cloud relay an administrator-managed JSON file and set `PI_KIT_RUNNER_GITHUB_BINDINGS_FILE` to its path inside the container. The Cloud image includes Git. With [compose.coolify.yaml](../remote/compose.coolify.yaml), store the file under `/data/pi-kit-cloud/relay/secrets`, which the relay already mounts read-only, owned by user 1000 with mode 0600, and set the variable in Coolify to `/run/pi-kit/secrets/github-bindings.json`. Each binding names a team ID, its authorized repository URLs and a GitHub credential with **Contents write** and **Pull requests write** for those repositories.

```json
[
  {
    "teamId": "11111111-1111-4111-8111-111111111111",
    "repositories": ["https://github.com/example/project.git"],
    "token": "REPOSITORY_SCOPED_GITHUB_CREDENTIAL"
  }
]
```

Replace any existing relay-wide publishing token with team bindings. Set `PI_KIT_RUNNER_GITHUB_ORIGIN` and `PI_KIT_RUNNER_GITHUB_API_ORIGIN` for a trusted service when needed; both Compose files pass them to the relay and default to GitHub. Cloud verifies that the pinned commit is on the current base branch before publishing the reviewed changes to a job-specific branch. Cloud records the approver and returns the pull request link.

## Native packages in the image

The runner and workspace images install the backend's native packages with `npm ci`, so every build resolves the same files with the same integrity hashes. [natives/manifest.json](natives/manifest.json) and [natives/manifest-lock.json](natives/manifest-lock.json) are an npm `package.json` and `package-lock.json` under other names, because Nx treats every `package.json` in the repository as a project. The backend build copies them to `dist/apps/backend/natives`, the Dockerfile gives them their npm names, and the workspace installer bundle carries them inside its checksummed archive.

After changing the version of one of these packages in the root `package.json`, set the same version in `manifest.json` and regenerate the lock:

```sh
dir=$(mktemp -d) && cp infra/runner/natives/manifest.json "$dir/package.json" &&
  (cd "$dir" && npm install --package-lock-only --ignore-scripts) &&
  cp "$dir/package-lock.json" infra/runner/natives/manifest-lock.json; rm -rf "$dir"
pnpm exec prettier --write infra/runner/natives
```

`node --test infra/runner/natives/contract.spec.mjs` fails while the pins, the lock and the workspace disagree; the `cloud` workflow runs it.

## Verify the workflow

Run `pnpm exec nx run remote-api:verify-runners` with Docker, Playwright Chromium, kind 0.30 or later, kubectl and Helm. This creates a disposable kind cluster, uses a scratch Git repository and deterministic model, and tests publication against a local GitHub API fixture. You can point `PI_KIT_RUNNER_TEST_KUBECONFIG` at an existing disposable kind cluster with KEDA 2.19 installed. The fixture uses an isolated namespace and the local Docker network.

Set `PI_KIT_RUNNER_CAPTURE_DIR` to an output directory to save the browser recording, screenshots, and timestamps from the runner walkthrough.
