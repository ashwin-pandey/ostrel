<p align="center">
  <img src="assets/ostrel-logo.svg" alt="Ostrel" width="112" height="112">
</p>

<h1 align="center">Ostrel</h1>

<p align="center">
  A manga and comic reader for iPhone and Android.<br>
  Your library, your sources, your device. No accounts, no servers, no content included.
</p>

<p align="center">
  <b>Apache-2.0</b> &nbsp;&middot;&nbsp; <b>iOS 15+</b> &nbsp;&middot;&nbsp; <b>Android 8+</b> &nbsp;&middot;&nbsp; <b>Early development</b>
</p>

<!-- release:start -->
<p align="center">
  Latest iOS build <b>0.5.3</b> (build 495), 2026-12-06
</p>
<!-- release:end -->

<p align="center">
  <a href="#installation">Install</a> &nbsp;&middot;&nbsp;
  <a href="#building-from-source">Build</a> &nbsp;&middot;&nbsp;
  <a href="#architecture">Architecture</a> &nbsp;&middot;&nbsp;
  <a href="#contributing">Contribute</a>
</p>

---

## Contents

- [Overview](#overview)
- [Features](#features)
- [Screenshots](#screenshots)
- [Platform support](#platform-support)
- [Installation](#installation)
- [Sources](#sources)
- [Building from source](#building-from-source)
- [Architecture](#architecture)
- [Security and privacy](#security-and-privacy)
- [Known limitations](#known-limitations)
- [Project layout](#project-layout)
- [Development](#development)
- [Contributing](#contributing)
- [Legal](#legal)
- [License](#license)

## Overview

Ostrel is a reader for iPhone and Android phones. It keeps everything on the device: your library, reading history, downloads and settings. There is no Ostrel server and no Ostrel account.

Ostrel ships **no sources and no default repository**. You decide what to add, and you confirm it at the moment you add it. What you read, and whether you may read it, is your responsibility.

- It does not bundle, host, mirror or recommend any content source.
- It never installs anything automatically.
- It has no hosted component. A web app is not part of the plan until it is approved separately.

## Features

- **Reader.** Paged and webtoon modes, automatic cropping of blank margins, and bounded memory on very long chapters.
- **Library.** Categories, unread counts, history grouped by series, and a library update check that never installs anything by itself.
- **Offline.** Download chapters, with a storage cap and a Wi-Fi-only option.
- **Private by default.** The library database is encrypted, and its key is held only in the iPhone Keychain, or in the Android Keystore on Android.
- **Resilient networking.** Failed images retry on their own when the network returns.
- **Backup and restore.** A small file with your categories, library and history. Restoring never adds a source for you.

## Screenshots

<table align="center">
  <tr>
    <td align="center" width="33%"><img src="docs/screenshots/first-run.png" alt="Ostrel on first launch: Library with no sources yet and an Add a repository button"></td>
    <td align="center" width="33%"><img src="docs/screenshots/preview-library.png" alt="Design preview of the Library screen with example series"></td>
    <td align="center" width="33%"><img src="docs/screenshots/preview-detail.png" alt="Design preview of a series page with a chapter list"></td>
  </tr>
  <tr>
    <td align="center"><sub>First launch (the running app). Ostrel starts empty: it includes no sources, and you add a repository of your own.</sub></td>
    <td align="center"><sub>Library (design preview with example content)</sub></td>
    <td align="center"><sub>Series page (design preview with example content)</sub></td>
  </tr>
</table>

<p align="center"><sub>The second and third images are design previews with made-up titles and an example source, not screenshots of the running app. Their colours are approximate.</sub></p>

## Platform support

| Platform | State | Installed with | Sources |
|---|---|---|---|
| iOS | Works on a real iPhone as a sideloaded app. Early development. | A sideloading tool and a free Apple ID | Sandboxed packages; Android extensions with a separately built Java runtime |
| Android | Works on a real phone as a signed `.apk`, built from the same core and screens as iOS. Early development. | Opening the `.apk` | Sandboxed packages. Android extensions are not available yet |
| Web app | Not planned until it is approved separately. | | |

The two apps share code but are released and numbered separately. iOS versions come from the root `package.json` (tags like `v0.5.3`); Android versions come from `apps/android/package.json` (tags like `android-v0.1.0`). Each has its own changelog.

## Installation

### Android

Each Android release has a signed `.apk` and a checksum file, on the Releases page under a tag that starts with `android-v`. No Android release is published yet; until one is, build the app from source (see Building from source).

1. On the phone, open the latest `android-v...` release and download the `.apk` and the `.sha256` file. On a computer you can check the file with `shasum -a 256 -c Ostrel-<version>-android.apk.sha256`.
2. Open the `.apk`. Android asks you to allow installs from the app you opened it with (your browser or file manager); allow it for this install. Play Protect may warn about an app it has not seen before.
3. Open Ostrel. It starts empty: add a repository you choose, and confirm the notice.

The `.apk` is signed with the project's release key, whose SHA-256 fingerprint is `36:01:9A:57:35:75:72:28:F3:8E:75:81:00:88:BC:F0:02:36:57:D9:A5:24:65:33:2A:61:B1:08:78:8E:CD:63`. You can see the signer of a downloaded file with `apksigner verify --print-certs`.

**Updating.** Install a newer `.apk` over the old one. Your library stays, because it is the same app signed by the same key. Do not uninstall first: removing the app removes its data and the key that protects the library. A debug build is signed with a different key, so a phone that has one must uninstall it before it can take a release build.

**Backups.** Android's own cloud backup and device transfer are off, on purpose: the library is encrypted with a key that stays in this phone's Keystore, so a copy could not be opened elsewhere. Use Ostrel's own backup file (More, Backup) to move a library.

### iOS

Each iOS release has an **unsigned** `.ipa`, a checksum file and a `source.json` file. It is unsigned on purpose: an iOS signature is tied to the Apple account that made it and to the phones registered under that account, so a signature from the project could not work on anyone else's iPhone. You sign it yourself, with a free Apple ID, using a sideloading tool. The one this project is set up for is **SideStore**: it needs a computer once for setup, and after that it refreshes your apps on the phone itself.

1. Set up SideStore on your iPhone once (see [Set up SideStore](#set-up-sidestore-once) below).
2. Open the latest Ostrel release (a tag like `v0.5.3`) on this repository's Releases page and copy the link to `source.json`.
3. In SideStore, open Sources, add that link, then install Ostrel from it. (Or download the `.ipa`, check it against the checksum file, and open it with SideStore.)
4. If iOS says the developer is not trusted, trust your own Apple ID under Settings, General, VPN and Device Management.

The iOS build runs sandboxed packages only unless you build the Java runtime yourself (see [Building from source](#building-from-source)). Sideloading with a free Apple ID means the install expires after 7 days and has to be refreshed. The app shows a countdown and offers a backup before that happens. The full guide is in [docs/IOS_SIDELOAD.md](docs/IOS_SIDELOAD.md).

#### Set up SideStore once

You need a Mac or Windows PC for this step only, a USB cable, and a free Apple ID. This follows SideStore's own install guide (on its documentation site), which is the source of truth; if it differs from this page, follow it.

1. On the iPhone, turn on **Developer Mode** (Settings, Privacy and Security, Developer Mode, then restart).
2. On the computer, install **iloader** (linked from SideStore's guide). Connect the phone by cable, unlock it and tap **Trust**.
3. In iloader, sign in with your Apple ID and choose **Install SideStore (Stable)**. Use the Apple ID you will always use for Ostrel.
4. On the phone, trust the new developer app under Settings, General, VPN and Device Management.
5. Install **LocalDevVPN** (from the App Store) and tap **Connect**. SideStore uses this on-device VPN to talk to the phone itself; no traffic leaves it. Keep it connected.
6. Open SideStore and sign in with the same Apple ID. If it asks for the pairing file, import the one iloader saved to the phone (it is shown in Files under On My iPhone, SideStore).
7. In SideStore's My Apps, check that SideStore itself shows a countdown and that background refresh is on. Leave the phone on Wi-Fi once a day with the screen unlocked now and then; refreshes happen when SideStore gets to run, so open it if the countdown gets low.

After this the computer is not needed. If SideStore later reports an invalid or expired pairing file, or a VPN error, repeat steps 2 and 3 with iloader to replace it.

Other sideloading tools that sign with your own Apple ID also work with the `.ipa`. These are independent projects: Ostrel does not bundle, endorse or support them, and they handle your Apple ID, so choose one you trust.

**The 7-day limit.** An app signed with a free Apple ID stops opening after 7 days. Ostrel shows a countdown and a warning before then, but the app cannot re-sign itself. SideStore renews the signature for you when it can, which depends on SideStore working on your phone, so keep an eye on the countdown and do not rely on it blindly. Always use the same Apple ID and the same tool: if you switch, iOS may treat the new install as a different app and remove the old one with its data, and the key that protects your library may no longer be reachable. Make a backup first (More, Backup). A paid Apple Developer account lasts a year instead of 7 days; that has not been tried.

## Sources

| | Sandboxed packages | Android extensions (experimental) |
|---|---|---|
| What they are | Small JavaScript packages | Extension packages in the Mihon and Komikku format |
| How they run | A QuickJS sandbox in a worker, with a declared list of domains and permissions | An on-device Java runtime, started on demand |
| Trust | Signed by the repository key (ed25519), hash-pinned, re-approved when permissions widen | Signer certificate must match the repository key, and the package hash is pinned at first install |
| Available on | iOS and Android | iOS only, with a separately built runtime |
| Status | The main path | Early. Compatibility is partial and varies by extension |

Android extensions are an independent project's format. Ostrel is not affiliated with, or endorsed by, any extension or reader project.

## Building from source

You need Node 22 or newer and pnpm 12. Run `pnpm install` once at the repository root.

### Android

Requires a JDK 21 and the Android SDK (the command line tools are enough; Gradle fetches the platform it needs once the licences are accepted). Set `JAVA_HOME` and `ANDROID_HOME`, and make sure `adb` is on your path. No Mac, Xcode or Apple account is needed, and no step is shared with the iOS build.

```sh
# Debug build (signed with the debug key; installs directly)
pnpm --filter @ostrel/android debug
adb install -r apps/android/android/app/build/outputs/apk/debug/app-debug.apk
```

A release build is signed from environment variables, never from a file in the repository:

```sh
export OSTREL_ANDROID_KEYSTORE=<path to your keystore>
export OSTREL_ANDROID_KEYSTORE_PASSWORD=<store password>
export OSTREL_ANDROID_KEY_ALIAS=<key alias>
export OSTREL_ANDROID_KEY_PASSWORD=<key password>
pnpm --filter @ostrel/android release
# apps/android/android/app/build/outputs/apk/release/app-release.apk
```

Keep your keystore safe and backed up: a phone only accepts an update that is signed with the same key as the installed app. Pushing a tag such as `android-v0.1.0` (it must match `apps/android/package.json`) runs the `release-android` workflow, which builds and signs the `.apk` and prepares a **draft** release for you to review. It reads the key from four repository secrets: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`. Without them the workflow ends without building.

The app identifier is provisional, like the iOS bundle identifier: it is chosen for good before the first release anyone depends on, because changing it later starts the app with empty data.

### iOS

You need a Mac with Xcode, an iPhone with Developer Mode on, a cable, and an Apple ID signed in to Xcode.

```sh
export OSTREL_TEAM_ID=<your Apple development team id>
export OSTREL_DEVICE=<your iPhone id from: xcrun devicectl list devices>

# Sandboxed packages only
OSTREL_NO_JVM=1 scripts/ios-install.sh
```

Your team id stays on your machine and is never committed. Installing over an existing build keeps its data, because it is the same app signed by the same identity.

Android extension support needs a Java runtime for iOS, which is **not included in this repository**. The scripts that build it from source, with pinned and reproducible inputs, are in `jvm-server/runtime`. When you have built it, point the install script at it with `OSTREL_JVM_RUNTIME_FRAMEWORK`, `OSTREL_JVM_JNI_INCLUDE`, `OSTREL_JVM_SERVER_JAR` and `OSTREL_JVM_LOGGING_SHIM_JAR`. The script refuses to install a build that is missing any of them unless you opt out with `OSTREL_NO_JVM=1`.

## Architecture

```mermaid
flowchart TD
  UI["UI (React, Capacitor)"] --> Core["Core (platform-free)"]
  Core --> Ports["Ports: Http, Db, Files, Secrets, Clock, Jvm"]
  Ports --> iOS["iOS adapters"]
  Ports --> And["Android adapters"]
  iOS --> DB["Encrypted database (SQLCipher)"]
  And --> DB
  iOS --> KC["Keychain"]
  And --> KS["Android Keystore"]
  iOS --> Net["Network layer (Swift, private addresses blocked)"]
  And --> ANet["Network layer (OkHttp, private addresses blocked at connect time)"]
  iOS --> JS["Sandbox worker (QuickJS)"]
  And --> JS
  iOS --> JVM["Java runtime host (Android extensions)"]
```

The core knows nothing about the platform. It talks to the outside world only through a few small ports, so the same core and screens run on both iOS and Android; only the native adapters differ.

## Security and privacy

- **Source output is untrusted.** Anything a source returns is validated before it reaches the database or the screen.
- **No private networks.** Requests to private, loopback and link-local addresses are always blocked. On Android the block happens at connect time, and the address that answered is checked again.
- **Encrypted library.** The database is encrypted with SQLCipher. The key lives in the iOS Keychain or the Android Keystore and is never passed through JavaScript.
- **Consent first.** Adding a repository needs an explicit notice and confirmation. Installs and any widening of permissions or domains need confirmation. Restoring a backup never installs a source or skips consent.
- **Signed packages.** Sandboxed packages are signed by the repository key and hash-pinned.

## Known limitations

- **Android:** Android extensions are not available. Library updates run when you open the app (there is no background job yet), and there is no share target yet. At most two sandbox workers and two source calls run at once.
- **iOS:** a build signed with a free Apple ID expires after 7 days and has to be refreshed.
- **Both:** only https on port 443 is allowed for sandboxed packages. The apps have been tested on a limited range of devices.

## Project layout

| Path | What is in it |
|---|---|
| `packages/core` | The platform-free core: library, reader state, downloads, updates, ports |
| `packages/shared` | Shared types and schemas |
| `packages/ui` | The screens, theme and shared components |
| `packages/source-sdk`, `source-runtime`, `source-cli` | The source package format, the sandbox, and a command line tool for authors |
| `packages/adapters-node` | Node adapters, used for tests and tooling |
| `apps/mobile` | The iOS app: the Capacitor app and the native iOS code (`ios/`) |
| `apps/android` | The Android app, separate from iOS: its own Capacitor app, version, changelog and the native Android code (`android/`) |
| `jvm-server` | The extension server patches and the Java runtime build scripts |

## Development

```sh
pnpm build
pnpm test
pnpm lint
pnpm typecheck
pnpm guard
```

`pnpm guard` fails the build on bundled sources, repository addresses and hard-coded trusted keys. Test data may only use the reserved domain `example.invalid`.

Releases: iOS and Android have separate versions. The iOS version is `x.y.z` in the root `package.json` and a `v<version>` tag builds the iOS release; the Android version is in `apps/android/package.json` and an `android-v<version>` tag builds the Android release. Each prepares a draft for the maintainer to review and publish. The changelogs are [CHANGELOG.md](CHANGELOG.md) (iOS) and [CHANGELOG-android.md](CHANGELOG-android.md) (Android).

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) first. In short: every change starts with a failing test, pull requests that add a source, a source or site name, or a repository address are closed without review, and commits follow `type(scope): summary`.

## Legal

Ostrel is a neutral reader and is provided as is. It is not legal advice and nothing here is a promise about what any source offers. You are responsible for the sources you add and for following the law where you live.

## License

Ostrel is released under the [Apache License 2.0](LICENSE). Parts of the Android extension compatibility layer are adapted from an Apache-2.0 licensed app (see `apps/android/NOTICE`). Bundled fonts are under the SIL Open Font License (`packages/ui/src/theme/fonts/OFL.txt`). The extension server files are under MPL-2.0 and the Java runtime is OpenJDK under GPLv2 with the Classpath Exception; both are built separately and are not part of the Apache-2.0 code.
