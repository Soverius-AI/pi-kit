<p align="center"><img src="doc/static/img/mark-gold-256.png" width="96" height="96" alt="pi-kit" /></p>

# pi-kit

A desktop app for the [pi](https://pi.dev) coding agent: work with AI in your
projects, review changes, and run tools without leaving the conversation.
Built with Electron, Angular and NestJS, with AG-UI and CopilotKit connecting
the interface to the agent.

## Download

Get the app from the **[latest GitHub release](https://github.com/Soverius-AI/pi-kit/releases/latest)**.
Choose the download for your platform:

| Platform | Download and install |
|---|---|
| macOS (Apple Silicon) | Open the `mac-arm64.dmg` and drag pi-kit to Applications. |
| macOS (Intel) | Open the `mac-x64.dmg` and drag pi-kit to Applications. |
| Windows (x64 or ARM64) | Run the matching installer `.exe`, or use the `portable.exe` without installing. |
| Linux (x64 or ARM64) | Download the matching `.AppImage`, make it executable (`chmod +x <file>.AppImage`), and run it. |

Unsigned builds may trigger macOS Gatekeeper or Windows SmartScreen warnings.
Linux needs a graphical session and Electron runtime libraries; AppImages also
need FUSE 2. Signing, runtime requirements and troubleshooting details are in the
[developer guide](doc/development.md#install).

## Connect a model

On first launch, sign in with a provider, add an API key or connect a local model.
If pi-kit finds a working default model, you can go straight to choosing a folder.
Open a project or start in an empty scratch folder to begin chatting.

You can skip setup and reopen it with `/setup`. To pair this computer with pi-kit Cloud,
use your setup code or QR code on the model connection screen.

- **Anthropic:** use a paid [Anthropic Console](https://console.anthropic.com/)
  API key with API billing enabled. A Claude subscription does **not** provide
  API access and cannot be used to sign in to pi-kit.
- **OpenAI:** use the current OpenAI login flow offered in setup or model settings,
  or configure an OpenAI API key. Legacy Codex login is not supported.
- For a custom Chat Completions provider, open **Settings → Providers → Add a provider → OpenAI-compatible endpoint**.
  Enter a name, the API base URL (for example, `https://api.example.com/v1`), and one model ID per line.
  Add an API key if required. The server does not need to expose `/models`.
- For automatic model discovery through a LiteLLM proxy, choose **LiteLLM**.
- **Local models:** use the guided local model setup or connect a compatible server.

Provider usage and billing are separate from the desktop app.

## Features

- Persistent project conversations, session history and background agents.
- Files, changes, terminal and code review alongside your chat.
- Git worktrees for parallel tasks, with merge-back and outcome tracking.
- MCP tools and apps, connectors, and generative UI in conversations.
- Skills, prompt templates and approved learning from completed work.
- Voice input, a desktop browser and screenshot attachments.
- Configurable credential storage and in-app updates.

## Develop

Use **Node.js 26 LTS** (see `.nvmrc`) and **pnpm 11** (the exact pnpm version is pinned in `package.json`).
From the repository root:

```sh
nvm install
npm install -g "$(node -p 'require("./package.json").packageManager')"
pnpm install --frozen-lockfile
pnpm run dev          # Electron app with live development builds
```

Other useful commands:

```sh
pnpm run dev:web      # Browser development: localhost:4200
pnpm run check        # Checks, builds, lint and tests
pnpm run release      # Package for supported targets on this host
```

## Documentation

- [Developer guide](doc/development.md): packaging, signing, testing, configuration and operational details.
- [Architecture](doc/docs/architecture.md) and [repository structure](doc/docs/structure.md).
- [Backend](doc/docs/backend.md), [AG-UI events](doc/docs/agui-events.md) and [background agents](doc/docs/background-agents.md).
- [Architecture decisions](doc/docs/adr/), [design system](doc/docs/design-system.md) and [plugin contract](doc/docs/plugins.md).
- [HTTP API](doc/api/openapi.yaml) and [examples](examples/).

Run the documentation site with `cd doc && pnpm install && pnpm start`.

Built by Soverius.AI GmbH.
