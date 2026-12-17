/* ─── LITE VERSION (shared) ───
   The same site without the effects that slow devices struggle to draw. The
   switch is in the profile menu. The choice is kept in this browser only
   (localStorage), never in the account, so each device has its own.
   Until someone chooses, it's on for Android TVs and off everywhere else.

   This loads in the <head>, before the stylesheet, so <html class="lite"> is
   there from the first paint. The rules are at the end of home.css and
   stream.css. */
const LITE_KEY = 'tflix_lite';   // '1' on, '0' off, missing = the default

// The Android app gives pages window.tflixCursor on TVs only (MainActivity.kt).
// Elsewhere, such as a TV's browser: Android without a touchscreen, or a Fire TV
// (its models are named AFT…). Some TVs claim a touchscreen they don't have.
const isAndroidTV = 'tflixCursor' in window || (/Android/.test(navigator.userAgent) &&
  (navigator.maxTouchPoints === 0 || /\bAFT/.test(navigator.userAgent)));

const isLite = () => document.documentElement.classList.contains('lite');

function setLite(on) {
  document.documentElement.classList.toggle('lite', on);
  try { localStorage.setItem(LITE_KEY, on ? '1' : '0'); } catch {}
}

(() => {
  let saved = null;
  try { saved = localStorage.getItem(LITE_KEY); } catch {}
  document.documentElement.classList.toggle('lite', saved ? saved === '1' : isAndroidTV);
})();
