# TFLIX Android (Phone + Android TV)

A native Android app that wraps the live TFLIX website in a WebView — the Android
counterpart of the Windows desktop app. One APK works on **phones, tablets, and
Android TV** (it registers both the regular and the Leanback TV launcher).

The app loads the deployed site (<https://tflix.stream>) directly, so it's
**always up to date** — new stream servers, fixed embeds, and any other site change
appear instantly, with no app update needed.

Its job is to **block all pop-ups and ad redirects** that the third-party stream embeds
try to open:

- every `window.open` / `target="_blank"` is denied → no popunder ad ever opens
  (except links to `github.com/TomasTNunes/tflix`, which open in the system browser;
  release downloads from the site's **Get Apps** menu are saved to Downloads by the
  system Download Manager instead — tap the finished notification to install/update; on
  Android TV the installer opens by itself once the download finishes)
- the top frame is pinned to TFLIX's domains (`tflix.stream`, `nunesnetwork.com` and their
  subdomains, HTTPS only) → ad scripts can't hijack the page
- the stream `<iframe>`s still navigate freely (blocking them breaks the embeds)
- requests to known ad networks come back empty → their in-player ads have nothing to show.
  The list lives on the site, see [Ad blocking lists](#ad-blocking-lists)
- inside the embeds, scripts only run from the embed's own domain and a short list of player
  libraries, so ad scripts are stopped even on domains nobody has listed; video and subtitles
  are data, so they load from anywhere (`assets/embed-guard.js`)
- ad scripts and invisible ad links can't swallow taps on the players (`assets/embed-guard.js`)
- with the site's Lite Version on, the players' transitions are off too, so slow devices drop fewer frames (`assets/embed-guard.js`)

It also presents a plain-Chrome User-Agent (the WebView default carries `; wv` /
`Version/4.0` tokens some embed hosts reject) and supports fullscreen video.

## Install (sideload)

1. Download `tflix-android.<version>.apk` from **Get Apps** in the site's profile menu, or from
   the [latest release](https://github.com/TomasTNunes/tflix/releases/latest).
2. **Phone/tablet**: open the APK and allow "install unknown apps" when prompted.
3. **Android TV**: install via a file manager or file-sharing app (e.g. *Send files to TV*,
   *X-plore*, *LocalSend*)
   or with adb: `adb install tflix-android.<version>.apk`.

> **Google Play Protect blocked the install?** TFLIX isn't from the Play Store, so Play Protect
> may warn about it or block it. Select **More details** (or **More info**) and choose
> **Install anyway**. The same applies when updating.

## Update

The app tells you when an update is out: a pop-up when it opens (with **Don't show again for this
update**; it closes itself after 20 seconds) and a yellow dot on the profile icon until you update.

Tap **Update** — in that pop-up, or on the Android card in **Get Apps** (profile menu). The APK
downloads with Android's Download Manager, no browser needed:

- **Phone/tablet**: tap the finished download notification to install it over the old version.
  The first time, Android asks you to allow installs from Download Manager (or your Files app) —
  allow it, come back and tap **Update** again.
- **Android TV**: the installer opens by itself when the download finishes (if TFLIX is still
  open). The first time, Android asks you to allow TFLIX to install apps — allow it, come
  back and tap **Update** again.

If Google Play Protect warns about or blocks the update, select **More details** (or **More info**)
and choose **Install anyway**.

It installs over the old version, **no need to uninstall first**. You can also download the newest
`tflix-android.<version>.apk` from the
[latest release](https://github.com/TomasTNunes/tflix/releases/latest) and install it the same
way as the first time (with adb: `adb install -r tflix-android.<version>.apk`).

> **Updating from 1.1.0:** that version can't download in the app — **Update** opens your
> browser instead (on a TV without one, install the new APK with a file manager or adb).
> From then on, updates download in the app.

> **Updating from 1.0.0:** TFLIX moved to `tflix.stream`, and version 1.1.0 is the first to use
> the new address — older versions can't open it. After updating you may need to sign in again;
> a My List saved to your account comes right back.

## Build

Requirements: JDK 17+, Android SDK (platform 35 / build-tools 35.x). Point the build
at your SDK with `local.properties` (`sdk.dir=...`) or the `ANDROID_HOME` env var.

**Windows (PowerShell):**

```powershell
cd app/android
.\gradlew.bat assembleRelease   # → tflix-android.<version>.apk (debug-signed — see note)
.\gradlew.bat assembleDebug     # → tflix-android.debug.<version>.apk
```

**Linux / macOS:**

```bash
cd app/android
chmod +x gradlew                # first time only
./gradlew assembleRelease       # → tflix-android.<version>.apk (debug-signed — see note)
./gradlew assembleDebug         # → tflix-android.debug.<version>.apk
```

The APK lands in `app/build/outputs/apk/<variant>/`.

To change the app version, edit `versionCode` and `versionName` in
`app/build.gradle.kts` (`defaultConfig`) — bump both on every release.

> The release build is **debug-signed** so it can be sideloaded directly. Before any
> Play Store upload, replace the `signingConfig` in `app/build.gradle.kts` with a real
> release keystore.

## Ad blocking lists

[`assets/app-lists.json`](../../assets/app-lists.json) on the site holds two lists, so they can
change without an app update:

- `adHosts`: requests to these hosts, and anything under them, come back empty. Check what a host
  serves before adding it: the embeds' video comes from equally odd-looking domains, and blocking
  one of those stops playback.
- `scriptLibraries`: where the embeds may load scripts from, besides their own domain. Every other
  outside script is blocked, so if a server stops playing because of a blocked script, add its
  source here, as a plain `https://` address.

To change them, edit the file and run the Deploy Website workflow. Apps check at launch, and when
a movie starts or the app comes back if their last check was over 6 hours ago. A file with any
invalid entry is ignored whole, so a typo can't break the apps, and a new `scriptLibraries` list
applies from the next page.

Copy the file to `app/android/app/src/main/assets/app-lists.json` when you release a new version,
so new installs start from the current lists.

## Android TV notes

- The app appears in the TV launcher (Leanback intent + banner) and installs without
  touch hardware (`touchscreen required=false`).
- D-pad navigation quality depends on the **website's** focus handling — improving
  remote/focus navigation is web-side work on the site itself, not app work.
- The site's key navigation can't reach the players' own buttons, because they're in iframes, so
  on the player the app takes over the remote, while the site's **TV Mode** is on (profile menu; on
  by default on TVs). It starts when a stream page opens; otherwise press **OK** on the highlighted
  player or on a server. **Back** closes a menu the remote opened in the player, then leaves
  fullscreen, then the player.
  - With nothing on screen, **OK** pauses and plays, **left** goes back 15 seconds and **right**
    forward 30 (held, they add up and jump once), and **up** or **down** brings up the player's controls.
  - Then the **arrows** go from button to button and **OK** presses the one with the ring. On the
    time bar, left and right skip. A menu that opens gets the ring, and **Back** closes it (with
    its own close button, else the button that opened it, else Escape), even one with no close
    button.
  - **Holding OK** changes to a cursor, for anything the buttons don't reach, and back. The cursor
    also comes on by itself where no buttons are found.
  - On a slider in a player's menu (subtitle position, for example), left and right move it.
  - No player is mapped: `player-buttons.js` looks for what's clickable and visible on each press.
  - Play/pause, fast-forward and rewind keys work directly, if the remote has them.
- **Back** does what Esc does in a browser: it closes an open menu or dialog, and in a movie or
  show card it goes from the cast or similar titles to **Play** first, then closes the card. From
  search results it returns to home. The site decides this (`__tflixBack` in its pages); when
  there's nothing to close, Back goes through the page history and then leaves the app.
- The TV features (the remote on the player, the installer opening by itself) turn on when the device reports
  the TV UI mode, declares Leanback, or is a Fire TV (`amazon.hardware.fire_tv`), since Fire TV
  sticks don't reliably report the TV mode.

## Project layout

| File | Purpose |
|------|---------|
| `app/src/main/java/.../MainActivity.kt` | The whole app — WebView, pop-up/ad blocking, fullscreen video, back handling |
| `app/src/main/java/.../PlayerCursor.kt` | Android TV: the remote on the player — when it's there, and the cursor |
| `app/src/main/java/.../PlayerButtons.kt` | Android TV: the arrows between the player's own buttons, the ring, and skipping |
| `app/src/main/assets/player-buttons.js` | The half of that inside the stream embeds: finds the buttons and controls the video. The Windows and Linux apps use it too (`app/desktop/player-remote.js`) |
| `app/src/main/assets/version-label.js` | The small version label (lower-left, at the bottom of the page) — the site's Get Apps menu reads it to offer updates |
| `app/src/main/assets/embed-guard.js` | Runs inside the stream embeds before their scripts — blocks outside scripts except the player libraries it lists, stops ad scripts and invisible ad links swallowing taps, and turns off the players' transitions when Lite Version is on |
| `app/src/main/java/.../AppLists.kt` | Keeps the ad blocking lists up to date from the site |
| `app/src/main/assets/history-restore.js` | Back from the player returns to the home page as you left it (open poster, season/episode, search, scroll): the WebView has no back/forward cache, so this rebuilds it, like the desktop app's preload |
| `app/src/main/assets/app-lists.json` | The lists the app starts with, until it has downloaded the site's copy |
| `../../assets/offline.html` | Shown instead of the WebView's error screen when the site doesn't load (no internet); Try again, or reloads by itself once back online. Shared with the desktop app; the build copies it into the APK's assets |
| `app/src/main/AndroidManifest.xml` | Phone + TV (Leanback) launcher entries, TV feature flags |
| `app/src/main/res/` | Launcher icons, TV banner, dark theme |
