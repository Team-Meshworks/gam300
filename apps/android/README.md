# Spatia for Android

A [Trusted Web Activity](https://developer.chrome.com/docs/android/trusted-web-activity): the APK opens
the deployed Spatia site full screen in Chrome. Web deploys update the app; the APK only needs
rebuilding when this project, the site address or the signing key changes.

## Download

The **Android APK** workflow builds `spatia.apk` as a run artifact. It runs on pushes and pull
requests that touch this folder or `assetlinks.json`, and can be run by hand (Actions → Android APK →
Run workflow), choosing port `8443` (development, the default) or `443` (production).

Install it on a phone by opening the APK and allowing installs from that source.

## Signing and verification

Android hides the URL bar only when the site's `/.well-known/assetlinks.json`
([source](../web/editor/public/.well-known/assetlinks.json)) lists the SHA-256 fingerprint of the key
that signed the APK. The workflow fails if a release-signed APK does not match it.

CI signs with these repository secrets:

| Secret                     | Value                               |
| -------------------------- | ----------------------------------- |
| `SPATIA_KEYSTORE_BASE64`   | the `.jks` keystore, base64-encoded |
| `SPATIA_KEYSTORE_PASSWORD` | keystore password                   |
| `SPATIA_KEY_ALIAS`         | key alias (`spatia`)                |
| `SPATIA_KEY_PASSWORD`      | key password                        |

Without them the APK is debug-signed: it still opens Spatia, but with a URL bar. Keep the keystore
out of git. Losing it means installed apps cannot be updated in place, and a new key needs a new
fingerprint in `assetlinks.json`.

## Building locally

Needs JDK 17, the Android SDK (platform 36) and Gradle 8.14:

```sh
SPATIA_KEYSTORE=/path/to/spatia-release.jks SPATIA_KEYSTORE_PASSWORD=... \
SPATIA_KEY_ALIAS=spatia SPATIA_KEY_PASSWORD=... \
  gradle assembleRelease            # add -PspatiaPort=443 for production
```

The APK is written to `app/build/outputs/apk/release/app-release.apk`.
