# ADR-0039: Mobile devices through a downloaded runtime, in a package of their own

Status: Accepted
Date: 2026-11-30

## Context

Work on mobile apps needs the same thing web work got from the browser artifact: a device the person can see and the agent
can operate. Codex mirrors an iOS Simulator into its in-app browser with `serve-sim`. pi-kit also wants Android, an agent
tool, and the devices of one computer usable from the owner's other machines.

Streaming a simulator is not something to write in-house: it needs private Apple frameworks for input, a video encoder and,
for Android, scrcpy or the emulator's gRPC interface. Of the open-source projects that do it, tapflow (MIT) is the one that
covers both platforms from Node. It is a team product, though: a relay with accounts and its own dashboard, a relay that
listens on every interface and trusts loopback, configuration read from globals at import time, a native SQLite driver
without an Electron build, a wire protocol that changes in minor releases, and device agents that upstream supports on
macOS only.

Three constraints came from the owner: the feature is opt-in, it must not spread through the core, and other machines and
phones reach the devices through pi-kit's own pairing, never through the runtime.

## Decision

- **A package of its own.** `packages/mobile-devices` (`@pi-kit/mobile-devices`) is a pi package installed into pi's settings
  once, like `@pi-kit/computer-use`. It holds everything that knows tapflow. The core gets a backend module that adapts it
  (`apps/backend/src/mobile-devices`), a renderer domain (`libs/mobile-devices`), one protocol file and one plugin channel.
- **Downloaded, not bundled.** Switching the feature on downloads a pinned set of npm packages into the data folder. The
  manifest carries each package's registry URL and sha512; an archive that does not match stops the install, only the npm
  registry is accepted, and no install script runs. The app's own dependencies, lockfile, native staging and signing do not
  change, and a user who never switches it on downloads nothing.
- **The runtime lives in a sidecar process.** It is the only code that imports tapflow, and the only code that reaches into
  it, so its globals and its protocol stay out of the backend. The backend talks to it over a small IPC of pi-kit's own. The sidecar forces every listener onto
  `127.0.0.1`, drops connections that carry a browser `Origin`, serves no dashboard, and keeps the relay's token to itself.
  It joins device sessions as a dashboard client: an automation client makes the iOS agent build and install an Xcode test
  runner.
- **`node:sqlite` in place of the native driver.** The runtime's `better-sqlite3` is replaced at install time by a stand-in
  over Node's built-in SQLite, which loads under Electron's Node and under plain Node alike.
- **pi-kit decides what happens to a device.** The runtime's idle shutdown is disabled; pi-kit shuts down only a device it
  started, and never sends the options that erase or reset one.
- **Video and input over HTTP.** The gateways carry no WebSockets, so the screen is an NDJSON stream of base64 H.264 frames
  and input is batched POSTs with the timing of each touch. A viewer acknowledges rendered frames; a slow one is skipped
  ahead to a keyframe instead of being buffered for.
- **One operator at a time.** A person's touch and the agent's actions never interleave on a device: the agent waits briefly
  for a finger to lift, and a person's input is dropped while the agent acts.
- **The agent tool goes over the plugin event bus.** `pi_mobile_device` is the package's own extension and asks the backend
  on `pi-kit:mobile-devices:call`, so session creation in the backend knows nothing about it. The tool exists only while the
  feature is on.
- **Paired phones and instances through pi-kit's routes.** The device routes are reviewed remote routes. The owner is always
  allowed; a paired phone or a paired instance only while the owner shares. Switching the feature and sharing stays with the
  owner.
- **A generic view slot in Artifacts.** `ARTIFACT_VIEWS` lets the shell add a view to the panel; the panel does not import
  the devices domain.
- **Hosting off macOS waits for proof.** Android hosting on Linux and Windows is behind
  `PI_KIT_MOBILE_DEVICES_EXPERIMENTAL=1` until it has been run there. Those systems use the devices of a paired Mac.

## Consequences

- The core changes are a handful of small edits: a module import, the bundled-package lists, the settings catalog, the view
  slot, the translations and an icon. Removing the feature is removing the package, the module and the domain.
- The first use needs the network, once, for about 60 MB. Offline machines cannot switch the feature on.
- pi-kit depends on details tapflow does not promise: the browser-side wire protocol, the relay's table layout for the token,
  and the names of its helper binaries. The pin is exact, the knowledge is confined to the sidecar, and a new pin needs a
  live run. A change upstream can still break a new pin outright.
- For a folding iPhone simulator the sidecar goes further and uses tapflow 0.33.0 from the inside, because the runtime
  offers no other way. Each of these is one small class under `packages/mobile-devices/lib/sidecar`, does nothing when the
  member it looks for is gone, and has to be checked against a folding simulator with every new pin:
  - `helper-deadlines.ts` wraps `GuestHelper.onLine` to cancel a command's timeout once the helper answers. 0.33.0 leaves
    it armed and kills its helper ten seconds after every Home or Lock press and thirty after every fold.
  - `simulator-hinge.ts` calls the helper's `hinge` sweep through the agent's `guests` map, and shortens the agent's
    `panelPollMs` and `panelState.holdMs` for eight seconds so the picture follows the lit screen.
  - `simulator-panel.ts` takes the screenshot with `simctl` and names the screen, which the runtime's own screenshot does
    not do.
  - `tapflow-relay.ts` calls the relay's `idrRequester` to ask a device for a keyframe.
  - `simulator-apps.ts` launches an app with `simctl` and writes its bundle id into the agent's `lastBundleIds`, because
    the runtime reads the element tree only of an app it launched from one of its own uploaded builds.
- Sharing is a consent switch, not a security boundary: a paired phone or instance already has the agent and the terminal.
  A phone can tap and swipe but has no keyboard for the device.
- A viewer with no keyframe to start from, or one that fell behind and caught up, has the relay ask the device for one.
- A held device streams to the backend whether or not anybody watches, until it is released after three idle minutes.

## What was run

On macOS 27 with Xcode 27 and the iOS 27.0 runtime: the installer against the real registry, a simulator through the host
under Node 24 and under Electron 44's Node, the REST routes of a real backend, the view in a browser against that backend
(frames, tap, swipe, keys, Home, Stop), the chat command, and an Android 16 emulator through the host.
`e2e/mobile-devices.desktop.e2e.mjs` pairs two isolated instances over HTTPS on loopback and a phone-sized browser through
the gateway, and checks the access rules, a stream and input through the peer session, the view on the phone, and the
streams ending when sharing is switched off.

The same checks also passed once with both instances published through Tailscale Serve on one Mac, under the tailnet's
own certificates.

Not run: two different machines, a real phone, the view inside the workbench of a paired instance, the view next to the
native browser in the desktop app, the tool called by a model, and anything on Linux or Windows.
