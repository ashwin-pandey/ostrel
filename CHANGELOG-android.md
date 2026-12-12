# Changelog (Android)

This is the changelog of the **Android** app. It has its own version, `x.y.z` in `apps/android/package.json`, independent of
the iOS app (see [CHANGELOG.md](CHANGELOG.md)). While Ostrel is before 1.0: a new **minor** number for each set of user-visible
features, a new **patch** number for fixes only. The build number is the commit count (`versionCode`).

## Unreleased

- First Android build: a signed `.apk` with native Android code for the encrypted database (SQLCipher, key in the Android Keystore),
  the network layer with the private-address block, backup and share, and JavaScript sources.
- New launcher icon (adaptive and themed) and launch screen from the locked split-o logo.
- Android extensions run inside the app: install from a repository, browse, search, filter, read, download and change a source's
  settings. A series' and chapter's own extension data is remembered between calls.
- Pages that ask for a browser check (Cloudflare) are passed in a hidden browser limited to the site and the check provider.
- The About screen says "Android version"; up to four sources are called at once.
