/* ───────────────────────────────────────────────────────────────
   TFLIX Desktop — main-window preload

   Adds two desktop-only touches to the TFLIX site:
     • a small version label in the lower-left corner of browse pages
     • back-navigation state restore (Electron ships with bfcache off,
       so this rebuilds the open poster + scroll position on Back)

   And three inside the third-party stream embeds:
     • stops popunder ad scripts from swallowing clicks on the player
     • turns off the players' transitions while the site's Lite Version is on
     • TV Mode: the remote on the player's buttons (player-remote.js),
       whose ring and cursor are drawn on the TFLIX page

   Runs in the isolated world (contextIsolation: true): the DOM nodes
   and listeners created here can still talk to ipcRenderer directly.
   Runs in every frame (nodeIntegrationInSubFrames), sandboxed. The one
   thing it gives a page is the embeds' window.tflixCursor, which only
   sends the main process a string.
   ─────────────────────────────────────────────────────────────── */

const { contextBridge, ipcRenderer, webFrame } = require('electron');

/* ─── Keep player buttons clickable (embeds only) ───
   Popunder scripts catch every click on window/document in the capture phase,
   cancel it, and try to open their ad — only standing down once a window really
   opened. The app denies that window, so they never stand down and each click
   dies before it reaches the player: buttons do nothing, while sliders still
   drag because those run on pointerdown/mousedown (seen on Naafiri / vidfast).

   So, before any page script runs, cancelling a real click at that outermost
   capture stage is made a no-op. The ad's window.open is still denied in
   main.js, and the player's own handlers further in are untouched. */
if (window.top !== window.self) {
  contextBridge.executeInMainWorld({
    func: () => {
      ['preventDefault', 'stopPropagation', 'stopImmediatePropagation'].forEach((method) => {
        const original = Event.prototype[method];
        Event.prototype[method] = function () {
          const swallowingClick =
            this.isTrusted &&
            (this.type === 'click' || this.type === 'touchend') &&
            this.eventPhase === Event.CAPTURING_PHASE &&
            (this.currentTarget === window || this.currentTarget === document);
          if (!swallowingClick) return original.apply(this, arguments);
        };
      });
    },
  });

  /* ─── Lite Version: no transitions in the player (embeds only) ───
     For slow devices such as a Raspberry Pi; the Android app does the same
     (embed-guard.js). An embed can't see the page's setting, so every frame,
     nested ones included, asks the TFLIX page, which only answers when Lite
     is on (assets/stream.js). */
  contextBridge.executeInMainWorld({
    func: () => {
      window.addEventListener('message', function onLite(e) {
        if (e.source !== window.top || e.data?.tflixLite !== true) return;
        window.removeEventListener('message', onLite);
        const still = new CSSStyleSheet();
        still.replaceSync('*, *::before, *::after { transition: none !important; }');
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, still];
      });
      window.top.postMessage({ tflixAsk: 'lite' }, '*');
    },
  });

  /* ─── TV Mode: the remote on the player's own buttons (embeds only) ───
     player-remote.js's half inside the embed: the Android app's
     player-buttons.js, which finds the buttons and answers through
     window.tflixCursor, as it does there. Only the embeds get that name: on
     the TFLIX page itself the site would take this for the Android TV app.
     The main process only listens while the remote is on the player. */
  contextBridge.exposeInMainWorld('tflixCursor', {
    postMessage: (message) => ipcRenderer.send('tflix:player', String(message)),
  });
  let buttonsScript = '';
  try { buttonsScript = ipcRenderer.sendSync('tflix:player-buttons') || ''; } catch {}
  if (buttonsScript) webFrame.executeJavaScript(buttonsScript).catch(() => {});

  // The cursor brightens over anything clickable. Something covering most of
  // the player doesn't count: some players make the whole video clickable.
  const CLICKABLE = 'a[href],button,input,select,label,summary,[onclick],[role=button],' +
    '[role=link],[role=menuitem],[role=menuitemradio],[role=option],[role=slider],[role=tab]';
  let overClickable = false;
  const report = (clickable) => {
    if (clickable === overClickable) return;
    overClickable = clickable;
    ipcRenderer.send('tflix:player', clickable ? 'clickable' : 'plain');
  };
  const isClickable = (el) => {
    if (!el || !el.closest) return false;
    let target = el.closest(CLICKABLE);
    if (!target) {
      if (getComputedStyle(el).cursor !== 'pointer') return false;
      target = el;
    }
    const r = target.getBoundingClientRect();
    return r.width * r.height < window.innerWidth * window.innerHeight * 0.5;
  };
  window.addEventListener('mousemove', (e) => report(isClickable(e.target)), true);
  window.addEventListener('mouseout', (e) => { if (!e.relatedTarget) report(false); }, true);
}

