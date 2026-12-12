# Installing Ostrel on an iPhone (sideloading)

For the person who owns the phone. Ostrel is not in the App Store: you build it yourself and install it with your own free Apple ID. This guide says what that costs you (a refresh every 7 days), what the app tells you about it, and what to do when it stops opening.

Related: the README (building from source, and installing an unsigned release `.ipa` with a sideloading tool of your own).

## What a free Apple ID gives you

- An install lasts **7 days**. The app is signed with a provisioning profile created when you install it; the profile expires 7 days later and iOS then refuses to open the app. The app does not delete anything when this happens: your library and history stay on the phone, but you cannot open Ostrel until it is installed again.
- A free account has other limits (a small number of apps at once, a limited number of new app ids per week, no background modes). Those limits have **not been tested**, so treat the exact numbers as unknown and check them in Xcode if you hit an error.
- The signing identity (your Apple ID and team) is only used by Xcode on your Mac. The app never shows or stores your Apple ID, team id or bundle id.

## Installing a release instead

A release `.ipa` is unsigned. The project is set up for SideStore: set it up once on your iPhone (it needs a computer for that step, then refreshes apps on the phone itself), add the `source.json` link from the latest release as a source, and install Ostrel from it. Any other tool that signs with your own Apple ID also works with the `.ipa`. Everything below about the 7-day limit, the banner, backups and refreshing applies the same way, except that you refresh with that tool instead of the install script.

If you change Apple ID or tool, the key that protects your library may no longer be reachable from the new install, and Ostrel will say so and offer to start fresh. Back up before you switch.

## First install

You need a Mac with Xcode, the phone, a cable, and the phone set up for development (Developer Mode on, unlocked and trusted).

1. In Xcode, sign in under Settings > Accounts with the Apple ID you want to use. Note your **team id** shown there.
2. Find the phone's id: `xcrun devicectl list devices`.
3. From the repository root run:

   `OSTREL_TEAM_ID=<your team id> OSTREL_DEVICE=<the phone's id> OSTREL_NO_JVM=1 scripts/ios-install.sh`

   `OSTREL_NO_JVM=1` builds the app without Android extension support. To include it, set the four `OSTREL_JVM_*` build settings instead (see the README); the script refuses to install a build that is missing them unless you opt out. The script builds the web part, builds and signs the app with your team, installs it and opens it. Neither it nor the app stores an Apple password; the team id is never committed.
4. If iOS says the developer is not trusted, open Settings > General > VPN and Device Management on the phone, choose your Apple ID and trust it, then open Ostrel again.

## The expiry banner and the reminder

On a sideloaded build the app knows when its profile expires and tells everyone who uses the phone, not only you:

| What you see | What it means |
|---|---|
| Nothing | More than 48 hours left. |
| Banner: soon | Less than **48 hours** left. Refresh the install (below). |
| Banner: critical | Less than **12 hours** left. Refresh now; after the expiry the app will not open. |
| A notification, "Ostrel stops opening soon" | Sent **24 hours before** the expiry, once. The first time the app has something to remind you about it asks permission to send notifications. If you say no, the banner still appears. |

The notification and banner say dates only. They are rebuilt every time the app opens, so installing a newer profile moves them automatically.

A build that was not sideloaded (the simulator, a test build) has no profile: there is no banner and no reminder.

## Refreshing before the 7 days are up

Run the same install command again with the phone connected (with the same `OSTREL_NO_JVM=1` or `OSTREL_JVM_*` settings as the first time):

`OSTREL_TEAM_ID=<your team id> OSTREL_DEVICE=<the phone's id> OSTREL_NO_JVM=1 scripts/ios-install.sh`

Installing over the existing app keeps its data, because it is the same app signed by the same identity. Afterwards the countdown starts again at 7 days.

### Refreshing with SideStore

If you installed from a release with SideStore (README, Set up SideStore once), SideStore refreshes Ostrel on the phone, normally in the background when the phone is on Wi-Fi and LocalDevVPN is connected. You can also refresh by hand: open SideStore, My Apps, tap the countdown under Ostrel. Do this when the Ostrel banner says soon, not after the app has stopped opening. Refreshing keeps the app's data, because it is the same app signed by the same Apple ID.

SideStore can fail quietly (VPN switched off, an expired pairing file, an Apple ID session that needs signing in again). The Ostrel banner and the 24-hour notification are your safety net, so treat them as the real alarm. The app cannot refresh itself.

**Moving from the Xcode install to SideStore.** SideStore may give the app a different bundle id from the one the script used, so iOS can treat it as a new app and the library key may not carry over. Make a backup first (below), install through SideStore, then restore. Keep using one method afterwards.

There is no scripted automatic refresh for the Xcode route: run the install command above when the countdown is low. Whether SideStore keeps your data when it replaces an install made by another tool was **not tested**; keep a backup (below) before trying.

## If the app stops opening

1. Connect the phone and run the install command above. This is the normal fix.
2. If you changed Apple ID or team since the last install, iOS treats the new build as a different app and may remove the old one with its data. **The app cannot detect this.** This is why you should keep a backup.
3. If the install fails with a signing error, open the project in Xcode once with the same account and let it repair the signing, then run the script again.

## Why keep a backup

An expired or replaced install is the one situation where data can be lost without a warning inside the app. A backup is a small file with your repository list, categories, library and history; it contains no passwords, cookies, source code or downloaded chapters.

- Make one: **More > Backup > Create backup**, then save the file with the share sheet (to Files, or send it to yourself). The Install status page also has a **Back up library now** button.
- Restore it on a fresh install: **More > Backup > Restore backup**, then choose the file. Restoring brings back your categories and shows the list of repositories you had. It never adds a repository or installs a source for you: you add each repository again and accept the notice, so consent is never skipped. Restoring the library and history comes in a later version.

## Seeing the install details yourself

The detailed install page (dates, the countdown, how the expiry was found) is hidden so that nobody else using the phone sees it. To show it: **More > Advanced**, turn on the owner switch, then open Install status. It shows dates and the countdown only, and the backup button. The banner and the reminder do not depend on this switch.

## Not covered here

Android, the App Store, TestFlight and paid developer accounts. A paid account lasts a year instead of 7 days and the same scripts work with its team id, but that has not been tried.
