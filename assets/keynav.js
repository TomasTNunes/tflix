/* ─── TV / D-PAD NAVIGATION ───
   Drives the whole page with arrow keys + Enter, which is exactly what an
   Android TV remote sends. Activates on the first arrow-key press and
   deactivates on any mouse/touch input, so mouse and touch users are
   completely unaffected (and it doubles as desktop keyboard navigation).

   Model: the page is a vertical list of sections (header → hero → rows;
   or header → filter tabs → result grid). Up/Down moves between sections,
   Left/Right within one, Enter activates. A row always starts from its first
   card, and goes back to it when left; the header and the hero remember their
   last position. The modal and the server dropdown trap focus while open. */
(function () {
  let active = false;
  let cur = null;        // element the engine currently points at
  let lastCard = null;   // card that opened the modal (refocused on close)
  const mem = new Map(); // section key -> last item index

  const vis = el => !!(el && el.getClientRects().length);

  function setFocus(el, scroll = true) {
    if (!el) return;
    // A ranked card, or the card around one of its buttons, stays lit up too
    const litParent = e => e.closest('.rank-card') || e.parentElement?.closest('.card');
    if (cur) {
      cur.classList.remove('kf');
      litParent(cur)?.classList.remove('kf-parent');
    }
    cur = el;
    el.classList.add('kf');
    litParent(el)?.classList.add('kf-parent');
    // Real focus only where native behaviour needs it (selects open their
    // picker, buttons stay accessible). Inputs get focused on Enter so the
    // TV keyboard doesn't pop up just from navigating past the search box.
    if (el.tagName === 'SELECT' || el.tagName === 'BUTTON') el.focus({ preventScroll: true });
    else if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    if (!scroll) return;
    // The hero's buttons show the top of the page, not just themselves
    if (el.closest('.hero-slide')) window.scrollTo({ top: 0, behavior: 'smooth' });
    else el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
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
    for (const p of ['update', 'signup'])
      if ($(`${p}-pop`).classList.contains('show')) {
        secs.push({ key: null, items: [$(`${p}-pop-skip`)] });
        secs.push({ key: null, items: [$(`${p}-pop-go`), $(`${p}-pop-close`)] });
      }
    const header = [$('menu-btn'), ...document.querySelectorAll('.nav-link'), searchInput, $('calendar-btn'), serverBtn, $('account-btn')].filter(vis);
    if (header.length) secs.push({ key: 'header', items: header });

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
        .flatMap(c => [c, ...c.querySelectorAll('.card-details, .card-remove')]);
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
    const content = secs.find(s => s.key !== 'header' && s.key !== 'tabs');
    setFocus((content || secs[0]).items[0]);
  }

  function move(dx, dy) {
    // The hero auto-rotates: re-attach to the same button on the now-active slide
    const heroBtn = cur && ['hero-play', 'hero-list'].find(c => cur.classList.contains(c));
    if (heroBtn && !cur.closest('.hero-slide.active')) {
      const p = document.querySelector(`.hero-slide.active .${heroBtn}`);
      if (p) setFocus(p, false);
    }
    const secs = getSections();
    if (!secs.length) return;
    const si = secs.findIndex(s => s.items.indexOf(cur) >= 0);
    if (si < 0) { focusInitial(); return; }
    const sec = secs[si];
    const ii = sec.items.indexOf(cur);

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
      if (isRow(sec)) sec.key.scrollTo({ left: 0, behavior: isLite() ? 'instant' : 'smooth' });
      else if (sec.key) mem.set(sec.key, ii);
      const want = mem.has(ns.key) ? mem.get(ns.key) : isRow(ns) || isRow(sec) ? 0 : ii;
      const next = ns.items[Math.max(0, Math.min(want, ns.items.length - 1))];
      const from = cur;
      setFocus(next);
      // ✕ and Back float over the card, so focusing them scrolls nothing:
      // going up to them shows the top of the card (the title) instead
      if (next === $('modal-close') || next === $('modal-back'))
        viewScroll(vis($('person-view')) ? 'person' : 'title').scrollTo({ top: 0, behavior: 'smooth' });
      // The header is pinned as well: going up to it shows the top of the page
      if (ns.key === 'header') window.scrollTo({ top: 0, behavior: 'smooth' });
      // The Play bar is pinned below the card too: coming down into it from the
      // content takes the card back to the title, as Esc does
      const bar = titleBar();
      if (bar.includes(next) && !bar.includes(from)) scrollTitleToDefault(true);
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
      const el = cur;
      el.click();
      requestAnimationFrame(() => {
        if (serverMenu.classList.contains('open'))
          setFocus(serverMenu.querySelector('.server-item.active') || serverMenu.querySelector('.server-item'), false);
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
        else if (!cur || !vis(cur)) focusInitial();
      });
      return;
    }

    if (arrows[k]) { e.preventDefault(); move(arrows[k][0], arrows[k][1]); }
  });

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
  /* Esc (or the Android app's Back) in a title card: from the cast, the grids or ✕ it first goes back to
     Play (and the card back to the title); from Play's bar it closes the card */
  window.__knavModalEscape = () => {
    const play = $('modal-watch-btn');
    // A closed card is only faded out, so vis() alone would still pass
    if (!active || !cur || !modalIsOpen() || !vis($('title-view')) || !vis(play)) return false;
    if (titleBar().includes(cur)) return false;
    setFocus(play, false);
    scrollTitleToDefault(true);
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
