/* ─── TV / D-PAD NAVIGATION ───
   Drives the whole page with arrow keys + Enter, which is exactly what an
   Android TV remote sends. Activates on the first arrow-key press and
   deactivates on any mouse/touch input, so mouse and touch users are
   completely unaffected (and it doubles as desktop keyboard navigation).

   Model: the page is a vertical list of sections (header → hero → rows;
   or header → filter tabs → result grid). Up/Down moves between sections,
   Left/Right within one, Enter activates. A row always starts from its first
   card, and goes back to it when left; the header and the hero remember their
   last position. The modal and the server dropdown trap focus while open.

   TV Mode (lite.js) changes two things: ↓ on a Continue Watching card first
   goes to the buttons under it, and holding Enter on any other card adds it
   to My List instead of opening it. */
(function () {
  let active = false;
  let cur = null;        // element the engine currently points at
  let place = null;      // { row, index } of the card it's on, in case that card goes away
  let lastCard = null;   // card that opened the modal (refocused on close)
  let lastMove = 0;      // when the last arrow key moved it
  let keyDown = null;    // arrow key not released yet
  const HOLD_MS = 600;   // how long Enter is held on a card to add it to My List
  let okHold = null;     // { card, timer } while Enter is down on one; card is null once added
  const mem = new Map(); // section key -> last item index

  const vis = el => !!(el && el.getClientRects().length);

  /* Scrolling that follows the highlight. The browser's own smooth scroll starts
     over from a standstill on every key press, so with a key held down the row
     stood still while the highlight ran off the screen. This one carries its
     speed over to each new target (a critically damped spring). */
  const STIFFNESS = 14;         // per second; settles in about a third of a second
  const page = document.scrollingElement;
  const glides = new Map();     // scroller -> { left, top }, each { at, to, speed }
  let glideTime = 0;

  function glide(sc, to) {
    if (!glides.size) { glideTime = 0; requestAnimationFrame(glideStep); }
    const g = glides.get(sc) || {};
    for (const side in to) {
      const max = side === 'left' ? sc.scrollWidth - sc.clientWidth : sc.scrollHeight - sc.clientHeight;
      g[side] = g[side] || { at: side === 'left' ? sc.scrollLeft : sc.scrollTop, speed: 0 };
      g[side].to = Math.max(0, Math.min(to[side], max));
    }
    glides.set(sc, g);
  }
  function glideStep(now) {
    const dt = glideTime ? Math.min((now - glideTime) / 1000, 0.1) : 1 / 60;
    glideTime = now;
    const decay = Math.exp(-STIFFNESS * dt);
    glides.forEach((g, sc) => {
      const pos = { behavior: 'instant' };
      for (const side in g) {
        const s = g[side];
        const off = s.at - s.to;
        const push = s.speed + STIFFNESS * off;
        s.at = s.to + (off + push * dt) * decay;
        s.speed = (s.speed - STIFFNESS * push * dt) * decay;
        if (Math.abs(s.at - s.to) < 0.5 && Math.abs(s.speed) < 20) { s.at = s.to; delete g[side]; }
        pos[side] = s.at;
      }
      sc.scrollTo(pos);
      if (!Object.keys(g).length) glides.delete(sc);
    });
    if (glides.size) requestAnimationFrame(glideStep);
  }
  ['wheel', 'mousedown', 'touchstart'].forEach(ev =>
    document.addEventListener(ev, () => glides.clear(), { passive: true }));

  /* Brings an element to the middle of its row and of the page (or the open card) */
  function reveal(el) {
    // The hero's buttons show the top of the page, not just themselves. On a screen
    // too short for both, it scrolls only until they clear the bottom edge
    const hero = el.closest('.hero-content');   // the buttons are the last thing in it
    if (hero) {
      const bottom = $('hero').offsetTop + hero.offsetTop + hero.offsetHeight;
      glide(page, { top: bottom + 20 - page.clientHeight });   // (never above the top: glide sees to it)
      return;
    }
    const box = el.closest('#title-scroll, #person-scroll') ||
      (el.closest('#rows-container, #search-results-section') && page);
    if (!box) { el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' }); return; }
    const r = el.getBoundingClientRect();
    const boxTop = box === page ? 0 : box.getBoundingClientRect().top;
    glide(box, { top: box.scrollTop + r.top - boxTop + (r.height - box.clientHeight) / 2 });
    const row = el.closest('.scroller, .cast-scroller, .people-row');
    if (row) glide(row, { left: row.scrollLeft + r.left - row.getBoundingClientRect().left + (r.width - row.clientWidth) / 2 });
  }

  function setFocus(el, scroll = true) {
    if (!el) return;
    // A ranked card, or the card around one of its buttons, stays lit up too
    const litParent = e => e.closest('.rank-card') || e.parentElement?.closest('.card');
    if (cur) {
      cur.classList.remove('kf');
      litParent(cur)?.classList.remove('kf-parent');
    }
    cur = el;
    const card = el.closest('.card'), row = card && card.closest('.scroller');
    place = row && { row, index: [...row.querySelectorAll('.card')].indexOf(card) };
    el.classList.add('kf');
    litParent(el)?.classList.add('kf-parent');
    // Real focus only where native behaviour needs it (selects open their
    // picker, buttons stay accessible). Inputs get focused on Enter so the
    // TV keyboard doesn't pop up just from navigating past the search box.
    if (el.tagName === 'SELECT' || el.tagName === 'BUTTON') el.focus({ preventScroll: true });
    else if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    if (scroll) reveal(el);
  }

  function getSections() {
    // Account dialog open (it sits above the modal) → controls on the same
    // line form one row, so ←/→ walk a calendar week or the footer links
    if (authIsOpen()) {
      const rows = [];
      for (const el of [...$('auth-dialog').querySelectorAll('button, input, a[href]')].filter(vis)) {
        const r = el.getBoundingClientRect();
        const row = rows.find(x => Math.abs(x.top - r.top) < 12);
        if (row) row.items.push(el); else rows.push({ top: r.top, items: [el] });
      }
      rows.sort((a, b) => a.top - b.top);
      rows.forEach(x => x.items.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left));
      return rows.map(x => ({ key: null, items: x.items }));
    }
    // Modal open → trap focus inside it
    if ($('modal-backdrop').classList.contains('open')) {
      const s = [{ key: null, items: [$('modal-back'), $('modal-close')].filter(vis) }];
      if (vis($('person-view'))) {
        const more = $('person-bio-more');
        if (vis(more)) s.push({ key: null, items: [more] });
        const grid = $('person-grid');
        if (grid) {
          const cards = [...grid.querySelectorAll('.card')];
          const cols = (getComputedStyle(grid).gridTemplateColumns || '').split(' ').filter(Boolean).length || 1;
          for (let i = 0; i < cards.length; i += cols)
            s.push({ key: null, items: cards.slice(i, i + cols) });
        }
        return s;
      }
      const cast = $('cast-scroller');
      if (vis(cast)) {
        const members = [...cast.querySelectorAll('.cast-member')];
        if (members.length) s.push({ key: cast, items: members });
      }
      for (const grid of [$('collection-grid'), $('similar-grid')]) {
        if (!vis(grid)) continue;
        const cards = [...grid.querySelectorAll('.card')];
        const cols = (getComputedStyle(grid).gridTemplateColumns || '').split(' ').filter(Boolean).length || 1;
        for (let i = 0; i < cards.length; i += cols)
          s.push({ key: null, items: cards.slice(i, i + cols) });
      }
      // Up from the bar at the bottom goes to the top of the content (the cast),
      // not to the last row of similar titles just above it
      const content = s.length > 1 ? s[1] : null;
      const footer = s.length;
      if ($('tv-selectors').style.display !== 'none')
        s.push({ key: null, items: [$('season-select'), $('episode-select')] });
      s.push({ key: null, items: [$('modal-watch-btn'), $('modal-list-btn')] });
      if (content) s[footer].up = content;
      return s;
    }
    // Side drawer open → its links, top to bottom, with ✕ first
    if (drawerIsOpen())
      return [$('drawer-close'), ...drawer.querySelectorAll('.drawer-link')].filter(vis).map(i => ({ key: null, items: [i] }));
    // Server dropdown open → trap focus on its items (one per "section",
    // so Up/Down walks the vertical list)
    if (serverMenu.classList.contains('open'))
      return [...serverMenu.querySelectorAll('.server-item')].map(i => ({ key: null, items: [i] }));
    if (accountMenu.classList.contains('open'))
      return [...accountMenu.querySelectorAll('.account-item')].map(i => ({ key: null, items: [i] }));

    const secs = [];
    const header = [$('menu-btn'), ...document.querySelectorAll('.nav-link'), searchInput, $('calendar-btn'), serverBtn, $('account-btn')].filter(vis);
    if (header.length) secs.push({ key: 'header', items: header });
    // A pop-up card hangs below the header, so ↓ from the header goes into it and on
    // down to the page. The first arrow key starts on the page as usual (pop: focusInitial)
    for (const p of ['update', 'tips', 'signup'])
      if ($(`${p}-pop`).classList.contains('show')) {
        $(`${p}-pop`).querySelectorAll('[role=switch]').forEach(s => secs.push({ key: null, pop: true, items: [s] }));
        secs.push({ key: null, pop: true, items: [$(`${p}-pop-skip`)] });
        secs.push({ key: null, pop: true, items: [$(`${p}-pop-go`), $(`${p}-pop-close`)].filter(Boolean) });
      }

    if ($('search-results-section').classList.contains('visible')) {
      const tabs = [...document.querySelectorAll('.filter-tab')].filter(vis);
      if (tabs.length) secs.push({ key: 'tabs', items: tabs });
      const people = [...$('people-row').querySelectorAll('.person-card')].filter(vis);
      if (people.length) secs.push({ key: $('people-row'), items: people });
      const grid = $('search-grid');
      const cards = [...grid.querySelectorAll('.card, .person-card')];
      const cols = (getComputedStyle(grid).gridTemplateColumns || '').split(' ').filter(Boolean).length || 1;
      for (let i = 0; i < cards.length; i += cols)
        secs.push({ key: null, items: cards.slice(i, i + cols) });
      return secs;
    }

    const heroPlay = document.querySelector('.hero-slide.active .hero-play');
    if (heroPlay && vis(heroPlay))
      secs.push({ key: 'hero', items: [heroPlay, document.querySelector('.hero-slide.active .hero-list')] });

    document.querySelectorAll('#rows-container .scroller').forEach(sc => {
      const items = [...sc.children]
        .map(c => c.classList.contains('rank-card') ? c.querySelector('.card') : c)
        .filter(c => c && c.classList.contains('card'))
        // Continue Watching: its cards play, so ⓘ and ✕ are stops of their own after each
        // (in TV Mode they're under the card instead: see move)
        .flatMap(c => isTVMode() ? [c] : [c, ...c.querySelectorAll('.card-details, .card-remove')]);
      if (items.length) secs.push({ key: sc, items });
    });
    return secs;
  }

  function focusInitial() {
    if ($('modal-backdrop').classList.contains('open')) {
      setFocus(vis($('person-view')) ? (vis($('modal-back')) ? $('modal-back') : $('modal-close')) : $('modal-watch-btn'), false);
      return;
    }
    const secs = getSections();
    if (!secs.length) return;
    const content = secs.find(s => s.key !== 'header' && s.key !== 'tabs' && !s.pop);
    setFocus((content || secs[0]).items[0]);
  }

  /* What was highlighted is gone, such as a card just removed: the one that took
     its place in the row, or else the start */
  function refocus() {
    const cards = place && !modalIsOpen() && vis(place.row) ? place.row.querySelectorAll('.card') : [];
    if (cards.length) setFocus(cards[Math.min(place.index, cards.length - 1)]);
    else focusInitial();
  }

  function move(dx, dy, held) {
    // The hero auto-rotates: re-attach to the same button on the now-active slide
    const heroBtn = cur && ['hero-play', 'hero-list'].find(c => cur.classList.contains(c));
    if (heroBtn && !cur.closest('.hero-slide.active')) {
      const p = document.querySelector(`.hero-slide.active .${heroBtn}`);
      if (p) setFocus(p, false);
    }
    const secs = getSections();
    if (!secs.length) return;
    // The buttons under a Continue Watching card: ←/→ between them and, past either
    // end, on to the card on that side; ↑ back to the card, ↓ on to the next row.
    // A held ↓ passes them by.
    const bar = vis(cur) && cur.closest('.card-bar');
    const at = bar ? bar.closest('.card') : cur;
    if (bar && dx) {
      const buttons = [...bar.children];
      const button = buttons[buttons.indexOf(cur) + dx];
      if (button) { setFocus(button, false); return; }
    }
    if (bar && dy < 0) { setFocus(at); return; }
    if (!bar && dy > 0 && !held) {
      const below = vis(at) && at.querySelector('.card-bar button');
      if (below) { setFocus(below, false); return; }
    }
    const si = secs.findIndex(s => s.items.indexOf(at) >= 0);
    if (si < 0) { if (vis(cur)) focusInitial(); else refocus(); return; }
    const sec = secs[si];
    const ii = sec.items.indexOf(at);

    if (dx) {
      if (sec.key === 'hero') {
        // ←/→ move between Play and My List; past either end they switch slides
        if (ii + dx >= 0 && ii + dx < sec.items.length) { setFocus(sec.items[ii + dx], false); return; }
        const btn = cur.classList.contains('hero-list') ? 'hero-list' : 'hero-play';
        goToHero(heroIndex + dx);
        const p = document.querySelector(`.hero-slide.active .${btn}`);
        if (p) setFocus(p, false);
        return;
      }
      const ni = ii + dx;
      if (ni >= 0 && ni < sec.items.length) {
        setFocus(sec.items[ni]);
        if (sec.key && !(sec.key instanceof Element)) mem.set(sec.key, ni);
      }
      return;
    }
    if (dy) {
      const ns = (dy < 0 && sec.up) || secs[si + dy];
      if (!ns) return;
      // A section keyed by its element is a row that scrolls sideways
      const isRow = s => s.key instanceof Element;
      if (isRow(sec)) {
        if (isLite()) { glides.delete(sec.key); sec.key.scrollTo({ left: 0, behavior: 'instant' }); }
        else glide(sec.key, { left: 0 });
      }
      else if (sec.key) mem.set(sec.key, ii);
      const want = mem.has(ns.key) ? mem.get(ns.key) : isRow(ns) || isRow(sec) ? 0 : ii;
      let next = ns.items[Math.max(0, Math.min(want, ns.items.length - 1))];
      // A pop-up card hangs under the profile icon: ↑ out of it goes back there
      if (sec.pop && ns.key === 'header' && vis($('account-btn'))) next = $('account-btn');
      const from = cur;
      setFocus(next);
      // ✕ and Back float over the card, so focusing them scrolls nothing:
      // going up to them shows the top of the card (the title) instead
      if (next === $('modal-close') || next === $('modal-back'))
        glide(viewScroll(vis($('person-view')) ? 'person' : 'title'), { top: 0 });
      // The header is pinned as well: going up to it shows the top of the page
      if (ns.key === 'header') glide(page, { top: 0 });
      // The Play bar is pinned below the card too: coming down into it from the
      // content takes the card back to the title, as Esc does
      const bar = titleBar();
      if (bar.includes(next) && !bar.includes(from)) titleToDefault();
    }
  }

  document.addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const k = e.key;
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

    if (!active) {
      if (arrows[k]) {
        active = true;
        document.documentElement.classList.add('keynav');
        if (cur && vis(cur)) setFocus(cur); else focusInitial();
        e.preventDefault();
      }
      return;
    }

    const ae = document.activeElement;
    const typing = ae && ae.tagName === 'INPUT';

    if (k === 'Escape') {
      if (typing) ae.blur();
      return;                       // the page's own handler (__tflixBack) does the rest
    }

    if (typing) {
      if (k === 'ArrowUp' || k === 'ArrowDown') ae.blur();  // leave the field, then move
      else return;                  // ←/→ move the caret, Enter searches (native)
    }

    if (k === 'Enter') {
      if (!cur) { focusInitial(); return; }
      if (cur.tagName === 'SELECT') {
        // Open the dropdown. Where showPicker is missing (older WebViews)
        // the native Enter-on-focused-select does it, so don't preventDefault.
        if (typeof cur.showPicker === 'function') { e.preventDefault(); try { cur.showPicker(); } catch (err) {} }
        return;
      }
      if (cur.tagName === 'INPUT') { e.preventDefault(); cur.focus(); return; }
      e.preventDefault();
      if (okHold) return;                   // still down: its repeats do nothing
      // TV Mode: held on a card, it adds it to My List, so opening it waits for the release
      const add = isTVMode() && e.isTrusted && cur.matches('.card:not(.card-watch)') && cur.querySelector('.card-add');
      if (!add) { activate(cur); return; }
      okHold = { card: cur, timer: setTimeout(() => {
        okHold.card = null;
        add.click();
        if (!vis(cur)) refocus();           // taken out of the My List row
      }, HOLD_MS) };
      return;
    }

    if (arrows[k]) {
      e.preventDefault();
      // A key held down repeats about 20 times a second, too fast to follow.
      // Android's WebView doesn't set repeat: there it's a key not yet released
      // (only for real presses, as the app sends Up/Down without a release).
      const [dx, dy] = arrows[k];
      const held = e.repeat || (e.isTrusted && k === keyDown);
      keyDown = k;
      if (held && e.timeStamp - lastMove < (dy ? 220 : 110)) return;
      lastMove = e.timeStamp;
      endHold();
      move(dx, dy, held);
    }
  });

  document.addEventListener('keyup', e => {
    keyDown = null;
    if (e.key !== 'Enter') return;
    const card = endHold();
    if (card && vis(card)) activate(card);
  });
  window.addEventListener('blur', endHold);

  // Stops waiting for a held Enter; returns the card if it wasn't held long enough
  function endHold() {
    if (!okHold) return null;
    const { card, timer } = okHold;
    clearTimeout(timer);
    okHold = null;
    return card;
  }

  function activate(el) {
    if (el.dataset.nav) glides.clear();   // the link scrolls the page itself
    el.click();
    requestAnimationFrame(() => {
      if (serverMenu.classList.contains('open'))
        setFocus(serverMenu.querySelector('.server-item.active') || serverMenu.querySelector('.server-item'));   // scrolled to, on a short screen
      else if (accountMenu.classList.contains('open')) {
        // Opened from the button → first item; a disabled item keeps focus
        if (!el.classList.contains('account-item')) setFocus(accountMenu.querySelector('.account-item'), false);
      }
      else if (el.classList.contains('account-item')) { if (!authIsOpen()) setFocus($('account-btn'), false); }
      else if (el.classList.contains('server-item')) setFocus(serverBtn, false);
      else if (drawerIsOpen()) { if (el === $('menu-btn')) return; }   // openDrawer already focused a link
      else if (el.classList.contains('drawer-link') && el.dataset.nav === 'home') setFocus($('menu-btn'), false);
      else if ((el.classList.contains('nav-link') || el.classList.contains('drawer-link')) && el.dataset.nav && el.dataset.nav !== 'home') {
        // Jump straight into the row the nav link scrolled to
        const sc = document.querySelector(`.row[data-anchor="${el.dataset.nav}"] .scroller`);
        const first = sc && sc.querySelector('.card');
        if (first) setFocus(first);
        else if (el.classList.contains('drawer-link')) setFocus($('menu-btn'), false);
      }
      else if (!cur || !vis(cur)) refocus();
    });
  }

  /* Hooks called by openModal/closeModal so focus follows the modal */
  window.__knavModalOpened = () => {
    if (!active) return;
    lastCard = cur;
    setFocus(vis($('modal-watch-btn')) ? $('modal-watch-btn') : $('modal-close'), false);
  };
  /* Moving between views inside the modal: Back returns to the element that
     opened the next view (when it's still there), forward starts fresh */
  window.__knavCurrent = () => active ? cur : null;
  // The bar pinned at the bottom of a title card
  function titleBar() {
    return [$('modal-watch-btn'), $('modal-list-btn'), $('season-select'), $('episode-select')];
  }
  function titleToDefault() {
    glides.delete($('title-scroll'));
    scrollTitleToDefault(true);
  }
  /* Esc (or the Android app's Back) in a title card: from the cast, the grids or ✕ it first goes back to
     Play (and the card back to the title); from Play's bar it closes the card */
  window.__knavModalEscape = () => {
    const play = $('modal-watch-btn');
    // A closed card is only faded out, so vis() alone would still pass
    if (!active || !cur || !modalIsOpen() || !vis($('title-view')) || !vis(play)) return false;
    if (titleBar().includes(cur)) return false;
    setFocus(play, false);
    titleToDefault();
    return true;
  };
  window.__knavModalFocus = el => {
    if (!active) return;
    if (el && vis(el)) { setFocus(el); return; }
    focusInitial();
  };
  /* The account dialog moves focus into itself on open and back on close */
  window.__knavFocus = el => { if (active && vis(el)) setFocus(el, false); };
  window.__knavModalClosed = () => {
    if (!active) return;
    if (lastCard && vis(lastCard)) setFocus(lastCard); else focusInitial();
    lastCard = null;
  };

  /* Any mouse/touch input hands control back to the pointer */
  ['mousemove', 'mousedown', 'touchstart'].forEach(ev =>
    document.addEventListener(ev, () => {
      if (!active) return;
      active = false;
      document.documentElement.classList.remove('keynav');
    }, { passive: true }));
})();
