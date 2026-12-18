/* ─── LITE VERSION AND TV MODE (shared) ───
   Two switches in the profile menu. The choices are kept in this browser only
   (localStorage), never in the account, so each device has its own. Until
   someone chooses, both are on for Android TVs and off everywhere else. The
   home page also offers both on a card, and asks before TV Mode goes off in
   the Android TV app (home.js).

   Lite Version: the same site without the effects that slow devices struggle
   to draw (<html class="lite">; the rules are at the end of home.css and
   stream.css).
   TV Mode: for a remote. Continue Watching has its buttons under the poster,
   and holding OK on any other poster adds it to My List (<html class="tv">;
   home.css and keynav.js). The Android TV app only shows its player cursor
   while it's on (PlayerCursor.kt asks isTVMode), and so do the Windows and
   Linux apps (app/desktop/player-remote.js).

   This loads in the <head>, before the stylesheet, so the classes are there
   from the first paint. */
const LITE_KEY = 'tflix_lite';   // '1' on, '0' off, missing = the default
const TV_KEY   = 'tflix_tv';     // same

// The Android app gives pages window.tflixCursor on TVs only (MainActivity.kt).
// Elsewhere, such as a TV's browser: Android without a touchscreen, or a Fire TV
// (its models are named AFT…). Some TVs claim a touchscreen they don't have.
const isAndroidTV = 'tflixCursor' in window || (/Android/.test(navigator.userAgent) &&
  (navigator.maxTouchPoints === 0 || /\bAFT/.test(navigator.userAgent)));

const isLite   = () => document.documentElement.classList.contains('lite');
const isTVMode = () => document.documentElement.classList.contains('tv');
const setLite   = on => saveSwitch('lite', LITE_KEY, on);
const setTVMode = on => saveSwitch('tv', TV_KEY, on);

function saveSwitch(name, key, on) {
  document.documentElement.classList.toggle(name, on);
  try { localStorage.setItem(key, on ? '1' : '0'); } catch {}
}

for (const [name, key] of [['lite', LITE_KEY], ['tv', TV_KEY]]) {
  let saved = null;
  try { saved = localStorage.getItem(key); } catch {}
  document.documentElement.classList.toggle(name, saved ? saved === '1' : isAndroidTV);
}
