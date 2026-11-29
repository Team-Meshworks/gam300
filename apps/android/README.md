# Spatia for Android

A [Trusted Web Activity](https://developer.chrome.com/docs/android/trusted-web-activity): the APK opens
the deployed Spatia site full screen in Chrome. Web deploys update the app; the APK only needs
rebuilding when this project, the site address or the signing key changes.

## Sites

The app has two flavors, one per site. They share a package name, so a phone holds one at a time.

| Flavor        | Opens                              | Opens shared links like             |
| ------------- | ---------------------------------- | ----------------------------------- |
| `production`  | `https://team32.dp-ext8.com/`      | `https://team32.dp-ext8.com/p/…`    |
| `development` | `https://team32.dp-ext8.com:8443/` | `https://team32.dp-ext8.com:8443/…` |

Each flavor owns one site. Production links have no port, and Android only sends a portless link to
a filter that declares no port, so each flavor has its own link filter in
`app/src/<flavor>/AndroidManifest.xml`. A portless filter also matches every other port, so the
production app receives development `:8443` links too. The filter is on
[`LinkActivity`](app/src/main/java/com/teammeshworks/spatia/LinkActivity.java), which opens links
for its own site in the app and sends any other link to a browser. `LauncherActivity` has no link
filter, because it would open any `https` link its own filter matches.

## Download

The **Android APK** workflow builds the APK as a run artifact:

- **Pushes to `main` and `dev`** that touch this folder or `assetlinks.json` build a release-signed
  `spatia-apk-production` (from `main`) or `spatia-apk-development` (from `dev`).
- **Manual runs** (Actions → Android APK → Run workflow) follow the branch the same way unless you
  pick a site. The signing job only runs on `main` and `dev`.
- **Pull requests** build both flavors debug-signed (`spatia-apk-debug`). They work, but with a URL bar.

Install it on a phone by opening the APK and allowing installs from that source.

## Signing and verification

Android hides the URL bar only when the site's `/.well-known/assetlinks.json`
([source](../web/editor/public/.well-known/assetlinks.json)) lists the SHA-256 fingerprint of the key
that signed the APK. Before uploading, [`check-apk.sh`](check-apk.sh) checks that:

- the APK opens the expected site, and only `LinkActivity` filters links, with the right host and port;
- it has exactly one signer with a complete SHA-256 digest;
- a release APK's signer is listed for `com.teammeshworks.spatia` in `assetlinks.json`, and a pull
  request APK is signed with the debug certificate, never a trusted key.

The release key lives only in the `android-release` GitHub environment, whose deployment branch
policy allows `main` and `dev`. Pull request builds never see it.

| Environment secret         | Value                               |
| -------------------------- | ----------------------------------- |
| `SPATIA_KEYSTORE_BASE64`   | the `.jks` keystore, base64-encoded |
| `SPATIA_KEYSTORE_PASSWORD` | keystore password                   |
| `SPATIA_KEY_ALIAS`         | key alias (`spatia`)                |
| `SPATIA_KEY_PASSWORD`      | key password                        |

Keep the keystore out of git. Losing it means installed apps cannot be updated in place, and a new
key needs a new fingerprint in `assetlinks.json`.

## Building locally

Needs JDK 17, the Android SDK (platform 36) and Gradle 8.14. Without `SPATIA_KEYSTORE` the APKs are
debug-signed:

```sh
gradle assembleProductionRelease    # or assembleDevelopmentRelease; -PspatiaPort=… changes 8443
gradle testProductionReleaseUnitTest testDevelopmentReleaseUnitTest
```

The APK is written to `app/build/outputs/apk/<flavor>/release/app-<flavor>-release.apk`. To sign it,
set `SPATIA_KEYSTORE` (the `.jks` path), `SPATIA_KEYSTORE_PASSWORD`, `SPATIA_KEY_ALIAS` and
`SPATIA_KEY_PASSWORD`. Check it with `check-apk.sh <apk> <origin> <release|debug>` (needs
`ANDROID_HOME` and `jq`).
