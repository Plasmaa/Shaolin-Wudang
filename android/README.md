# Shaolin & Wudang Admin — Android TWA

Minimal Kotlin-free Trusted Web Activity wrapper around `https://shaolin-wudang.zarifpious.workers.dev/admin/attendance` using `com.google.androidbrowserhelper:androidbrowserhelper`.

## Requirements

- **JDK**: 17 (Temurin)
- **Gradle**: `8.10.2` (no Gradle wrapper binaries are committed; CI installs Gradle via `gradle/actions/setup-gradle`)
- **Android SDK**: `compileSdk 35`, `targetSdk 35`, `minSdk 23` (`platforms;android-35`, `build-tools;35.0.0`), Android Gradle Plugin `8.8.2`

## Building Locally

### Unsigned release build (no keystore required)

```bash
gradle -p android assembleRelease
```

Outputs `android/app/build/outputs/apk/release/app-release-unsigned.apk`.

### Signed release build

Store your PKCS#12 keystore **outside this repository** (for example `~/.android/shaolin-wudang-release.p12`). Never commit a `.p12`, `.jks`, or `.keystore` file.

```bash
export ANDROID_KEYSTORE_PATH="$HOME/.android/shaolin-wudang-release.p12"
export ANDROID_KEYSTORE_PASSWORD="..."
export ANDROID_KEY_ALIAS="..."
export ANDROID_KEY_PASSWORD="..."
export ANDROID_VERSION_CODE=1
export ANDROID_VERSION_NAME="1.0.0"

gradle -p android assembleRelease
```

Outputs `android/app/build/outputs/apk/release/app-release.apk`.

## Changing the Domain

Edit the single `twaHost` line in `android/app/build.gradle`:

```groovy
def twaHost = 'your-custom-domain.example'
```

`defaultUrl`, `manifestPlaceholders.hostName`, and the `asset_statements` string resource all derive from `twaHost`. Make sure `/.well-known/assetlinks.json` is also served from the new domain.

## Digital Asset Links (`assetlinks.json`)

For the TWA to open in fullscreen without the Chrome URL bar, `https://<twaHost>/.well-known/assetlinks.json` (`public/.well-known/assetlinks.json`) must list the SHA-256 fingerprint of your release signing certificate:

```bash
keytool -list -v -keystore "$HOME/.android/shaolin-wudang-release.p12" -storetype PKCS12 -alias "<your-alias>"
```

Copy the `SHA256` colon-separated fingerprint into `public/.well-known/assetlinks.json` (`sha256_cert_fingerprints`) and redeploy the Cloudflare Worker.

## CI / GitHub Actions Secrets

`.github/workflows/android.yml` builds and verifies the signed APK on `workflow_dispatch` or tags matching `android-v*`. Configure these repository secrets:

- `ANDROID_KEYSTORE_BASE64`: base64-encoded PKCS#12 keystore
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`
