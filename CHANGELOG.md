# Changelog

**Platforms:** every version below is an **iOS** build unless a line says `Android:`. Android is built from the same shared core
and screens and uses the **same version number**; lines are tagged `iOS:`, `Android:` or `all:`, and each platform keeps its own
build number (iOS: commit count set by the install script; Android: `versionCode`, also the commit count).

The app version is `x.y.z` in the root `package.json` (mirrored in `apps/mobile/package.json`; change both with
`pnpm tsx scripts/set-version.ts <x.y.z> "summary"`). While Ostrel is before 1.0: a new **minor** number for each
set of user-visible features, a new **patch** number for fixes only. The iOS build number is the commit count and is
set by `scripts/ios-install.sh`.








## 0.5.3 (2026-12-01) - Android extensions with long chapter lists load

- Android: first Android build, signed `.apk`, released separately from the iOS build (tag `android-v0.5.3`). It runs the same core and screens as iOS, with native Android code for the encrypted database (SQLCipher, key in the Android Keystore), the network layer (private addresses refused at connect time), storage, secrets, backup sharing and file picking. Sandboxed packages only: Android extensions are not available on Android yet. Needs Android 8 or newer.
- Android: new launcher icon (adaptive and themed) and launch screen from the locked split-o logo.

- Fix: a series of an Android extension that loads its chapter list a page at a time no longer fails with "something went wrong". These calls now get up to 400 requests and 120 seconds (the chapter list and page lists), instead of the 40 requests and 45 seconds made for the lightweight JavaScript sources. A runaway call is still stopped.
- Fix: opening a series of an Android extension no longer fails when its chapter list is long. The series details are now requested first and the chapter list after them, instead of both at once, so the quick details request is no longer stuck behind dozens of chapter pages and cut off at 45 seconds.
- Fix: the Retry button on a chapter page that failed to load now works in the paged reader. It was covered by an invisible tap area, so pressing it only showed or hid the controls.
- Fix: a chapter image that hangs no longer blocks the rest until the app is restarted. Every image fetch now has a 60 second limit, a cancelled Android extension image call gives its place back at once, and Retry starts a fresh fetch instead of rejoining a stuck one.
- Fix: the history rows and the series page show the real poster, not just the first letter of the title.
- Fix: the Categories page gives the name the room. Each category has only an eye and one actions button; rename, reorder and delete are in that menu. An empty page has its own New category button.
- New: a series that is already in your library can be put into one or several categories (the new Categories button on its page), and a category can be created right there.
- Fix: every bottom sheet (filters, categories and the others) closes when you drag its handle down, as the grab bar suggests.
- New: the Sources tab has a Languages filter to show only the languages you pick, with Select all and Unselect all buttons. It is remembered between launches.
- New: you can remove an installed source (the bin button on each source of the Sources tab). If series from it are in your library, it refuses and asks you to remove them first, with one button that takes all of them out of your library. Their downloaded chapters and reading history stay. A removed source can be installed again from its repository as a fresh install.
- Fix: the Updates page shows only unread chapters, newest first. A chapter that you read leaves the list.
- New: a Mark all as read button on a series page, and Mark previous as read when you select one chapter (it marks the older chapters read, not that one). Starting a series at chapter 20 does not mark chapters 1 to 19 read on its own.
- Fix: Android extensions keep working after the app has been in the background for a long time. iOS can drop the connection to the Java runtime while the app is suspended; the app now notices when you come back (or at the next call) and reconnects, instead of asking you to close and reopen Ostrel. Calls that were running when the connection dropped fail once. Needs the new extension server file that ships with this build.
- Diagnostics: when a site rejects an Android extension's request (HTTP 400 and up), the log now records the shape of the request (kind, size, counts), never an address or any text, to find out why a search fails with HTTP 400.

## 0.5.2 (2026-11-30) - Android extensions keep running when you leave the app

- Fix: Android extensions no longer stop working after you leave the app for more than 30 seconds. The Java runtime used to be shut down in the background and could not start again until Ostrel was closed and reopened ("restart needed"). It now stays alive, and a memory warning asks it to trim instead of stopping it.
- Fix: two failed starts of the Java runtime no longer lock out the third for a minute.
- Fix: when the runtime is truly lost, the message says "Close and reopen Ostrel to use Android extensions".

## 0.5.1 (2026-11-30) - Android extensions start again: the Java launcher is compiled into the build

- Fix: Android extensions work again in this build. Build 464 (0.5.0) was made without the Java launcher compiled in, so every Android source call failed with "The Java VM could not be created" and stopped after two tries. No code changed; the build was missing its JNI headers setting.

## 0.5.0 (2026-11-30) - Images recover after a bad connection; Android extensions screens

- Fix: images that failed on a bad connection now load again. Retry no longer reuses an aborted request, covers reload when the connection returns, and the native network layer no longer lets stuck name lookups block every other request.
- New: Settings > Advanced > Android extensions (runtime status, memory limit, strict mode, contacted sites).
- New: a screen for a library that cannot be opened on this phone, with Start fresh after a confirmation.
- New: a "Verifying the site" line while a source's site check is being solved, and the call clock pauses during the check.

## 0.4.1 (2026-11-29) - first phone fixes for Android extensions

- iOS: Android extension repositories accept the usual address spellings (the branch directory, `repo.json`, `index.json`, `index.min.json`), and failures to add a repository or to install read as a plain message instead of "Something went wrong".
- iOS: Android extensions can start on the phone: the Java runtime is now wired into the app, starts on demand for installs and source calls, uses folders without spaces in their names, and says why when it cannot start.
- iOS: images for Android extensions can come through the extension itself (so extensions that rearrange images work), and large network answers are handed over as files.
- iOS: the page no longer zooms in when a text field is focused (fields are 16 px), text-size inflation is off, and the filter sheet no longer shows a scroll bar.
- iOS: strict mode for Android extensions, per-extension approved hosts, a list of contacted hosts and a memory limit for the Java runtime (the settings screen for these comes next).
- iOS: the About screen shows the build information (version, build number, commit, build date and type, device, and the Android extension runtime state) with a button that copies it for bug reports; the same block heads the startup error screen.

## 0.4.0 (2026-11-29) - Android extensions

- iOS: Android extension packages can be added as a second kind of source, next to the JavaScript sources. Add an "Android extensions" repository, review the signer, APK hash and permissions on the install sheet, and install a package (all of the sources it contains come with it).
- iOS: Android extensions run in an on-device Java runtime (interpreter only, no server, nothing leaves the phone except the sources' own requests). The app starts it on demand and stops it under memory pressure.
- iOS: the extension's code is checked before it loads: the APK signature (scheme v1, v2 and v3, one signer) must verify, the signer must match the repository, a signer change is a hard stop, and nothing updates by itself.
- iOS: all network traffic of an Android extension goes through the app's own network layer (public hosts on 443 and 80, private addresses blocked), with a log of the hosts each extension contacts and an optional strict mode that allows only each extension's own site plus hosts you approve.
- iOS: sources behind a bot-protection challenge can be solved in a built-in web view; the clearance cookie is kept for that source.
- iOS: extension settings screens, specific error messages when adding a repository, and a JVM status and memory limit.
- iOS: Android extensions are not sandboxed like JavaScript sources: a second consent notice says so, and the build is for sideloading only.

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
