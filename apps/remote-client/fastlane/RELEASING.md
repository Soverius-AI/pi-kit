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
| `PI_KIT_PLAY_UPLOAD_CREDENTIALS` | Path to a Google service account or Workload Identity Federation JSON configuration. Enable the Google Play Developer API for the Google Cloud project and grant the service account permission to release to testing tracks for pi-kit Remote. Sending a build to production also needs permission to edit the store listing and to release to production. |
| `PI_KIT_PLAY_RELEASE_STATUS` | `completed` (the default) or `draft`: the status `fastlane android internal` gives the release on the internal track. |
| `PI_KIT_REVIEW_FIRST_NAME`, `PI_KIT_REVIEW_LAST_NAME`, `PI_KIT_REVIEW_PHONE`, `PI_KIT_REVIEW_EMAIL` | The person App Review contacts. Only `fastlane ios review` reads them. |
| `PI_KIT_REVIEW_DEMO_USER`, `PI_KIT_REVIEW_DEMO_PASSWORD`, `PI_KIT_REVIEW_NOTES` | The reviewers' demo account and the notes that tell them how to test. They are never stored in the repository. A draft of the notes is in [STORE-LISTING.md](STORE-LISTING.md). |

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

Google Play accepts only draft releases through its interface until the app has been published once, so set `PI_KIT_PLAY_RELEASE_STATUS=draft` until then and remove it afterwards. A draft release reaches the internal testers only after someone rolls it out by hand in Play Console.

Use a new build identifier for each upload. Use `fastlane ios release build_number:2` and `fastlane android build version_code:3` to build local files without uploading.

Pass `app_version:1.0.1` to either lane to set the store version of that build; without it the build keeps the version in the project files.

Use `fastlane ios internal build_number:2 upload_only:true` to upload before assigning testers. After Apple processes the build, or if a prior run timed out during processing, use `fastlane ios internal app_version:1.0 build_number:2 distribute_only:true` to assign that exact build to the internal group without rebuilding or reuploading.

## Store listing

The texts both stores show are under `fastlane/metadata`, in English and German; [STORE-LISTING.md](STORE-LISTING.md) lists them with their limits, the inputs only the publisher can give and the data practices behind the stores' privacy forms. The iPhone screenshots are in `fastlane/screenshots/<locale>`, the Android ones in `fastlane/metadata/android/<locale>/images/phoneScreenshots`, beside the Google Play icon and feature graphic that `node apps/remote-client/fastlane/store-graphics.mjs` draws from the design system.

```sh
# Check the texts and images against the stores' limits. Contacts no store.
bundle exec fastlane listing_check

# Upload the texts and screenshots to version 1.0 in App Store Connect. Nothing is submitted.
CI=1 bundle exec fastlane ios listing app_version:1.0

# Upload the texts, screenshots, icon and feature graphic to Google Play. No track changes.
CI=1 bundle exec fastlane android listing version_code:3
```

`ios listing` replaces the texts and screenshots of that version, creates the version if App Store Connect has none that can be edited, adds a language the app does not have yet, and sets the version to be released by hand. A URL or copyright file that is not in `fastlane/metadata` leaves the value in App Store Connect as it is. `android listing` replaces the listing of both languages; once the app is published, Google Play reviews a changed listing before it shows it. It needs the version code of a build that is on the internal track, because Google Play's interface attaches every change to a release, and it leaves that release and its notes untouched.

## Submit for review

Upload the builds to internal testing first, and upload the listing. Then:

```sh
# Select build 2 for version 1.0 and submit it to App Review.
CI=1 bundle exec fastlane ios review app_version:1.0 build_number:2

# Copy version code 3 from the internal track to production, as a draft.
CI=1 bundle exec fastlane android review version_code:3
```

`ios review` uploads the texts again, without the screenshots, together with the review contact, the demo account and the notes, runs Fastlane's check of the texts, selects the build and submits the version. By default the version is released by hand: after approval it waits in **Pending Developer Release** until someone releases it in App Store Connect. With `release:automatic` (the workflow's **release** input) Apple releases it as soon as it is approved. The lane stops before contacting Apple when a `PI_KIT_REVIEW_*` variable or the export compliance answer is missing. Apple refuses the submission while the privacy policy URL, the category, the age rating or the App Privacy answers are missing.

`android review` creates a draft release on the production track from the internal build, with the release notes of `changelogs`. A draft reaches nobody: open **Production** in Play Console, check the release and send it for review there. It is a draft and not a staged rollout for two reasons: Google Play accepts only draft releases through its interface while an app has never been published, and the first production release cannot be staged. The reviewers' demo account for Google Play is entered in Play Console under **App content → App access**.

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
| Variable `PI_KIT_PLAY_RELEASE_STATUS` | Optional. `draft` while the app has never been published; unset, the workflow uses `completed`. |

`.github/workflows/mobile-review.yml` runs the listing and review lanes. It starts only by hand (**Run workflow**), never from a tag: choose `listing` or `review`, the platform, the store version, and the build that is already in the store. `review` also needs the confirmation `review <version>`, for example `review 1.0`. Both jobs run in the `store-review` environment; give that environment required reviewers in the repository settings so that a second person approves each run. The workflow reads the `PI_KIT_REVIEW_*` values as secrets of the same names, which also keeps them out of the logs. The screenshots and graphics it uploads are the ones committed at the ref it runs on.

Set a file-valued secret from the signing folder without printing it, for example `base64 < ~/.Dev/pi-kit-remote/app-store-connect.p8 | tr -d '\n' | gh secret set PI_KIT_ASC_API_KEY_BASE64`.
