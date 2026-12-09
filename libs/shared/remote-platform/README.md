# shared-remote-platform

`@pi-kit/remote-platform` (tags `scope:shared`, `type:util`): `CloudPlatform`, what pi-kit Cloud needs from the device it runs on, and `WebCloudPlatform`, its browser implementation.
The Capacitor implementation is in `apps/remote-client`, which provides one of the two in `app.config.ts`; no library imports `@capacitor/*`.

A `CloudPlatform` method rejects with a `CloudNativeError`. Its `code` is one of `CloudNativeErrorCode`, the closed list the Android and iOS plugins reject with (`unknown` for anything else), and `CloudNativeError.key(error, fallback)` gives the catalog key under `cloud.access.nativeErrors` for a known code, or the caller's own sentence otherwise.

Run `nx test shared-remote-platform` for the unit tests.