/* ─── TV Mode: Enter belongs to the remote while it's on the player ───
   player-remote.js tells a short OK from a held one by its keyUp, which
   Chromium drops if the app stops the keyDown itself. So it lets the key
   through, and every frame, the page and the player alike, ignores it. */
let remoteHasEnter = false;
try { remoteHasEnter = !!ipcRenderer.sendSync('tflix:remote-keys'); } catch {}
ipcRenderer.on('tflix:remote-keys', (_e, on) => { remoteHasEnter = !!on; });
['keydown', 'keypress', 'keyup'].forEach((type) => {
  window.addEventListener(type, (e) => {
    if (!remoteHasEnter || e.key !== 'Enter' || !e.isTrusted) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
});

// Everything below is for the TFLIX site itself, not the embeds or ad frames.
if (window.top === window.self) {
  // App version. The preload is sandboxed (can't require package.json directly),
  // so ask the main process for it synchronously.
  let APP_VERSION = '';
  try { APP_VERSION = ipcRenderer.sendSync('tflix:get-version') || ''; } catch {}
  // Linux only: { kind: 'deb' | 'appimage' | 'flatpak', arch: 'x64' | 'arm64' }, carried
  // on the label as data-pkg / data-arch so the site's Update button offers
  // the same kind of file for the same CPU. Null on Windows.
  let APP_PACKAGE = null;
  try { APP_PACKAGE = ipcRenderer.sendSync('tflix:get-package') || null; } catch {}

  const VER_ID = 'tflix-version-label';

  // The stream/player route has its own (often fullscreen) UI — keep the
  // version label out of the way there. It only belongs on the browse pages.
  function onStreamPage() {
    return /^\/stream(\/|$)/.test(window.location.pathname);
  }

  /* ─── Version label (lower-left corner of the main page) ─── */
  function injectVersion() {
    if (onStreamPage()) return;
    if (!APP_VERSION) return;
    if (document.getElementById(VER_ID)) return;        // already injected
    if (!document.body) return;

    const label = document.createElement('div');
    label.id = VER_ID;
    label.textContent = 'v' + APP_VERSION;
    if (APP_PACKAGE) { label.dataset.pkg = APP_PACKAGE.kind; label.dataset.arch = APP_PACKAGE.arch; }

    Object.assign(label.style, {
      position: 'fixed',
      left: '14px',
      bottom: '12px',
      fontSize: '11px',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      letterSpacing: '0.3px',
      color: 'rgba(244,244,247,0.35)',
      pointerEvents: 'none',
      userSelect: 'none',
      zIndex: '2147483646',
      opacity: '0',                       // hidden until scrolled to the bottom
      transition: 'opacity .25s',
    });

    document.body.appendChild(label);

    const atBottom = () => {
      const scrolled = window.scrollY + window.innerHeight;
      return scrolled >= document.documentElement.scrollHeight - 2;
    };
    const isScrollable = () =>
      document.documentElement.scrollHeight > window.innerHeight + 2;
    const modalOpen = () => !!document.querySelector('#modal-backdrop.open');
    const searchOpen = () =>
      !!document.querySelector('#search-results-section.visible');

    // Until the page has finished loading its content, treat a non-scrollable
    // page as "still loading" rather than "everything fits" — otherwise the
    // label flashes on open while the home rows are still being fetched.
    let settled = false;

    const update = () => {
      const show =
        !modalOpen() &&                       // hidden over an open poster
        !searchOpen() &&                      // hidden over search results
        atBottom() &&                         // only at the very bottom
        (isScrollable() || settled);          // suppress "fits" case until loaded
      label.style.opacity = show ? '1' : '0';
    };

    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update, { passive: true });

    // Modal open/close and search show/hide only toggle CSS classes — no scroll
    // event — so watch the DOM to re-evaluate visibility.
    const mo = new MutationObserver(update);
    mo.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class', 'style'],
    });

    const settle = () => { settled = true; update(); };
    if (document.readyState === 'complete') setTimeout(settle, 1200);
    else window.addEventListener('load', () => setTimeout(settle, 1200));

    update();
  }

  /* ─── Back-navigation state restore (desktop app only) ───
     On the website the browser's bfcache restores the browse page (scroll
     position + open poster) when you press Back from the player. Electron
     ships with the bfcache disabled, so history.back() does a fresh reload
     and that state is lost.

     Rather than edit the shared site files, we inject a tiny classic <script>
     into the page's MAIN world. Running there (not the isolated preload world)
     lets it reuse the site's own globals — currentModalItem, openModal,
     mediaOf, updateEpisodes — to save state on "Watch" and rebuild it on the
     reload that Back triggers. The deployed website never gets this script, so
     its native bfcache behaviour is unchanged. */
  const HISTORY_INJECT = `
(function () {
  var KEY = 'tflix_return';
  var onStream = /^\\/stream(\\/|$)/.test(location.pathname);

  if (onStream) {
    // Logo = fresh home: discard any saved poster/scroll so it won't reopen.
    document.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('#logo')) {
        try { sessionStorage.removeItem(KEY); } catch (err) {}
      }
    }, true);
    return;
  }

  // Browse page: capture scroll + the open poster when the user hits Watch
  // (capture phase, so it runs before the page's handler navigates away). Also
  // remember whether the poster came from a search, plus the query + filter, so
  // we can rebuild the search results — not just the home page — on return.
  document.addEventListener('click', function (e) {
    if (!(e.target.closest && e.target.closest('#modal-watch-btn'))) return;
    try {
      var item = (typeof currentModalItem !== 'undefined') ? currentModalItem : null;
      if (!item) return;
      var ss = document.getElementById('season-select');
      var es = document.getElementById('episode-select');
      var input = document.getElementById('search');
      var results = document.getElementById('search-results-section');
      var isSearch = !!(results && results.classList.contains('visible'));
      var activeTab = document.querySelector('.filter-tab.active');
      sessionStorage.setItem(KEY, JSON.stringify({
        scrollY: window.scrollY,
        item: item,
        season: ss ? parseInt(ss.value || 1, 10) : 1,
        episode: es ? parseInt(es.value || 1, 10) : 1,
        search: (isSearch && input) ? input.value.trim() : null,
        filter: activeTab ? activeTab.dataset.filter : 'all'
      }));
    } catch (err) {}
  }, true);

  // If the bfcache ever does restore the page intact, drop the stale marker.
  window.addEventListener('pageshow', function (e) {
    if (e.persisted) { try { sessionStorage.removeItem(KEY); } catch (err) {} }
  });

  // Content (home rows or search grid) loads lazily, so the page may be too
  // short at first — keep nudging the scroll to the saved spot until reached or
  // timeout, then fire the callback.
  function restoreScroll(targetY, done) {
    if (!targetY) { if (done) done(); return; }
    var deadline = Date.now() + 6000;
    (function step() {
      window.scrollTo(0, targetY);
      if (window.scrollY >= targetY - 2 || Date.now() >= deadline) { if (done) done(); return; }
      requestAnimationFrame(step);
    })();
  }

  // Reopen the poster. Resolves once the modal is fully open (and TV season/
  // episode reselected), i.e. after openModal has locked body overflow.
  function reopenModal(saved) {
    if (typeof openModal !== 'function') return Promise.resolve();
    return Promise.resolve(openModal(saved.item)).then(function () {
      var type = (typeof mediaOf === 'function') ? mediaOf(saved.item) : saved.item.media_type;
      if (type !== 'tv') return;
      var ss = document.getElementById('season-select');
      if (ss && saved.season != null) {
        ss.value = saved.season;
        if (typeof updateEpisodes === 'function') {
          return Promise.resolve(updateEpisodes(saved.item.id)).then(function () {
            var e2 = document.getElementById('episode-select');
            if (e2 && saved.episode != null) e2.value = saved.episode;
          });
        }
      }
      var es = document.getElementById('episode-select');
      if (es && saved.episode != null) es.value = saved.episode;
    });
  }

  // With the poster already open, settle the page underneath it. The open modal
  // locks body overflow (which clamps scrolling), so we briefly release it,
  // scroll into place, then re-lock — giving the "scroll in the background"
  // feel. Only re-lock if the modal is still open (user may have closed it).
  function settleScroll(saved) {
    var backdrop = document.getElementById('modal-backdrop');
    document.body.style.overflow = '';
    restoreScroll(saved.scrollY, function () {
      if (backdrop && backdrop.classList.contains('open')) document.body.style.overflow = 'hidden';
    });
  }

  function restore() {
    var saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch (err) {}
    try { sessionStorage.removeItem(KEY); } catch (err) {}
    if (!saved || !saved.item) return;

    // Rebuild the background. Home is already loading; a poster opened from a
    // search needs the query (and filter) replayed. This runs concurrently with
    // the modal opening, so the poster still appears instantly.
    var bgReady;
    if (saved.search && typeof doSearch === 'function') {
      var input = document.getElementById('search');
      if (input) input.value = saved.search;
      var clearBtn = document.getElementById('search-clear');
      if (clearBtn) clearBtn.classList.add('visible');
      var filter = saved.filter || 'all';
      document.querySelectorAll('.filter-tab').forEach(function (t) {
        t.classList.toggle('active', t.dataset.filter === filter);
      });
      try { if (typeof currentFilter !== 'undefined') currentFilter = filter; } catch (err) {}
      bgReady = Promise.resolve(doSearch(saved.search));
    } else {
      bgReady = Promise.resolve();
    }

    // Open the poster first; once it's open and the background is ready, scroll
    // the background into place behind it.
    reopenModal(saved).then(function () {
      bgReady.then(function () { settleScroll(saved); });
    });
  }

  restore();
})();
`;

  function injectHistoryRestore() {
    if (document.getElementById('tflix-history-inject')) return;
    const root = document.documentElement;
    if (!root) return;
    const s = document.createElement('script');
    s.id = 'tflix-history-inject';
    s.textContent = HISTORY_INJECT;
    root.appendChild(s);   // classic script → runs in the page's main world
    s.remove();
  }

  /* ─── TV Mode: the remote's ring, cursor and hints (player-remote.js) ───
     In a popover, the one thing a page can show over a player in fullscreen
     (the top layer). Clicks and the mouse go straight through it. */
  const REMOTE_STYLE = `
    .ring { position: fixed; box-sizing: border-box; border: 3px solid #ff1f2d; border-radius: 8px; display: none; }
    .cursor { position: fixed; left: 0; top: 0; width: 0; height: 0; transition: opacity .4s; }
    .cursor svg { position: absolute; left: -2px; top: -2px; overflow: visible; transform-origin: 2px 2px;
      transition: transform .14s; filter: drop-shadow(0 2.5px 4px rgba(0,0,0,.6)); }
    .cursor path { fill: #8e0b13; stroke: rgba(255,255,255,.33); stroke-width: 1.2; stroke-linejoin: round; transition: fill .14s; }
    .cursor.clickable svg { transform: scale(1.12); }
    .cursor.clickable path { fill: #ff3b47; }
    .press { position: absolute; left: 0; top: 0; width: 36px; height: 36px; margin: -18px 0 0 -18px; border-radius: 50%;
      box-sizing: border-box; border: 2px solid #fff; opacity: 0; transform: scale(.17); }
    .press.on { animation: press .28s ease-out; }
    @keyframes press { from { opacity: .78; transform: scale(.17); } to { opacity: 0; transform: scale(1); } }
    .pill { position: fixed; transform: translate(-50%, -100%); white-space: nowrap; color: #fff;
      font: 15px/1.3 system-ui, -apple-system, 'Segoe UI', sans-serif; padding: 11px 22px; border-radius: 26px;
      background: rgba(21,21,27,.92); border: 1px solid rgba(255,255,255,.2); opacity: 0; transition: opacity .3s; }
    .pill.on { opacity: 1; transition: none; }`;
  // A teardrop with its tip at the pointing spot: a circle down-right of the
  // tip, joined to it by the two lines that touch the circle (as on Android)
  const DROP = (() => {
    const r = 12.5, c = 18, t = Math.acos(r / (c * Math.SQRT2)) * 180 / Math.PI;
    const at = (deg) => [c + r * Math.cos(deg * Math.PI / 180), c + r * Math.sin(deg * Math.PI / 180)].map(n => n.toFixed(2)).join(' ');
    return `M0 0 L${at(225 + t)} A${r} ${r} 0 1 1 ${at(225 - t)} Z`;
  })();
  let remote = null;   // the popover and its parts, once something was drawn
  let lastPresses = 0;

  function buildRemote() {
    const host = document.createElement('tflix-remote');
    host.setAttribute('popover', 'manual');
    host.style.cssText = 'position:fixed;inset:0;width:auto;height:auto;margin:0;padding:0;border:0;' +
      'background:transparent;overflow:visible;pointer-events:none';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>${REMOTE_STYLE}</style><div class="ring"></div>` +
      '<div class="cursor"><div class="press"></div><svg width="40" height="40" viewBox="-2 -2 40 40">' +
      `<path d="${DROP}"/></svg></div><div class="pill"></div>`;
    remote = {
      host,
      ring: root.querySelector('.ring'),
      cursor: root.querySelector('.cursor'),
      press: root.querySelector('.press'),
      pill: root.querySelector('.pill'),
    };
    // A player going fullscreen goes on top of the popover: put it back on top.
    document.addEventListener('fullscreenchange', () => {
      if (!remote.host.matches(':popover-open')) return;
      remote.host.hidePopover();
      remote.host.showPopover();
    });
    // The page scrolling moves the player under the ring
    window.addEventListener('scroll', () => {
      if (remote.host.matches(':popover-open')) ipcRenderer.send('tflix:remote-moved');
    }, { passive: true });
  }

  let putAway = 0;
  ipcRenderer.on('tflix:remote-draw', (_e, { ring, cursor, pill }) => {
    const empty = !ring && !cursor && !pill;
    if (!remote && empty) return;
    if (!remote) buildRemote();
    const { host } = remote;
    if (!host.isConnected) document.documentElement.appendChild(host);
    if (!host.matches(':popover-open')) { try { host.showPopover(); } catch {} }
    // Nothing left to show: once the hint has faded, the popover goes too
    clearTimeout(putAway);
    if (empty) putAway = setTimeout(() => { try { host.hidePopover(); } catch {} }, 400);

    if (ring) {
      // Whole, even around a button at the very edge of the screen
      const left = Math.max(ring[0], 0), top = Math.max(ring[1], 0);
      const right = Math.min(ring[2], innerWidth), bottom = Math.min(ring[3], innerHeight);
      Object.assign(remote.ring.style, {
        display: 'block', left: left + 'px', top: top + 'px',
        width: Math.max(right - left, 0) + 'px', height: Math.max(bottom - top, 0) + 'px',
      });
    } else {
      remote.ring.style.display = 'none';
    }

    remote.cursor.style.display = cursor ? 'block' : 'none';
    if (cursor) {
      remote.cursor.style.transform = `translate(${cursor.x}px, ${cursor.y}px)`;
      remote.cursor.style.opacity = cursor.faded ? '0' : '1';
      remote.cursor.classList.toggle('clickable', cursor.clickable);
      if (cursor.presses !== lastPresses) {
        lastPresses = cursor.presses;
        remote.press.classList.remove('on');
        void remote.press.offsetWidth;   // starts the animation again
        remote.press.classList.add('on');
      }
    }

    // A hint fades out with its text still on it
    remote.pill.classList.toggle('on', !!pill);
    if (pill) {
      remote.pill.textContent = pill.text;
      remote.pill.style.left = pill.x + 'px';
      remote.pill.style.top = pill.y + 'px';
    }
  });

  function injectAll() {
    injectVersion();
    injectHistoryRestore();
  }

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', injectAll);
  } else {
    injectAll();
  }
}
