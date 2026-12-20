#!/bin/sh

install_workspace() {
  set -eu
  umask 077

  fail() { printf '%s\n' "$*" >&2; exit 1; }

  [ "$#" -ge 1 ] || fail 'Pass the pi-kit Cloud HTTPS address after the script, as in the command Cloud shows.'
  origin=$1
  case "$origin" in https://*) ;; *) fail 'Use an HTTPS pi-kit Cloud address.' ;; esac
  authority=${origin#https://}
  case "$authority" in ''|*[!A-Za-z0-9.:-]*) fail 'Use a pi-kit Cloud address without a path.' ;; esac
  mode=${2:-}
  if [ -z "$mode" ]; then
    if [ -n "${PI_KIT_SETUP_CODE_FILE:-}" ]; then
      mode=docker
    else
      [ -t 2 ] || fail 'Choose a setup mode after the Cloud address: docker, desktop, or headless.'
      printf '%s\n' 'How should pi-kit run on this computer?' \
        '1) Docker workspace' '2) Desktop app with a UI' '3) Headless background service' >&2
      printf 'Choose 1, 2, or 3: ' >&2
      IFS= read -r choice </dev/tty
      case "$choice" in 1) mode=docker ;; 2) mode=desktop ;; 3) mode=headless ;; *) fail 'Choose 1, 2, or 3.' ;; esac
    fi
  fi
  releases=https://github.com/Soverius-AI/pi-kit/releases/latest
  case "$mode" in
    desktop)
      printf '%s\n' "Install the pi-kit desktop app from $releases" \
        'Open pi-kit → Settings → Remote access → pi-kit Cloud → Connect.' \
        "Use $origin and the setup code from Cloud."
      if [ "$(uname -s)" = Darwin ] && [ -t 2 ]; then
        if [ -d /Applications/pi-kit.app ]; then open /Applications/pi-kit.app
        elif [ -d "$HOME/Applications/pi-kit.app" ]; then open "$HOME/Applications/pi-kit.app"
        else open "$releases"; fi
      fi
      return
      ;;
    headless)
      if [ -z "${PI_KIT_SETUP_CODE_FILE:-}" ]; then
        [ -t 2 ] || fail 'Run this command from a terminal to enter the setup code.'
      fi
      if command -v pi-kit >/dev/null 2>&1; then
        cli=$(command -v pi-kit)
      else
        command -v npm >/dev/null 2>&1 || fail "Install Node.js with npm, or use the server archive at $releases."
        prefix=${PI_KIT_CLI_PREFIX:-"$HOME/.local/share/pi-kit/cloud-cli"}
        npm install --prefix "$prefix" --no-audit --no-fund @soverius-ai/pi-kit
        cli="$prefix/node_modules/.bin/pi-kit"
      fi
      if ! "$cli" remote --help 2>&1 | grep -q 'pi-kit remote cloud connect'; then
        fail "This pi-kit release cannot enroll with Cloud. Update it from $releases and run setup again."
      fi
      # Only exit 3 means no host. Exit 1 can mean a discovered host is still starting.
      serving=
      status=0
      "$cli" service status --json >/dev/null 2>&1 || status=$?
      if [ "$status" -eq 3 ]; then
        if [ "$(uname -s)" = Linux ] && ! systemctl --user show-environment >/dev/null 2>&1; then
          printf '%s\n' 'No systemd user session. Running pi-kit in this terminal. Keep it open to stay connected.' >&2
          "$cli" serve </dev/null >/dev/null &
          serving=$!
          trap 'kill "$serving" 2>/dev/null || true' EXIT
          trap 'exit 130' INT
          trap 'exit 143' TERM
        else
          "$cli" service install
        fi
      fi
      # Discovery answers while the backend is still starting. Only "running" can accept the code.
      polls=0
      until "$cli" service status --json 2>/dev/null | grep -q '"state":"running"'; do
        if [ -n "$serving" ]; then
          kill -0 "$serving" 2>/dev/null || fail 'pi-kit stopped before it could connect.'
        fi
        polls=$((polls + 1))
        [ "$polls" -lt 30 ] || fail 'Timed out waiting for pi-kit. Check pi-kit service status.'
        sleep 1
      done
      if [ -n "${PI_KIT_SETUP_CODE_FILE:-}" ]; then
        "$cli" remote cloud connect --url "$origin" --code-file "$PI_KIT_SETUP_CODE_FILE"
      else
        "$cli" remote cloud connect --url "$origin" </dev/tty
      fi
      printf '%s\n' 'Return to Cloud. When your computer appears online, choose Continue.'
      if [ -n "$serving" ]; then
        printf 'To restart later, run "%s" serve\n' "$cli"
        wait "$serving"
        trap - EXIT INT TERM
      fi
      return
      ;;
    docker) ;;
    *) fail 'Choose docker, desktop, or headless.' ;;
  esac

  command -v docker >/dev/null 2>&1 || fail 'Install Docker with Docker Compose, start it, then run this command again.'
  docker info >/dev/null 2>&1 || fail 'Start Docker, then run this command again.'
  docker compose version >/dev/null 2>&1 || fail 'Install Docker Compose, then run this command again.'

  fetch() { curl --fail --silent --show-error --proto '=https' --connect-timeout 10 --retry 2 "$@"; }

  scratch=$(mktemp -d)
  terminal_open=0
  cleanup() {
    if [ "$terminal_open" -eq 1 ]; then stty echo </dev/tty 2>/dev/null || true; fi
    rm -rf -- "$scratch"
  }
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM HUP

  printf '%s\n' 'Preparing the pi-kit workspace image…'
  checksum=$(fetch "$origin/install/workspace.sha256") || fail 'Cloud could not provide the workspace bundle.'
  case "$checksum" in *[!0-9a-f]*|'') fail 'The workspace release is unavailable.' ;; esac
  [ "${#checksum}" -eq 64 ] || fail 'The workspace release is unavailable.'
  tag=$(printf '%s' "$checksum" | cut -c1-24)
  image="pikit-workspace:cloud-$tag"
  fetch "$origin/install/workspace-$checksum.tgz" -o "$scratch/workspace.tgz"
  if command -v shasum >/dev/null 2>&1; then
    actual=$(shasum -a 256 "$scratch/workspace.tgz")
  else
    actual=$(sha256sum "$scratch/workspace.tgz")
  fi
  [ "${actual%% *}" = "$checksum" ] || fail 'The download failed verification. Run the command again.'
  (umask 022; tar -xzf "$scratch/workspace.tgz" -C "$scratch")
  if ! docker image inspect "$image" >/dev/null 2>&1; then
    docker build --target workspace -f "$scratch/Dockerfile" -t "$image" "$scratch"
  fi

  if [ -n "${PI_KIT_SETUP_CODE_FILE:-}" ]; then
    IFS= read -r code <"$PI_KIT_SETUP_CODE_FILE" || [ -n "${code:-}" ]
  else
    [ -t 2 ] || fail 'Run this command from a terminal to enter the setup code.'
    printf 'Paste the setup code from pi-kit Cloud: ' >&2
    terminal_open=1
    stty -echo </dev/tty
    IFS= read -r code </dev/tty
    stty echo </dev/tty
    terminal_open=0
    printf '\n' >&2
  fi
  case "$code" in *[!A-Za-z0-9_-]*|'') fail 'Copy the complete setup code from Cloud.' ;; esac
  [ "${#code}" -eq 43 ] || fail 'Copy the complete setup code from Cloud.'

  slot=$(printf '%s' "$code" | docker run --rm -i --network none --entrypoint node "$image" -e '
    const crypto = require("node:crypto");
    const input = require("node:fs").readFileSync(0);
    process.stdout.write(crypto.createHash("sha256").update(input).digest("hex").slice(0, 24));
  ')
  base=${PI_KIT_WORKSPACES_DIR:-"$HOME/.config/pi-kit/workspaces"}
  mkdir -p "$base"
  base=$(cd "$base" && pwd -P)
  directory="$base/$slot"
  ca_file=${PI_KIT_WORKSPACE_CA_FILE:-}
  if [ -n "$ca_file" ]; then
    case "$ca_file" in /*) ;; *) ca_file="$(pwd -P)/$ca_file" ;; esac
    [ -r "$ca_file" ] || fail 'The workspace CA file could not be read.'
  fi
  mkdir "$directory" 2>/dev/null || [ -d "$directory" ] || fail 'Could not create the workspace configuration directory.'
  chmod 700 "$directory"
  key="$directory/connector.key"
  if [ ! -s "$key" ]; then
    docker run --rm --network none --entrypoint node "$image" -e '
      process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))
    ' >"$scratch/connector.key" || fail 'The workspace key could not be created. Run the command again.'
    [ -s "$key" ] || rm -f "$key"
    (set -C; cat "$scratch/connector.key" >"$key") 2>/dev/null || [ -s "$key" ] ||
      fail 'The workspace key could not be created. Run the command again.'
  fi
  connector=$(cat "$key")
  case "$connector" in *[!A-Za-z0-9_-]*|'') fail 'The workspace key is unreadable.' ;; esac
  [ "${#connector}" -eq 43 ] || fail 'The workspace key is unreadable.'
  chmod 644 "$key"
  printf '{"connectorKey":"%s"}' "$connector" >"$scratch/redeem.json"
  printf 'header = "Authorization: Bearer %s"\n' "$code" >"$scratch/curl.conf"
  unset code connector
  fetch --config "$scratch/curl.conf" -H 'Content-Type: application/json' --data-binary "@$scratch/redeem.json" \
    "$origin/api/remote/cloud/workspace-enrollments/redeem" -o "$scratch/enrollment.json" ||
    fail 'Cloud did not accept the setup code. Check it or generate a new code.'
  id=$(docker run --rm -i --network none --entrypoint node "$image" -e '
    const { id } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    if (typeof id !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) process.exit(1);
    process.stdout.write(id);
  ' <"$scratch/enrollment.json")
  project="pikit-$id"
  cp "$scratch/compose.yaml" "$directory/compose.yaml"
  cat >"$directory/workspace.env" <<ENV
PI_KIT_REMOTE_URL=$origin
PI_KIT_REMOTE_HOST_ID=$id
PI_KIT_WORKSPACE_CONTROL=1
PI_KIT_REMOTE_CONNECTOR_KEY_FILE=./connector.key
PI_KIT_WORKSPACE_PROJECTS=project
PI_KIT_WORKSPACE_IMAGE=$image
ENV
  (
    cd "$directory"
    export PI_KIT_REMOTE_CONNECTOR_KEY_FILE="$key"
    set -- -f compose.yaml
    if [ -n "$ca_file" ]; then
      cat "$ca_file" >workspace-ca.pem
      chmod 644 workspace-ca.pem
      cat >compose.ca.yaml <<'YAML'
services:
  workspace:
    environment:
      NODE_EXTRA_CA_CERTS: /run/pi-kit-cloud/ca.pem
    volumes:
      - ./workspace-ca.pem:/run/pi-kit-cloud/ca.pem:ro
YAML
    fi
    if [ -f compose.ca.yaml ]; then set -- "$@" -f compose.ca.yaml; fi
    docker compose "$@" --env-file workspace.env -p "$project" up -d --wait --wait-timeout 90
    polls=0
    until docker compose "$@" --env-file workspace.env -p "$project" exec -T workspace pi-kit-workspace status 2>/dev/null |
      grep -q 'Cloud connector is connected'; do
      polls=$((polls + 1))
      [ "$polls" -lt 15 ] || fail 'The workspace started but could not connect to Cloud. Check network access and try again.'
      sleep 2
    done
  )
  printf '%s\n' "Workspace connected. Open Fleet in $origin to clone a repository and start a session."
}

install_workspace "$@" </dev/null
