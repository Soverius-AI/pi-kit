# pi-kit Remote releases

Run the pinned Fastlane version from `apps/remote-client` with Ruby 3.3 or newer, the workspace's pnpm dependencies, and the platform SDK. iOS builds use Xcode on macOS. Android builds use JDK 21 and Android SDK 36.

## Release credentials

Keep the environment file and signing assets under `~/.Dev/pi-kit-remote`, with the directory readable only by the release account and the files set to mode `0600`. On CI, load the same variables through the runner's secret store and pass credential file paths on disk. Set `CI=1` for the release job.

| Environment variables | Required values |
| --- | --- |
| `PI_KIT_IOS_TEAM_ID`, `PI_KIT_IOS_KEYCHAIN`, `PI_KIT_IOS_KEYCHAIN_PASSWORD` | Apple team and the dedicated keychain path and password. Import the app's distribution identity with command-line `codesign` access into that keychain. The build host must have the keychain in its user search list. |
| `PI_KIT_IOS_PROFILE_NAME`, `PI_KIT_IOS_SIGNING_CERT_SHA1` | Name of the installed App Store provisioning profile and fingerprint of its matching distribution identity. The profile must match `ai.soverius.pikit.remote` and include production push notifications. |
| `PI_KIT_ASC_API_KEY_ID`, `PI_KIT_ASC_API_KEY_PATH`, `PI_KIT_ASC_ISSUER_ID` | App Store Connect API key ID, private `.p8` path, and the issuer ID for a team key. Omit the issuer ID for an individual key. Use a principal that can upload builds and manage internal TestFlight for pi-kit Remote. |
| `PI_KIT_TESTFLIGHT_GROUP`, `PI_KIT_IOS_USES_NON_EXEMPT_ENCRYPTION` | Internal group name (defaults to `pi-kit Remote Internal`) and the publisher's approved `true` or `false` export compliance answer. Required encryption documents must already be in App Store Connect where applicable. |
| `PI_KIT_ANDROID_UPLOAD_KEYSTORE`, `PI_KIT_ANDROID_UPLOAD_STORE_PASSWORD`, `PI_KIT_ANDROID_UPLOAD_KEY_ALIAS`, `PI_KIT_ANDROID_UPLOAD_KEY_PASSWORD` | The upload keystore and key registered for this app in Play Console. |
| `PI_KIT_PLAY_UPLOAD_CREDENTIALS` | Path to a Google service account or Workload Identity Federation JSON configuration. Enable the Google Play Developer API for the Google Cloud project and grant the service account permission to release to testing tracks for pi-kit Remote. |

Create the app records and complete their store onboarding once. [Fastlane's Google Play setup](https://docs.fastlane.tools/getting-started/android/setup/) requires uploading the first signed build through Play Console before API uploads can run. Use an individual Apple API key belonging to a release user with pi-kit Remote access if you need to scope it to this app. Apple team API keys apply across all apps in the team. [Apple's App Store Connect API setup](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api)

## Build and submit

```sh
cd apps/remote-client
bundle install
source ~/.Dev/pi-kit-remote/signing.env

# Build, sign, and add the iOS build to the internal TestFlight group.
CI=1 bundle exec fastlane ios internal build_number:2

# Build, sign, and release the Android bundle on Play's internal testing track.
CI=1 bundle exec fastlane android internal version_code:3
```

Use a new build identifier for each upload. Use `fastlane ios release build_number:2` and `fastlane android build version_code:3` to build local files without uploading.

Pass `app_version:1.0.1` to either lane to set the store version of that build; without it the build keeps the version in the project files.

Use `fastlane ios internal build_number:2 upload_only:true` to upload before assigning testers. After Apple processes the build, or if a prior run timed out during processing, use `fastlane ios internal app_version:1.0 build_number:2 distribute_only:true` to assign that exact build to the internal group without rebuilding or reuploading.

## Release from GitHub

Pushing a tag `remote-v<version>`, for example `remote-v1.0.1`, runs `.github/workflows/mobile-release.yml`. It builds both apps with that store version, signs them and uploads them to the internal TestFlight group and to the Google Play internal track. The build identifier is the workflow's run number plus 100, so every run uploads a new build. A manual run of the workflow takes the version and the platform as inputs.

The first step stops the run and names every setting that is missing. The repository holds the release credentials as Actions secrets and variables:

| Secret or variable | Content |
| --- | --- |
| Secrets `PI_KIT_IOS_TEAM_ID`, `PI_KIT_IOS_KEYCHAIN_PASSWORD` | The values of the variables with the same names above. |
| Secret `PI_KIT_IOS_KEYCHAIN_BASE64` | The dedicated signing keychain file, base64 encoded on one line. |
| Secret `PI_KIT_IOS_PROFILE_BASE64` | The App Store provisioning profile, base64 encoded on one line. |
| Variables `PI_KIT_IOS_PROFILE_NAME`, `PI_KIT_IOS_SIGNING_CERT_SHA1`, `PI_KIT_IOS_USES_NON_EXEMPT_ENCRYPTION` | The values of the variables with the same names above. `PI_KIT_TESTFLIGHT_GROUP` is optional. |
| Secrets `PI_KIT_ASC_API_KEY_BASE64`, `PI_KIT_ASC_API_KEY_ID`, `PI_KIT_ASC_ISSUER_ID` | The App Store Connect `.p8` key, base64 encoded on one line, its key ID and, for a team key, the issuer ID. |
| Secret `PI_KIT_ANDROID_UPLOAD_KEYSTORE_BASE64` | The upload keystore, base64 encoded on one line. |
| Secrets `PI_KIT_ANDROID_UPLOAD_STORE_PASSWORD`, `PI_KIT_ANDROID_UPLOAD_KEY_PASSWORD`, variable `PI_KIT_ANDROID_UPLOAD_KEY_ALIAS` | The values of the variables with the same names above. |
| Secret `PI_KIT_PLAY_UPLOAD_CREDENTIALS` | The content of the Google service account JSON file. |

Set a file-valued secret from the signing folder without printing it, for example `base64 < ~/.Dev/pi-kit-remote/app-store-connect.p8 | tr -d '\n' | gh secret set PI_KIT_ASC_API_KEY_BASE64`.
