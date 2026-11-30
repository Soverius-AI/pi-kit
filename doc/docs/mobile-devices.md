---
title: Mobile devices
---

# Mobile devices

pi-kit can show the iOS Simulators and Android Emulators of a computer in the Artifacts panel and let you, and pi, operate
them: tap, swipe, type, press hardware buttons, take screenshots. It is off until you switch it on, and nothing for it ships
inside the app: switching it on downloads a device runtime.

The runtime is [tapflow](https://github.com/jo-duchan/tapflow) (MIT). pi-kit's part is the `@pi-kit/mobile-devices` package,
a thin backend module and a renderer domain ([ADR-0039](adr/0039-mobile-devices-through-a-downloaded-runtime.md)).

## Turn it on

**Settings › Mobile devices › Use the simulators and emulators of this computer**, or `/mobile-devices on` in a chat. The
chat command asks first. pi can also ask: when a task needs a device and mobile devices are off, its tool's `enable` action
puts the same question to you in the thread, and nothing is switched on or downloaded until you allow it. A session with
nobody to ask is refused.

Switching it on:

1. Downloads the pinned runtime from the npm registry into `<data folder>/mobile-devices/runtime/<version>` (141 packages,
   about 60 MB). Every archive is checked against its sha512 before it is unpacked, and no install script runs. The section
   shows the progress; a failed download says why.
2. Adds a **Mobile devices** view to the Artifacts panel, next to Browser.
3. Lets the `pi_mobile_device` tool of the sessions operate the devices. The tool is always there; while mobile devices
   are off it only answers `enable`.

Switching it off stops the device host, shuts down the devices pi-kit started and removes the view; the tool goes back to answering only `enable`. The runtime
stays on disk; delete `<data folder>/mobile-devices` to remove it.

The choice is saved in `<agent dir>/mobile-devices.json`, the same file `/mobile-devices on | off | share on | share off`
writes. `/mobile-devices status` says what is on, how far the runtime is and what the computer can run.

## What a computer can run

| | Needs | State |
|---|---|---|
| iOS Simulators | A Mac with Apple silicon and Xcode with its command line tools | Verified on macOS 27 with Xcode 27 |
| A folding iPhone simulator (iPhone Duo) | The same, and an iOS runtime that has the device (iOS 27.1) | Verified with Xcode 27.2 and iOS 27.1 |
| Android Emulators on macOS | The Android SDK (Android Studio) | Verified with an Android 16 emulator |
| Android Emulators on Linux and Windows | The Android SDK | Not verified; off unless `PI_KIT_MOBILE_DEVICES_EXPERIMENTAL=1` |

A computer that can host neither keeps the switch disabled. It can still use the devices of a paired Mac, see
[Paired phones and instances](#paired-phones-and-instances).

The Android SDK is found through `ANDROID_HOME`, `ANDROID_SDK_ROOT`, its usual folder
(`~/Library/Android/sdk`, `~/Android/Sdk`, `%LOCALAPPDATA%\Android\Sdk`) or `adb` on the `PATH`.

## The view

Open Artifacts and choose **Mobile devices**. Pick a device and press **Start**: pi-kit starts it if it is off and streams
its screen. A press, a drag and the keyboard go to the device. While a device is shown, its controls sit in a pill under
the screen: **Home** and **Lock** are the hardware buttons, and **Stop** ends the stream and shuts the device down if
pi-kit started it.

- A folding iPhone simulator has a fold button in that pill; its icon shows whether the device is shut, part open or
  flat. It opens a second pill with a slider for how far the device is open, from 0 % (shut) to 100 % (flat), between a
  button that shuts it and one that lays it flat. The hinge follows the slider while you drag it, and the picture
  changes to the screen that is lit a second or two after the device changes it: the cover below roughly a third open,
  the inner screen above. Another device that folds gets its postures in the pill as the runtime names them. A fold made
  elsewhere, in Xcode's Device Hub for example, shows here too.
- A screen that is turned is drawn upright, and a touch lands where you see it.
- An iOS simulator is drawn inside the body Xcode draws for it, with its side buttons and its screen corners. A folding
  simulator keeps one scale for both of its bodies: the cover is half as wide as the unfolded device, so opening it
  looks like opening it. An Android emulator has no such picture and shows its screen alone.
- A device that was already running is used as it is, and pi-kit never shuts it down.
- The stream stops while the panel is hidden or shows the browser, and picks the device up again when the view comes
  back: a device this computer already holds is shown without pressing Start.
- A device nobody watches or operates for three minutes is released, and the device host stops when none is left.
- While pi operates a device the view says so and your input is paused. pi waits a moment for a finger that is down and
  otherwise gets a conflict it can retry.
- Only key presses reach the device. Pasting and input methods that insert text without key events do not.

## The tool

`pi_mobile_device` takes an `action` and, for everything but `list`, a `device` id:

| Action | Parameters | Result |
|---|---|---|
| `enable` | | Switches mobile devices on after asking the person, and waits for the runtime |
| `list` | | One line per device: id, name, platform, system version, state |
| `boot` | | Starts the device and its screen |
| `launch` | `app` | Starts an installed app by its bundle id (iOS) or package name (Android) |
| `elements` | | The named elements on screen: role, name and the point to tap; a switch also says whether it is on |
| `screenshot` | | The screen as an image (JPEG on iOS, PNG on Android) |
| `tap` | `x`, `y` | |
| `swipe` | `x`, `y`, `toX`, `toY`, `durationMs` (300 when omitted) | |
| `type` | `text` | Types into the focused field |
| `key` | `key`, `modifiers` | A key code such as `Enter` or `KeyA` |
| `button` | `button` | A hardware button such as `home` or `lock` |
| `posture` | `posture`, `angle` | Without either: how the device is folded, which postures it has and where its hinge is. `posture` folds or unfolds it; `angle` sets the hinge in degrees, 0 shut and 180 flat |

Positions are fractions of the screen as a screenshot shows it: `0,0` is the top left and `1,1` the bottom right. Every
action but `list` starts the device first when it is off. Folding changes the screen and its size, so a position from a
screenshot taken before the fold is no longer right.

Reading `elements` is the fast way to find a control: after the first read of a device, which takes up to a minute, a
read answers in about half a second and needs no picture. On iOS the elements are those of the app `launch` started; an
app opened by a tap has to be launched once so the runtime knows which one to read. On Android they are whatever is on
screen, the home screen included, and the first read takes a few seconds. The point given for a switch is its knob at the right
end, because a tap on the middle of a settings row does not flip it.

The tool reaches the backend over the plugin event
[`pi-kit:mobile-devices:call`](plugins.md#pi-kitmobile-devicescall), so it works in a thread's own session. Whether the
session of a background agent can use it has not been tested.

## Paired phones and instances

**Settings › Mobile devices › Share with paired devices and instances** lets your
[paired phones and paired pi-kit instances](remote-access.md) see and operate this computer's devices.

- **On a phone**, the Mobile devices view appears in Artifacts of the computer it is paired with.
- **On another instance**, open a project of the sharing instance from the environment switch: its devices appear in
  Artifacts there, with the same view.

| Caller | Sharing off | Sharing on |
|---|---|---|
| This computer | allowed | allowed |
| A paired phone | 404 | allowed |
| A paired instance | 404 | allowed |

- Only the owner can switch mobile devices or sharing on and off; Settings on a phone does not list the section.
- Switching sharing off ends the streams of phones and paired instances at once.
- The backend logs when a paired phone or instance starts or watches a device.
- The device runtime is never exposed. Phones and paired instances reach the reviewed routes through the gateway and the
  peer session, as they do for everything else.
- A phone has no keyboard for the device: taps and swipes work, typing does not.

Sharing is a consent switch, not a security boundary: a paired phone or instance can already use this computer's agent and
terminal.

## What pi-kit does to a device

- **Starts it** when it is off. Simulators are booted with `simctl`; emulators launch without a window, without audio and
  without loading or saving a snapshot.
- **Never erases or resets it.** The runtime can; pi-kit never sends those options.
- **Shuts it down only if pi-kit started it**, on Stop, on release after three idle minutes, when mobile devices are switched
  off and when the backend stops.
- **Android:** dismisses the lock screen. `launch` starts an app with `adb shell am start`, and `elements` reads the
  screen with the emulator's own UI dump; nothing is installed.
- **iOS:** typed text travels through the simulator's pasteboard, which is put back afterwards.
- **iOS, the first `elements` read:** the runtime builds a small UI-test runner with `xcodebuild` (once per runtime
  install), installs it in the simulator and keeps a test session open for that device until it is released. Nothing is
  installed before the tool asks for elements.
- **A folding iPhone simulator:** the runtime folds it through a helper it runs inside the simulator. pi-kit takes the
  screenshot of the lit screen with `simctl` itself, because the runtime's screenshot fails on a device with two
  screens. It sets a hinge angle by calling that helper's sweep directly, because the runtime offers only folded and
  unfolded. And it cancels the helper's timeout once a command is answered: tapflow 0.33.0 leaves it armed and restarts
  the helper ten seconds after every Home or Lock press and thirty after every fold.

## How it is built

```mermaid
flowchart LR
  renderer["Renderer\nMobile devices view, Settings section"]
  backend["Backend\napps/backend/src/mobile-devices"]
  sidecar["Sidecar process\n(the only code that loads tapflow)"]
  devices["Simulators and emulators"]
  peer["A paired instance"]
  renderer -->|"REST and an NDJSON stream"| backend
  peer -->|"peer session, reviewed routes"| backend
  backend -->|"IPC"| sidecar
  sidecar --> devices
```

- **`packages/mobile-devices`** is a pi package. `dist/host.js` is what the backend loads: the settings file, the runtime
  installer and `MobileDevicesHost`. `extensions/mobile-devices.ts` brings the tool and the command.
- **The sidecar** runs tapflow's relay and device agents in a process of its own and talks to them with its own client.
  Every listener in that process is forced onto `127.0.0.1`, connections that carry a browser `Origin` are dropped, and the
  token for the relay's HTTP routes never leaves the process. The host and the sidecar must run on the same Node binary.
- **The backend module** installs the runtime, starts the host with the first use, keeps one viewer list per device and
  decides who operates it. Video is H.264 (JPEG as a fallback), sent as base64 lines of an NDJSON stream so it passes the
  gateways unchanged.
- **Flow control.** A viewer acknowledges the frames it has rendered. With 90 unacknowledged frames it gets no more until it
  acknowledges, and then continues at the next keyframe. A viewer that joins late starts at the last keyframe. A viewer
  with no keyframe to start from, or one that has caught up again, has the relay ask the device for a fresh one.
- **Folding and turning.** The `postures` line of the stream carries the postures of the device, the one it is in, how
  far the picture is turned (0, 90, 180 or 270 degrees clockwise to stand it up) and the hinge angle where it can be set
  (`null` elsewhere). The sidecar turns the positions of
  touches back into the device's own frame, so every caller works in the upright screen.
- **The body.** The `bezel` line carries the picture of the device's body as a PNG, its size, where the screen sits in
  it, the radius of each screen corner and, for a device with more than one screen, the one length every body is sized
  by. The runtime renders it from Xcode's device chrome; pi-kit passes it on once per body and again when it changes.
  The picture is in the body's own frame, and the view turns it by the same quarter turns as the screen.
- **The renderer** decodes with WebCodecs onto a canvas. The Artifacts panel knows nothing about devices: `ARTIFACT_VIEWS` in
  `libs/artifacts/data` is a slot that `app.config.ts` fills.

## HTTP API

All under `/api/mobile-devices`; the schemas are in `libs/shared/protocol/src/mobile-devices.ts`.

| Route | What |
|---|---|
| `GET` `/` | The state: on, shared, runtime, what the computer can run |
| `PUT` `/` | Switch mobile devices or sharing on or off (owner only, never remote) |
| `GET` `/devices` | The devices, which of them pi-kit holds and who operates each |
| `POST` `/devices/:id/boot` | Start and hold a device |
| `GET` `/devices/:id/stream` | The screen, as NDJSON: `ready`, `frame`, `driver`, `postures`, `end` |
| `POST` `/devices/:id/ack` | A viewer's last rendered frame |
| `POST` `/devices/:id/input` | Touches, text, keys, buttons, a posture to take and a hinge angle, in order |
| `GET` `/devices/:id/screenshot` | The screen as a base64 image |
| `POST` `/devices/:id/release` | Let go of a device |

The device routes answer 404 while mobile devices are off, 404 to a paired phone or instance while they are not shared,
and 503 while the runtime is still being installed.

## Limits

- Typed text is sometimes acknowledged without arriving right after a simulator's cold boot. Typing again works.
- A held device keeps streaming to the backend while nobody watches, until it is released.
- A hinge moved while a folding simulator is still on its first boot can leave the view on a dark screen. Shut the
  device and open it again with the slider's buttons.
- The hinge angle is the one pi-kit set last. The simulator does not report it, so after a fold made in Device Hub the
  slider shows 0 % or 100 %, whatever the angle is. Turning the device is not offered.
- The three fixes for a folding iPhone simulator reach into tapflow 0.33.0. A new pin needs them checked again; where
  one no longer fits, the hinge slider is not offered or the sidecar logs that the helper restarts.
- Folding an Android emulator goes through the same control and is not verified on a device. A turned Android picture
  is shown as the runtime sends it.
- Not included: physical devices, app install from pi-kit and audio.

## Testing

- `pnpm exec nx test mobile-devices` runs the package's tests against a fake relay; they need neither the runtime nor a
  device. The backend module and the renderer libraries have their own specs.
- `PI_KIT_MOBILE_DEVICES_E2E_UDID=<udid> node --test e2e/mobile-devices.desktop.e2e.mjs` is the live check: two isolated,
  paired instances and a phone-sized browser share one iOS Simulator. It downloads the runtime, boots the simulator and
  shuts it down again, and is skipped without the variable.

## Updating the runtime

The pinned versions and hashes are in `packages/mobile-devices/runtime/manifest.json`, generated from a lockfile by
`packages/mobile-devices/scripts/manifest.mjs`. tapflow changes its wire protocol in minor releases, so a new pin needs the
package's tests and a live run against a simulator and an emulator. The package's `README.md` has the steps.

## Licences

tapflow is MIT licensed and is downloaded, not redistributed. It bundles scrcpy-server and includes code derived from
baguette and the Android Emulator's protocol definitions, all Apache-2.0. `packages/mobile-devices/NOTICE` lists them.
