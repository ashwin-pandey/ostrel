# Changelog

**Platforms:** every version below is an **iOS** build (the only platform so far). Android (Phase 5) is built from the same
shared core and screens, so it will use the **same version number**; entries are tagged `iOS:`, `Android:` or
`all:` once a second platform exists, and each platform keeps its own build number (iOS: commit count; Android:
`versionCode`).

The app version is `x.y.z` in the root `package.json` (mirrored in `apps/mobile/package.json`; change both with
`pnpm tsx scripts/set-version.ts <x.y.z> "summary"`). While Ostrel is before 1.0: a new **minor** number for each
set of user-visible features, a new **patch** number for fixes only. The iOS build number is the commit count and is
set by `scripts/ios-install.sh`.


## 0.3.0 (2026-11-29) - offline and updates

- iOS: download chapters for offline reading (queue, Wi-Fi only, pause and resume, storage cap, recovery after the app is killed or the disk fills).
- iOS: local-first reading: downloaded chapters open without a network; delete one, a series or all downloads.
- iOS: library updates when the app opens or on request, an Updates feed of new chapters, and a Data and storage screen with caps and cleanup.
- iOS: the app starts the download queue with the real network state; downloads and the image cache are left out of device backups.
- iOS: a full disk now fails a download cleanly instead of leaving a short file.

## 0.2.0 (2026-11-29) - reading prototype

- Real core on the phone: repositories, signed sources, browse, search, series, chapters, reader.
- Reader: four reading modes with a default for all series (or one series on its own), page numbers, keep awake.
- Chapter sorting, pull-to-refresh, repository refresh and removal, update approval when a source asks for more access.
- Key-changed repositories block their sources; widening updates need explicit approval.
- Sandbox limit lowered to 32 MiB per call; stops runaway sources on the device (checked on a real iPhone).
- Install status, expiry reminder, share, file picker and open-link support for sideloaded builds.
- The logo rust colour scheme and the Ostrel app icon; fixed top and tab bars; sheets above the tab bar.
- Error log on the device (`diagnostics/errors.log`) for bug reports.

## 0.1.0 (2026-11-28) - shell

- First installable build: app shell, database, files, Keychain, network and sandbox adapters, source management screens.
