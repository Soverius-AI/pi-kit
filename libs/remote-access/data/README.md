# remote-access-data

`@pi-kit/remote-access/data`: `RemoteAccessStore` (a root store: pairing, browser sign-in, session restore, expiry, mobile token renewal and sign-out; its features are in `src/lib/access`), `MobileCloudSession` (the mobile app's sign-in, stored session and renewal), `DirectRemote` (the tailnet address the mobile app opens) and `CloudLanguage` (the remembered language). Other Cloud domains import these through `@pi-kit/remote-access/api`.
