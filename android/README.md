# VinylSync for Android

A small app that opens your VinylSync server, gives it the microphone and updates itself. Android 9 or later. The server needs HTTPS: Android does not give the microphone to pages without it.

- **Server.** It asks for the address on first start; change it in Settings → Application.
- **Microphone.** Only for your server and only after you allow it. Android silences it while the app is in the background, so the app keeps the screen on.
- **Updates.** On opening, and at most every six hours, it looks at the latest GitHub release of this repository and offers to install it if it is newer. It first checks size, SHA-256, package, version and signature. Android asks for permission once, and may ask you to confirm the installation. The app closes when it updates.

## Build

JDK 21 and the Android SDK (platform 36, build-tools 36.0.0).

```sh
./gradlew testDebugUnitTest lintRelease assembleDebug
```

For a signed version, set `VINYLSYNC_SIGNING` to a file outside the repository with `storeFile`, `storePassword`, `keyAlias` and `keyPassword`. `-PdefaultServer=https://…` prefills the server address; published versions never carry one.

**Keep the key safe.** Without it the installed apps cannot be updated: they would have to be uninstalled.

## Publish

Raise `versionCode` and `versionName` in `build.gradle.kts`, merge, and from `main`:

```sh
python3 android/publish.py "What is new"
```

`--check` does everything except publishing. The app follows the release marked as *latest*, so publish any other kind of release with `--latest=false`.
