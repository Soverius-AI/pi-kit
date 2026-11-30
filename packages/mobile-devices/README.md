# @pi-kit/mobile-devices

pi-kit's opt-in host for iOS Simulators and Android Emulators. It streams a device's screen and forwards touch,
keyboard and button input, built on [tapflow](https://github.com/jo-duchan/tapflow) (`@tapflowio/*`, MIT).

Nothing from tapflow is bundled. When the feature is turned on, `MobileDevicesRuntime` downloads the packages pinned in
`runtime/manifest.json` from the npm registry, checks each archive against its sha512 integrity and unpacks it into
pi-kit's data folder. No install script runs.

## Parts

| File | Role |
| --- | --- |
| `lib/host.ts` | `MobileDevicesHost`: starts the sidecar and exposes list, boot, watch, input, screenshot, release and stop. The package's only export. |
| `lib/sidecar.ts` | The child process, and the only code that loads tapflow. It runs tapflow's relay and device agents and talks to them with its own client. |
| `lib/sidecar/loopback-guard.ts` | Forces every listener in the sidecar onto `127.0.0.1` and drops connections that carry a browser `Origin`. |
| `lib/runtime.ts` | The runtime installer. |
| `lib/device-stream.ts` | Per-device frame fan-out: a late viewer starts from the last keyframe, a lagging one skips to the next. |
| `runtime/better-sqlite3/index.cjs` | A stand-in for tapflow's SQLite driver over `node:sqlite`, which has no native build to match Electron. |

## Rules the sidecar keeps

- It joins tapflow sessions as a `dashboard` client. An automation client makes the iOS agent build an Xcode test runner
  and install it on the simulator.
- It shuts down a device only if it started that device, on release or on stop.
- The relay's idle shutdown is turned off; tapflow would otherwise shut down any device five minutes after its viewer left.
- The host and the sidecar must run on the same Node binary. They exchange frames with V8 serialization, whose format
  differs between Node and Electron builds.

## Updating tapflow

```bash
npm install --package-lock-only --ignore-scripts --save-exact @tapflowio/relay@<version> @tapflowio/ios-agent@<version> @tapflowio/android-agent@<version>
node scripts/manifest.mjs <that folder>/package-lock.json
```

Then run the tests and a live check against a simulator: tapflow changes its wire protocol in minor releases.

## Tests

```bash
pnpm exec nx test mobile-devices
```

The tests use a fake relay and need neither tapflow nor a simulator.
