/* ───────────────────────────────────────────────────────────────
   TFLIX Android — Back to the poster you came from

   In a browser, Back from the player returns to the home page as you left
   it, with the poster still open and the page scrolled where it was: the
   back/forward cache keeps the page alive. Android's WebView reloads it
   instead, so that state is lost and Back lands at the top of home.

   This rebuilds it, the same way as the desktop app (whose Electron has no
   back/forward cache either; app/desktop/preload-main.js, HISTORY_INJECT):
   on Watch it saves the open poster, the season/episode, the scroll
   position and the search, and on the home page Back reloads it reopens
   the poster and scrolls back into place. It uses the site's own globals
   (currentModalItem, openModal, mediaOf, updateEpisodes, doSearch).

   On a TV remote it also puts the key navigation back: Play highlighted,
   and closing the poster returns to the card it was opened from (a
   Continue Watching card, which skips the poster, is highlighted itself).

   MainActivity runs this in the top frame of TFLIX pages after they load.
   Android can report one page as loaded more than once, hence the guard.
   ─────────────────────────────────────────────────────────────── */
(function () {
  if (window.__tflixHistoryRestore) return;
  window.__tflixHistoryRestore = true;

  var KEY = 'tflix_return';
  var onStream = /^\/stream(\/|$)/.test(location.pathname);

  if (onStream) {
    // Logo = fresh home: discard any saved poster/scroll so it won't reopen.
    document.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('#logo')) {
        try { sessionStorage.removeItem(KEY); } catch (err) {}
      }
    }, true);
    return;
  }

  // The card (or the billboard's Play) that opened the poster, so a remote can
  // land back on it: the site's key navigation returns there when the poster
  // closes, but only remembers it in memory, which the reload loses. Cards
  // inside the poster (similar titles) don't count: closing returns to the first.
  var opener = null;

  function describe(el) {
    if (!el) return null;
    if (el.classList.contains('hero-play')) return { hero: true };
    var card = el.closest('.card');
    if (!card || !card.dataset.key) return null;
    var row = card.closest('.row');
    return { key: card.dataset.key, row: row ? [].indexOf.call(document.querySelectorAll('.row'), row) : -1 };
  }

  function findOpener(o) {
    if (!o) return null;
    if (o.hero) return document.querySelector('.hero-slide.active .hero-play');
    var row = o.row >= 0 ? document.querySelectorAll('.row')[o.row] : null;
    var match = function (c) { return c.dataset.key === o.key && !c.closest('#modal-backdrop'); };
    var inRow = row ? [].filter.call(row.querySelectorAll('.card'), match)[0] : null;
    return inRow || [].filter.call(document.querySelectorAll('.card'), match)[0] || null;
  }

  function save(state) {
    state.scrollY = window.scrollY;
    state.keynav = document.documentElement.classList.contains('keynav');
    try { sessionStorage.setItem(KEY, JSON.stringify(state)); } catch (err) {}
  }

  // Browse page: capture scroll + the open poster when Watch is pressed
  // (capture phase, so it runs before the page's handler navigates away). Also
  // remember whether the poster came from a search, plus the query + filter, so
  // the search results are rebuilt too, not just the home page. A Continue
  // Watching card goes straight to the player: then only the card and scroll.
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t.closest) return;
    var cardOrHero = t.closest('.card, .hero-play');
    if (cardOrHero && !cardOrHero.closest('#modal-backdrop')) opener = cardOrHero;

    var watchCard = t.closest('.card-watch');
    if (watchCard && !t.closest('.card-details, .card-remove, .card-add') && !watchCard.closest('#modal-backdrop')) {
      save({ opener: describe(watchCard) });
      return;
    }

    if (!t.closest('#modal-watch-btn')) return;
    try {
      var item = (typeof currentModalItem !== 'undefined') ? currentModalItem : null;
      if (!item) return;
      var ss = document.getElementById('season-select');
      var es = document.getElementById('episode-select');
      var input = document.getElementById('search');
      var results = document.getElementById('search-results-section');
      var isSearch = !!(results && results.classList.contains('visible'));
      var activeTab = document.querySelector('.filter-tab.active');
      save({
        item: item,
        opener: describe(opener),
        season: ss ? parseInt(ss.value || 1, 10) : 1,
        episode: es ? parseInt(es.value || 1, 10) : 1,
        search: (isSearch && input) ? input.value.trim() : null,
        filter: activeTab ? activeTab.dataset.filter : 'all'
      });
    } catch (err) {}
  }, true);

  // Remote: give the key navigation its place back. With the poster open, its
  // Play is highlighted and closing returns to the card; without one (Continue
  // Watching), the card itself is highlighted. Only when the remote was in use,
  // so touch and mouse never see a highlight. Rows fill in as they load.
  function restoreRemote(saved) {
    if (!saved.keynav) return;
    var tries = 0;
    (function attempt() {
      var card = findOpener(saved.opener);
      if (!card && saved.opener && ++tries < 20) { setTimeout(attempt, 250); return; }
      var posterOpen = !!document.querySelector('#modal-backdrop.open');
      if (saved.item && !posterOpen) return;          // closed in the meantime
      var root = document.documentElement;
      if (!root.classList.contains('keynav')) {
        // The site's key navigation starts on the first arrow key
        document.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, which: 40, bubbles: true, cancelable: true
        }));
      }
      if (!card || typeof window.__knavFocus !== 'function') return;
      window.__knavFocus(card);
      if (posterOpen && typeof window.__knavModalOpened === 'function') window.__knavModalOpened();
      // Starting key navigation scrolled to its first row: back to the card,
      // centred as the site centres a highlighted card
      else card.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
    })();
  }

  // If a back/forward cache ever does restore the page intact, drop the stale marker.
  window.addEventListener('pageshow', function (e) {
    if (e.persisted) { try { sessionStorage.removeItem(KEY); } catch (err) {} }
  });

  // Content (home rows or search grid) loads lazily, so the page may be too
  // short at first: keep nudging the scroll to the saved spot until reached or
  // timeout, then call back.
  function restoreScroll(targetY, done) {
    if (!targetY) { if (done) done(); return; }
    var deadline = Date.now() + 6000;
    (function step() {
      window.scrollTo(0, targetY);
      if (window.scrollY >= targetY - 2 || Date.now() >= deadline) { if (done) done(); return; }
      requestAnimationFrame(step);
    })();
  }

  // Reopen the poster. Resolves once it's fully open (and a TV show's season/
  // episode reselected), i.e. after openModal has locked the body's overflow.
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

  // With the poster open, settle the page underneath it. The open poster locks
  // the body's overflow (which clamps scrolling), so release it briefly, scroll
  // into place, then lock it again if the poster is still open.
  function settleScroll(saved, done) {
    var backdrop = document.getElementById('modal-backdrop');
    document.body.style.overflow = '';
    restoreScroll(saved.scrollY, function () {
      if (backdrop && backdrop.classList.contains('open')) document.body.style.overflow = 'hidden';
      if (done) done();
    });
  }

  function restore() {
    var saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch (err) {}
    try { sessionStorage.removeItem(KEY); } catch (err) {}
    if (!saved) return;

    // Continue Watching: no poster, just the scroll and the card
    if (!saved.item) {
      if (saved.opener) restoreScroll(saved.scrollY, function () { restoreRemote(saved); });
      return;
    }

    // Rebuild the background: home is already loading; a poster opened from a
    // search needs the query (and filter) replayed. Runs alongside the poster
    // opening, so the poster still appears at once.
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

    // Open the poster first; once it's open and the background is ready,
    // scroll the background into place behind it.
    reopenModal(saved).then(function () {
      bgReady.then(function () { settleScroll(saved, function () { restoreRemote(saved); }); });
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', restore);
  else restore();
})();
