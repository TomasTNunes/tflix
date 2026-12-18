/* ─── CONFIG ─── */
const API_BASE = "https://api.themoviedb.org/3";
const IMG_BASE = "https://image.tmdb.org/t/p/";
const PLAYER   = "/stream";
const HEADERS = {
  'Authorization': 'Bearer __TMDB_TOKEN__',
  'accept': 'application/json'
};

const SERVERS = [
  { name: 'Bard',    id: 2 },
  { name: 'Xayah',   id: 3 },
  { name: 'Naafiri', id: 5 },
  { name: 'Ekko',    id: 4 },
  { name: 'Rakan',   id: 1 },
  { name: 'Ryze',    id: 6 },
];

const CURRENT_YEAR = new Date().getFullYear();
// TMDB's airing-today list follows New York time unless told otherwise; the
// viewer's own zone makes it the same day the row's episode badges look for
const VIEWER_TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } })();
const CATEGORY_ROWS = [
  { title: 'Popular Movies',      endpoint: '/movie/popular',   media: 'movie', anchor: 'movies' },
  { title: 'Recently Digitally Released', endpoint: null,       media: 'movie', anchor: 'digital', isDigitalRow: true },
  { title: 'Top Rated This Year', endpoint: `/discover/movie?sort_by=vote_average.desc&vote_count.gte=500&primary_release_year=${CURRENT_YEAR}`, media: 'movie' },
  { title: 'Popular TV Shows',    endpoint: '/tv/popular',      media: 'tv',    anchor: 'tv' },
  { title: 'Airing Today',        endpoint: `/tv/airing_today${VIEWER_TZ ? `?timezone=${encodeURIComponent(VIEWER_TZ)}` : ''}`, media: 'tv', anchor: 'airing', isAiringRow: true },
];

/* ─── APP FLAG ───
   The apps open appwindows./applinux./appandroid.tflix.stream, which Cloudflare
   redirects here with ?app=windows|linux|android. It's kept for the session
   (sessionStorage survives the trip to the player and back), dropped from
   the address, and exposed as <html data-app="…"> for app-only tweaks.
   Cosmetic only: anyone can add the parameter. */
const APP_KEY = 'tflix_app';
const inApp = (() => {
  const params = new URLSearchParams(location.search);
  if (params.has('app')) {
    const app = params.get('app');
    try { if (['windows', 'linux', 'android'].includes(app)) sessionStorage.setItem(APP_KEY, app); } catch {}
    params.delete('app');
    const rest = params.toString();
    history.replaceState(history.state, '', location.pathname + (rest ? `?${rest}` : '') + location.hash);
  }
  try { return sessionStorage.getItem(APP_KEY); } catch { return null; }
})();
if (inApp) document.documentElement.dataset.app = inApp;

/* ─── STATE ─── */
// localStorage keys (kept per domain, hence the import below)
const STORAGE_KEY   = 'tflix_server';
const MYLIST_KEY    = 'tflix_mylist';

/* ─── IMPORT FROM THE OLD DOMAIN ───
   tflix.nunesnetwork.com is now a redirect page (repo tflix-redirect). As
   browsers keep localStorage per domain, it hands guests' saved data over
   as #import=<base64url JSON { v, list, server }>. That's accepted once per
   browser: the redirect sends it on every visit, and taking it again would
   bring back titles removed here since. Titles are merged (ones already
   here win) and the server only fills in an unset choice. A signed-in user
   then gets the usual "Add N titles?" prompt once their list syncs.
   Login sessions can't move domains, so someone who was signed in there
   (signedIn) but isn't here is asked to sign in again.

   Anyone can craft such a link, so every field must look like TMDB data
   before it's kept: poster paths, dates etc. end up in the page's HTML. */
const IMPORTED_KEY = 'tflix_imported';
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v);
const isImagePath = v => /^\/[\w.-]+$/.test(v);
const IMPORT_FIELDS = {
  title: v => typeof v === 'string',
  name: v => typeof v === 'string',
  overview: v => typeof v === 'string',
  poster_path: isImagePath,
  backdrop_path: isImagePath,
  vote_average: v => Number.isFinite(v),
  release_date: isDate,
  first_air_date: isDate,
  genre_ids: v => Array.isArray(v) && v.every(Number.isInteger),
  original_language: v => /^[a-z]{2,3}$/.test(v),
};

// → { note, askSignIn } on the first import, else null
const importResult = (() => {
  const m = /^#import=([\w-]+)$/.exec(location.hash);
  if (!m) return null;
  history.replaceState(history.state, '', location.pathname + location.search);
  try {
    if (localStorage.getItem(IMPORTED_KEY)) return null;
    const json = decodeURIComponent(escape(atob(m[1].replace(/-/g, '+').replace(/_/g, '/'))));
    const data = JSON.parse(json);
    if (!data || data.v !== 1) return null;

    const list = readLocalList();
    let added = 0;
    for (const [key, e] of Object.entries(data.list || {})) {
      const t = /^(movie|tv)_(\d+)$/.exec(key);
      if (!t || list[key] || !e || e.id !== Number(t[2])) continue;
      const entry = { id: e.id, media_type: t[1], addedAt: Number.isFinite(e.addedAt) ? e.addedAt : Date.now() };
      for (const [f, ok] of Object.entries(IMPORT_FIELDS)) if (e[f] != null && ok(e[f])) entry[f] = e[f];
      list[key] = entry;
      added++;
    }
    if (added) saveLocalList(list);
    if (!localStorage.getItem(STORAGE_KEY) && SERVERS.some(s => String(s.id) === String(data.server)))
      localStorage.setItem(STORAGE_KEY, String(data.server));
    localStorage.setItem(IMPORTED_KEY, String(Date.now()));
    const signedInHere = !!localStorage.getItem(SIGNED_IN_KEY);
    return {
      // Signed-in users are asked about these titles instead, once their list syncs
      note: added && !signedInHere ? `${added} title${added !== 1 ? 's' : ''} from tflix.nunesnetwork.com added to My List` : null,
      askSignIn: data.signedIn === true && !signedInHere,
    };
  } catch {
    return null;   // unreadable or blocked storage: carry on without it
  }
})();

let currentServer = (() => {
  const saved = localStorage.getItem(STORAGE_KEY);
  return saved ? parseInt(saved, 10) : SERVERS[0].id;
})();
let currentFilter = 'all';
let searchResults = [];
let searchPeople  = [];   // people matching the search (with a photo), in TMDB's order
let currentModalItem = null;
let tvDetails = {};
// The title card's season/episode pickers
let pickerGen = 0;       // each new fill bumps it, so a slower old one gives way
let tvFilling = false;   // a show's pickers are still filling in for the first time
let tvLoad    = null;    // the pickers filling in, which Play waits for
let genreMap = {};

/* hero state */
let heroSlides = [];
let heroIndex = 0;
let heroTimer = null;

/* digital release cache — keyed by movie id */
const digitalCache = {};

/* ─── UTILS ─── */
const $ = id => document.getElementById(id);
// Tried twice: a dropped connection or a busy server is often fine a moment later
const tmdb = async path => {
  const get = () => fetch(`${API_BASE}${path}`, { headers: HEADERS });
  let r = await get().catch(() => null);
  if (!r || r.status === 429 || r.status >= 500) {
    await new Promise(done => setTimeout(done, 500));
    r = await get();
  }
  return r.json();
};
const poster   = (p, size = 'w342') => p ? `${IMG_BASE}${size}${p}` : null;
const backdrop = (b, size = 'w1280') => b ? `${IMG_BASE}${size}${b}` : null;
const year   = d => d ? d.slice(0,4) : '—';
const rating = v => v ? v.toFixed(1) : '—';
const matchPct = v => v ? Math.min(99, Math.round(v * 10)) : null;
const mediaOf = item => item.media_type || (item.title ? 'movie' : 'tv');

function fmtShortDate(d) {
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt)) return '';
  return dt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function esc(s){ return (s||'').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

function toast(msg) {
  const t = $('toast');
  t.innerHTML = `<span class="s-live"></span>${esc(msg)}`;
  t.classList.add('show');
  clearTimeout(t._tm);
  t._tm = setTimeout(() => t.classList.remove('show'), 2200);
}

/* ─── NAVBAR SCROLL ─── */
const header = $('header');
const HEADER_H = 70;
const NAV_OFFSET = HEADER_H + 24;

const onScroll = () => header.classList.toggle('scrolled', window.scrollY > 30);
window.addEventListener('scroll', onScroll, { passive: true });
onScroll();

// Out of a search, if any, to the top of the page
function goHome() {
  clearSearchBox();
  resetSearch();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
$('logo').addEventListener('click', goHome);

function scrollToSection(anchor) {
  const target = document.querySelector(`[data-anchor="${anchor}"]`);
  if (!target) return;
  const y = target.getBoundingClientRect().top + window.scrollY - NAV_OFFSET;
  window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
}

document.querySelectorAll('.nav-link, .drawer-link').forEach(link => {
  link.addEventListener('click', () => {
    closeDrawer(false);
    resetSearch();
    const nav = link.dataset.nav;
    if (nav === 'home') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    scrollToSection(nav);
  });
});

const NAV_SECTIONS = ['trending', 'mylist', 'movies', 'tv'];   // in page order
let rafNav = null;

function updateActiveNav() {
  if (rafNav) return;
  rafNav = requestAnimationFrame(() => {
    rafNav = null;
    if ($('search-results-section').classList.contains('visible')) return;
    let active = 'home';
    for (const anchor of NAV_SECTIONS) {
      const el = document.querySelector(`[data-anchor="${anchor}"]`);
      if (!el || el.hidden) continue;
      if (el.getBoundingClientRect().top <= NAV_OFFSET + 40) active = anchor;
    }
    const navKey = { trending: 'trending', mylist: 'mylist', movies: 'movies', tv: 'tv' }[active] || 'home';
    document.querySelectorAll('.nav-link, .drawer-link').forEach(l =>
      l.classList.toggle('active', l.dataset.nav === navKey)
    );
  });
}

window.addEventListener('scroll', updateActiveNav, { passive: true });

/* ─── SIDE DRAWER ─── */
const drawer = $('nav-drawer');
const drawerIsOpen = () => drawer.classList.contains('open');
function openDrawer() {
  serverMenu.classList.remove('open');
  accountMenu.classList.remove('open');
  drawer.classList.add('open');
  $('drawer-backdrop').classList.add('open');
  $('menu-btn').setAttribute('aria-expanded', 'true');
  document.body.style.overflow = document.documentElement.style.overflow = 'hidden';
  window.__knavFocus(drawer.querySelector('.drawer-link.active:not([hidden])') || drawer.querySelector('.drawer-link'));
}
// refocus: put the key-nav highlight back on the menu button (not after
// picking a section, which moves it into that row instead)
function closeDrawer(refocus = true) {
  if (!drawerIsOpen()) return;
  drawer.classList.remove('open');
  $('drawer-backdrop').classList.remove('open');
  $('menu-btn').setAttribute('aria-expanded', 'false');
  document.body.style.overflow = document.documentElement.style.overflow = '';
  if (document.activeElement && drawer.contains(document.activeElement)) document.activeElement.blur();
  if (refocus) window.__knavFocus($('menu-btn'));
}
$('menu-btn').addEventListener('click', e => { e.stopPropagation(); openDrawer(); });
$('drawer-close').addEventListener('click', () => closeDrawer());
$('drawer-backdrop').addEventListener('click', () => closeDrawer());
// Widening the window brings the nav links back: no drawer needed
matchMedia('(min-width: 861px)').addEventListener('change', e => { if (e.matches) closeDrawer(false); });

/* ─── SERVER DROPDOWN ─── */
const serverMenu  = $('server-menu');
const serverBtn   = $('server-btn');
const serverLabel = $('server-label');

SERVERS.forEach(s => {
  const el = document.createElement('div');
  el.className = 'server-item' + (s.id === currentServer ? ' active' : '');
  el.dataset.id = s.id;
  el.innerHTML = `<div class="s-dot"></div><span>${esc(s.name)}</span>`;
  el.addEventListener('click', () => {
    currentServer = s.id;
    localStorage.setItem(STORAGE_KEY, s.id);
    serverLabel.textContent = s.name;
    document.querySelectorAll('.server-item').forEach(i => i.classList.remove('active'));
    el.classList.add('active');
    serverMenu.classList.remove('open');
    toast(`Default streaming server set to ${s.name}`);
  });
  serverMenu.appendChild(el);
});

const savedServer = SERVERS.find(s => s.id === currentServer) || SERVERS[0];
serverLabel.textContent = savedServer.name;

serverBtn.addEventListener('click', e => { e.stopPropagation(); accountMenu.classList.remove('open'); serverMenu.classList.toggle('open'); });
document.addEventListener('click', () => { serverMenu.classList.remove('open'); accountMenu.classList.remove('open'); });

/* ─── PLAYER URL ─── */
function playerUrl(item, season = 1, episode = 1, startAt = 0) {
  const p = new URLSearchParams({ server: currentServer });
  const type = mediaOf(item);
  if (type === 'movie') {
    p.set('type', 'movie'); p.set('id', item.id);
  } else {
    p.set('type', 'tv'); p.set('id', item.id);
    p.set('s', season); p.set('e', episode);
  }
  if (startAt) p.set('t', Math.floor(startAt));
  return `${PLAYER}?${p.toString()}`;
}

/* ─── DIGITAL RELEASE FETCH (shared) ─── */
const DIGITAL_TYPE = 4;

// Earliest date of each release type across all regions, e.g. { 3: '2013-10-03T…', 5: … }.
// Types: 1 premiere, 2 limited theatrical, 3 theatrical, 4 digital, 5 physical, 6 TV.
function earliestReleases(data) {
  const earliest = {};
  for (const entry of (data.results || [])) {
    for (const rd of (entry.release_dates || [])) {
      if (rd.release_date && (!earliest[rd.type] || rd.release_date < earliest[rd.type]))
        earliest[rd.type] = rd.release_date;
    }
  }
  return earliest;
}
// The promise is cached (dates or none) for the session, so each movie is fetched once.
function fetchReleaseDates(movieId) {
  if (!digitalCache[movieId]) {
    digitalCache[movieId] = tmdb(`/movie/${movieId}/release_dates`).then(earliestReleases);
    digitalCache[movieId].catch(() => { delete digitalCache[movieId]; });   // retry after a failed fetch
  }
  return digitalCache[movieId];
}

// Earliest Digital (type 4) date only: the digital row and the calendar use this
async function fetchDigitalData(movieId) {
  return (await fetchReleaseDates(movieId))[DIGITAL_TYPE] || null;
}

/* ─── CARD ─── */
function makeCard(item, { watch = null } = {}) {
  const type    = mediaOf(item);
  const isMovie = type === 'movie';
  const title   = item.title || item.name || 'Untitled';
  const date    = item.release_date || item.first_air_date;
  const imgSrc  = poster(item.poster_path);
  const m       = matchPct(item.vote_average);

  const card = document.createElement('div');
  card.className = watch ? 'card card-watch' : 'card';
  card.innerHTML = `
    <span class="card-badge ${isMovie ? 'movie' : 'tv'}">${isMovie ? 'Film' : (watch ? `S${Number(watch.season)} E${Number(watch.episode)}` : 'Series')}</span>
    ${imgSrc
      ? `<img class="card-poster" src="${imgSrc}" alt="${esc(title)}" loading="lazy" onerror="this.parentNode.replaceChild(makePlaceholder('${esc(title).replace(/'/g,"")}'),this)">`
      : `<div class="card-poster-placeholder"><span style="font-size:2rem">🎬</span><span>${esc(title)}</span></div>`}
    <div class="card-info">
      <div class="card-info-top">
        ${watch && isTVMode() ? '' : watch
          ? `<button class="mini-play card-details" type="button" title="More info" aria-label="More info"><svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M12 11v8M12 5.5v.01"/></svg></button>`
          : `<span class="mini-play"><svg width="13" height="13" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></span>`}
        ${m ? `<span class="match">${m}% Match</span>` : ''}
        <button class="card-add list-btn" data-list-key="${listKey(item)}" aria-label="My List">${LIST_ICONS}</button>
      </div>
      <div class="card-info-title">${esc(title)}</div>
      <div class="card-info-meta">${year(date)} · ★ ${rating(item.vote_average)}</div>
    </div>
    ${watch ? watchCardExtras(watch) : ''}`;

  card.dataset.key = listKey(item);
  const add = card.querySelector('.card-add');
  paintListBtn(add);
  add.addEventListener('click', e => { e.stopPropagation(); keepInView(card, () => toggleMyList(item)); popListBtn(add); });

  if (watch) {
    card.dataset.sig = watchSig(watch);
    card.querySelector('.card-details').addEventListener('click', e => { e.stopPropagation(); openModal(item); });
    card.querySelector('.card-remove').addEventListener('click', e => { e.stopPropagation(); removeWatching(listKey(item)); });
    card.querySelector('.card-bar')?.addEventListener('click', e => e.stopPropagation());   // between its buttons
    card.addEventListener('click', () => { window.location.href = resumeUrl(watch); });
  } else {
    card.addEventListener('click', () => openModal(item));
  }
  return card;
}

function makePlaceholder(title) {
  const d = document.createElement('div');
  d.className = 'card-poster-placeholder';
  d.innerHTML = `<span style="font-size:2rem">🎬</span><span>${esc(title || '')}</span>`;
  return d;
}

/* ─── ROW BUILDER ─── */
function buildRow(cfg, { top10 = false } = {}) {
  const row = document.createElement('section');
  row.className = 'row';
  if (cfg.anchor) row.dataset.anchor = cfg.anchor;

  row.innerHTML = `
    <div class="row-head">
      <h2 class="row-title">${esc(cfg.title)}</h2>
      ${cfg.subtitle ? `<span class="row-subtitle">${esc(cfg.subtitle)}</span>` : ''}
    </div>
    <div class="scroller-wrap">
      <button class="arrow left" aria-label="Scroll left"><svg width="26" height="26" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5"><path d="M15 18l-6-6 6-6"/></svg></button>
      <div class="scroller${top10 ? ' top10' : ''}"></div>
      <button class="arrow right" aria-label="Scroll right"><svg width="26" height="26" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5"><path d="M15 18l-6-6 6-6"/></svg></button>
    </div>`;

  const scroller = row.querySelector('.scroller');

  for (let i = 0; i < 8; i++) {
    const sk = document.createElement('div');
    sk.className = 'skeleton';
    scroller.appendChild(sk);
  }

  const step = () => Math.max(scroller.clientWidth * 0.82, 320);
  row.querySelector('.arrow.left').addEventListener('click', () => scroller.scrollBy({ left: -step(), behavior: 'smooth' }));
  row.querySelector('.arrow.right').addEventListener('click', () => scroller.scrollBy({ left:  step(), behavior: 'smooth' }));

  $('rows-container').appendChild(row);
  return scroller;
}

// The first two pages of a row's endpoint, titles with a poster only
async function fetchRowItems(cfg) {
  const sep = cfg.endpoint.includes('?') ? '&' : '?';
  const [p1, p2] = await Promise.all([
    tmdb(cfg.endpoint),
    tmdb(`${cfg.endpoint}${sep}page=2`),
  ]);
  return [...(p1.results || []), ...(p2.results || [])]
    .filter(r => r.poster_path)
    .map(r => ({ ...r, media_type: cfg.media || r.media_type }))
    .slice(0, 25);
}

async function loadRow(cfg) {
  if (cfg.isDigitalRow) { await loadDigitalRow(cfg); return; }
  if (cfg.isAiringRow)  { await loadAiringRow(cfg);  return; }

  const scroller = buildRow(cfg);
  try {
    const items = await fetchRowItems(cfg);
    scroller.innerHTML = '';
    if (!items.length) { scroller.closest('.row').remove(); return; }
    items.forEach(item => scroller.appendChild(makeCard(item)));
  } catch (e) {
    scroller.closest('.row').remove();
  }
}

/* ─── AIRING TODAY ROW ───
   TMDB's airing-today list, led by the My List shows with an episode out
   today (local date). Every card's badge names today's episode. My List
   shows are looked up first so they join quickly, then the rest. Repainted
   whenever My List changes; show details and seasons come from the
   calendar's caches. */
let airingRow = null;     // { scroller, items: TMDB's list }
let airingMine = [];      // My List shows with an episode out today
const airingEps = {};     // `${day}-${showId}` -> promise of that day's episodes
let airingToken = 0;

async function loadAiringRow(cfg) {
  const scroller = buildRow(cfg);
  let items = [];
  try { items = await fetchRowItems(cfg); } catch {}
  airingRow = { scroller, items };
  paintAiringRow();     // TMDB's list straight away; badges and My List shows follow
  refreshAiringRow();
}

function episodesOn(entry, day) {
  const key = `${day}-${entry.id}`;
  if (!airingEps[key]) {
    airingEps[key] = (async () => {
      let details = tvDetails[entry.id];
      if (!details) { details = await tmdb(`/tv/${entry.id}`); tvDetails[entry.id] = details; }
      const next = details.next_episode_to_air, last = details.last_episode_to_air;
      // Nothing that day unless the latest episode is from it or the next one is due by then.
      // TMDB's "next" can lag days behind (still naming one already out), so an overdue
      // one still means a look.
      if (last?.air_date !== day && !(next?.air_date && next.air_date <= day)) return [];
      // The seasons those two belong to, rather than guessing from season dates
      // (some shows list a later season dated years before the one still running)
      const eps = [];
      for (const sn of new Set([last?.season_number, next?.season_number].filter(n => n != null))) {
        const sk = `${entry.id}-${sn}`;
        let data = seasonCache[sk];
        if (!data) { data = await tmdb(`/tv/${entry.id}/season/${sn}`); seasonCache[sk] = data; }
        for (const ep of data.episodes || [])
          if (ep.air_date === day) eps.push({ season: ep.season_number, episode: ep.episode_number });
      }
      return eps;
    })();
    airingEps[key].catch(() => { delete airingEps[key]; });   // retry on the next refresh
  }
  return airingEps[key];
}

// Settled lookups only, so painting never waits on one still in flight
const airingSettled = {};   // `${day}-${showId}` -> episodes

async function lookUpEpisodes(shows, day) {
  await mapLimit(shows, 6, async e => { airingSettled[`${day}-${e.id}`] = await episodesOn(e, day); });
}

async function refreshAiringRow() {
  if (!airingRow) return;
  const token = ++airingToken;
  const day = isoDay(new Date());
  const listShows = Object.values(myList).filter(e => e.media_type === 'tv');
  await lookUpEpisodes(listShows, day);
  if (token !== airingToken) return;   // My List changed again meanwhile
  airingMine = listShows.filter(e => airingSettled[`${day}-${e.id}`]?.length);
  paintAiringRow();
  await lookUpEpisodes(airingRow.items, day);
  if (token !== airingToken) return;
  paintAiringRow();
}

function episodeBadge(eps) {
  if (!eps?.length) return 'Series';
  return eps.length === 1 ? `S${eps[0].season} E${eps[0].episode}` : `${eps.length} Episodes`;
}

function paintAiringRow() {
  const { scroller, items } = airingRow;
  const day = isoDay(new Date());
  // Reuse the cards already there so the row keeps its scroll position and focus
  const old = new Map([...scroller.querySelectorAll('.card')].map(c => [c.dataset.key, c]));
  const seen = new Set();
  const cards = [...airingMine, ...items].filter(item => {
    const key = listKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map(item => {
    const card = old.get(listKey(item)) || makeCard(item);
    card.querySelector('.card-badge').textContent = episodeBadge(airingSettled[`${day}-${item.id}`]);
    return card;
  });
  scroller.closest('.row').hidden = !cards.length;
  const same = cards.length === scroller.children.length && cards.every((c, i) => scroller.children[i] === c);
  if (!same) scroller.replaceChildren(...cards);
}

/* ─── RECENTLY ON DIGITAL ROW ─── */
async function loadDigitalRow(cfg) {
  // Use local date parts so we don't lose "today" due to UTC offset
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  const localDate = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;

  const dateTo   = localDate(now);
  const dateFrom = localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 90));

  // Two complementary endpoints: one surfaces newest releases, one surfaces popular ones
  const endpointRecent  = `/discover/movie?with_release_type=4&release_date.gte=${dateFrom}&release_date.lte=${dateTo}&sort_by=primary_release_date.desc&vote_count.gte=40`;
  const endpointPopular = `/discover/movie?with_release_type=4&release_date.gte=${dateFrom}&release_date.lte=${dateTo}&sort_by=popularity.desc`;

  const rowCfg = { ...cfg };
  const scroller = buildRow(rowCfg);

  try {
    const [r1, r2, p1, p2] = await Promise.all([
      tmdb(endpointRecent),
      tmdb(`${endpointRecent}&page=2`),
      tmdb(endpointPopular),
      tmdb(`${endpointPopular}&page=2`),
    ]);

    // Merge both result sets, deduplicate by id
    const seen = new Set();
    const items = [...(r1.results || []), ...(r2.results || []), ...(p1.results || []), ...(p2.results || [])]
      .filter(r => {
        if (!r.poster_path || seen.has(r.id)) return false;
        seen.add(r.id);
        return true;
      })
      .map(r => ({ ...r, media_type: 'movie' }));

    if (!items.length) { scroller.closest('.row').remove(); return; }

    // Fetch the actual digital release date for every movie in parallel
    const drDates = await Promise.all(items.map(async item => {
      try {
        const drDate = await fetchDigitalData(item.id);
        return { item, drDate };
      } catch {
        return { item, drDate: null };
      }
    }));

    // Sort by digital release date — newest first; nulls go to end
    drDates.sort((a, b) => {
      if (!a.drDate && !b.drDate) return 0;
      if (!a.drDate) return 1;
      if (!b.drDate) return -1;
      return new Date(b.drDate) - new Date(a.drDate);
    });

    scroller.innerHTML = '';
    drDates.slice(0, 25).forEach(({ item }) => scroller.appendChild(makeCard(item)));
  } catch (e) {
    scroller.closest('.row').remove();
  }
}

async function loadTop10() {
  const scroller = buildRow({ title: 'Top 10 This Week', anchor: 'trending' }, { top10: true });
  try {
    const data = await tmdb('/trending/all/week');
    const items = (data.results || [])
      .filter(r => r.poster_path && (r.media_type === 'movie' || r.media_type === 'tv'))
      .slice(0, 10);
    scroller.innerHTML = '';
    items.forEach((item, i) => {
      const wrap = document.createElement('div');
      wrap.className = 'rank-card';
      const num = document.createElement('div');
      num.className = 'rank-num';
      num.textContent = i + 1;
      wrap.appendChild(num);
      wrap.appendChild(makeCard(item));
      num.addEventListener('click', () => openModal(item));
      scroller.appendChild(wrap);
    });
  } catch (e) {
    scroller.closest('.row').remove();
  }
}

/* ─── HERO BILLBOARD ─── */
async function loadHero() {
  try {
    const data = await tmdb('/trending/all/day');
    const items = (data.results || [])
      .filter(r => r.backdrop_path && (r.media_type === 'movie' || r.media_type === 'tv'))
      .slice(0, 5);
    if (!items.length) return;

    heroSlides = items;
    const hero = $('hero');
    hero.classList.remove('empty');
    hero.innerHTML = '';

    items.forEach((item, i) => {
      const title = item.title || item.name;
      const date  = item.release_date || item.first_air_date;
      const m     = matchPct(item.vote_average);
      const isMovie = mediaOf(item) === 'movie';

      const slide = document.createElement('div');
      slide.className = 'hero-slide' + (i === 0 ? ' active' : '');
      slide.innerHTML = `
        <div class="hero-bg" data-path="${esc(item.backdrop_path)}"></div>
        <div class="hero-content">
          <div class="hero-badge"><span class="bolt">●</span> #${i + 1} Trending Today</div>
          <h1 class="hero-title">${esc(title)}</h1>
          <div class="hero-meta">
            ${m ? `<span class="match">${m}% Match</span>` : ''}
            <span>${year(date)}</span>
            <span class="chip">${isMovie ? 'FILM' : 'SERIES'}</span>
            <span>★ ${rating(item.vote_average)}</span>
          </div>
          <p class="hero-overview">${esc(item.overview || 'No description available.')}</p>
          <div class="hero-actions">
            <button class="btn btn-primary hero-play">
              <svg width="22" height="22" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg> Play
            </button>
            <button class="btn btn-ghost hero-list list-btn" data-list-key="${listKey(item)}" aria-label="My List">
              <svg class="ic-plus" width="22" height="22" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
              <svg class="ic-check" width="22" height="22" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>
              My List
            </button>
          </div>
        </div>`;

      slide.querySelector('.hero-play').addEventListener('click', () => openModal(item));
      const listBtn = slide.querySelector('.hero-list');
      paintListBtn(listBtn);
      listBtn.addEventListener('click', () => { toggleMyList(item); popListBtn(listBtn); });
      hero.appendChild(slide);
    });

    const dots = document.createElement('div');
    dots.className = 'hero-dots';
    items.forEach((_, i) => {
      const d = document.createElement('button');
      d.className = 'hero-dot' + (i === 0 ? ' active' : '');
      d.addEventListener('click', () => goToHero(i));
      dots.appendChild(d);
    });
    hero.appendChild(dots);

    paintHero();
    startHeroTimer();
  } catch (e) { console.warn('Hero load failed', e); }
}

// The originals are often 4K. The lite version takes the 1080p size, or 720p if
// TMDB doesn't have that one (it isn't among the sizes they document).
function paintHero() {
  document.querySelectorAll('.hero-bg').forEach(bg => {
    const path = bg.dataset.path;
    const lite = isLite();
    const show = size => { bg.style.backgroundImage = `url('${backdrop(path, size)}')`; };
    if (!lite) { show('original'); return; }
    const img = new Image();
    img.onload  = () => { if (isLite()) show('w1920'); };
    img.onerror = () => { if (isLite()) show('w1280'); };
    img.src = backdrop(path, 'w1920');
  });
}

function goToHero(i) {
  if (i === heroIndex || !heroSlides.length) return;
  const slides = document.querySelectorAll('.hero-slide');
  const dots   = document.querySelectorAll('.hero-dot');
  slides[heroIndex]?.classList.remove('active');
  dots[heroIndex]?.classList.remove('active');
  heroIndex = (i + heroSlides.length) % heroSlides.length;
  slides[heroIndex]?.classList.add('active');
  dots[heroIndex]?.classList.add('active');
  const bg = slides[heroIndex]?.querySelector('.hero-bg');
  if (bg) {
    bg.style.animation = 'none';
    requestAnimationFrame(() => requestAnimationFrame(() => { bg.style.animation = ''; }));
  }
  startHeroTimer();
}

function startHeroTimer() {
  clearInterval(heroTimer);
  heroTimer = setInterval(() => goToHero(heroIndex + 1), 8000);
}

/* ─── GENRES ─── */
async function loadGenres() {
  try {
    const [m, t] = await Promise.all([tmdb('/genre/movie/list'), tmdb('/genre/tv/list')]);
    [...(m.genres || []), ...(t.genres || [])].forEach(g => { genreMap[g.id] = g.name; });
  } catch {}
}

/* ─── MODAL ───
   The modal holds a stack of views: a title (movie/show) or a person. Opening
   from the page starts a fresh stack; opening from inside the modal (a cast
   member, an appearance) pushes onto it and the top-left Back pops it. Each
   pushed level gets its own history entry, so the system/remote Back button
   walks back the same way, and ✕ closes the whole stack.

   Each entry stores its depth (how many steps above the page it sits), so
   closing can always return to the page in one go — even after a reload has
   left us on a stale modal entry (Back from the player in the apps, which
   reload instead of restoring from the bfcache). */
let modalStack  = [];
let titleViewEntry  = null;   // entry each view currently shows, so Back can skip re-rendering
let personViewEntry = null;

const modalIsOpen = () => $('modal-backdrop').classList.contains('open');
const modalDepth  = () => (history.state && history.state.tflixModal) ? (history.state.depth || 1) : 0;
const viewScroll  = kind => $(kind === 'person' ? 'person-scroll' : 'title-scroll');

function openModal(item) { return showModalEntry({ kind: 'title', item }, 'forward'); }
// Opened from a cast member or a search result (el), whose name and photo show while the rest loads
function openPerson(el)  {
  return showModalEntry({
    kind: 'person', id: +el.dataset.id,
    name: el.querySelector('.cast-name').textContent,
    photo: el.querySelector('img.cast-photo')?.src,
  }, 'forward');
}

function modalBack() {
  if (modalStack.length < 2) return;
  modalStack.pop();
  showModalEntry(modalStack[modalStack.length - 1], 'back');
}

async function showModalEntry(entry, dir) {
  const wasOpen = modalIsOpen();
  if (dir === 'forward') {
    if (wasOpen) {
      const prev = modalStack[modalStack.length - 1];
      prev.scrollTop = viewScroll(prev.kind).scrollTop;
      prev.focusEl = window.__knavCurrent ? window.__knavCurrent() : null;
      modalStack.push(entry);
    } else {
      modalStack = [entry];
    }
  }

  // Titles render before the switch; a show's season/episode pickers fill in afterwards
  if (entry.kind === 'title' && titleViewEntry !== entry) {
    titleViewEntry = entry;
    await renderTitle(entry.item);
    if (modalStack[modalStack.length - 1] !== entry) return;   // navigated elsewhere meanwhile
  }

  $('title-view').style.display  = entry.kind === 'title'  ? '' : 'none';
  $('person-view').style.display = entry.kind === 'person' ? '' : 'none';
  $('modal-back').style.display  = modalStack.length > 1 ? '' : 'none';

  if (entry.kind === 'person' && personViewEntry !== entry) {
    personViewEntry = entry;
    renderPerson(entry);
  }

  if (!wasOpen) {
    $('modal-backdrop').classList.add('open');
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';

    // Give the modal its own history entry so the system/remote Back button
    // (phone gesture, TV remote, browser) closes it instead of leaving the page.
    if (!modalDepth()) history.pushState({ tflixModal: true, depth: 1 }, '');
    if (window.__knavModalOpened) window.__knavModalOpened();
  } else if (dir === 'forward') {
    history.pushState({ tflixModal: true, depth: modalDepth() + 1 }, '');
  }

  requestAnimationFrame(() => {
    if (dir === 'back') viewScroll(entry.kind).scrollTop = entry.scrollTop || 0;
    else if (entry.kind === 'title') scrollTitleToDefault();
    else $('person-scroll').scrollTop = 0;
    if (wasOpen && window.__knavModalFocus) window.__knavModalFocus(dir === 'back' ? entry.focusEl : null);
  });
}

// Open scrolled to the title (just above "FILM // Title"); if it all fits, this stays at the top.
// The sections that load later (cast, collection, similar titles) are hidden while
// measuring so the opening scroll is the same with or without them.
function scrollTitleToDefault(smooth = false) {
  const sc = $('title-scroll');
  const from = sc.scrollTop;
  const hc = sc.querySelector('.modal-hero-content');
  const late = ['modal-cast', 'modal-collection', 'modal-similar'].map(id => $(id));
  const shown = late.map(el => el.style.display);
  late.forEach(el => { el.style.display = 'none'; });
  sc.scrollTop = 0;
  const padTop = parseFloat(getComputedStyle(hc).paddingTop) || 0;
  sc.scrollTop = hc.getBoundingClientRect().top - sc.getBoundingClientRect().top + padTop / 2;
  const top = sc.scrollTop;
  late.forEach((el, i) => { el.style.display = shown[i]; });
  if (smooth) { sc.scrollTop = from; sc.scrollTo({ top, behavior: 'smooth' }); }
  else sc.scrollTop = top;
}

async function renderTitle(item) {
  const type    = mediaOf(item);
  const isMovie = type === 'movie';
  const title   = item.title || item.name;
  const date    = item.release_date || item.first_air_date;
  const m       = matchPct(item.vote_average);

  currentModalItem = { ...item, media_type: type };
  $('modal-list-btn').dataset.listKey = listKey(item);
  paintListBtn($('modal-list-btn'));
  paintResume();

  const bg = backdrop(item.backdrop_path) || poster(item.poster_path, 'w780');
  $('modal-backdrop-img').style.backgroundImage = bg ? `url('${bg}')` : 'none';

  $('modal-type').textContent  = isMovie ? '🎬 Film' : '📺 Series';
  $('modal-title').textContent = title;

  $('modal-meta').innerHTML = `
    ${m ? `<span class="match">${m}% Match</span>` : ''}
    <span>${year(date)}</span>
    <span>★ ${rating(item.vote_average)}</span>
    ${isMovie ? '<span id="modal-runtime" class="sk sk-line sk-pulse" aria-hidden="true">2h 10m</span>' : ''}
    ${item.original_language ? `<span class="chip">${esc(item.original_language.toUpperCase())}</span>` : ''}`;

  const genreNames = (item.genre_ids || []).map(id => genreMap[id]).filter(Boolean).slice(0, 4);
  $('modal-genres').innerHTML = genreNames.map(g => `<span class="genre-chip">${esc(g)}</span>`).join('');

  $('modal-overview').textContent = item.overview || 'No description available.';

  const data = fetchTitle(type, item.id, modalWatch()?.season);
  loadCast(type, item.id, data);
  loadRelated(type, item.id, data);

  const tvSel = $('tv-selectors');
  const drEl  = $('modal-release');
  if (isMovie) {
    pickerGen++; tvFilling = false; tvLoad = null;
    tvSel.style.display = 'none';
    drEl.style.display = 'flex';
    loadReleaseBadges(item, data);
    loadRuntime(item.id, data);
  } else {
    tvSel.style.display = 'block';
    drEl.style.display = 'none';
    // The card opens now; the pickers fill in when TMDB answers, and Play waits for them
    tvLoad = loadTvSeasons(item.id, data).then(paintResume);
    paintResume();
  }
}

/* ─── TITLE DATA (modal) ───
   Everything a card waits for comes in one request, so its sections fill in
   together; until then they show placeholders of the same size. Kept for the
   session, trimmed to what the card shows. A show's season is the one its
   pickers open on. */
const titleLoads = {};   // type-id → promise of { runtime, collection, cast, similar }
function fetchTitle(type, id, season = 1) {
  const key = `${type}-${id}`;
  if (!titleLoads[key]) {
    const inSeason = `season/${season}`;
    // aggregate_credits covers every season of a show; credits only the latest
    const extra = type === 'movie' ? 'release_dates,credits,recommendations' : `aggregate_credits,recommendations,${inSeason}`;
    titleLoads[key] = tmdb(`/${type}/${id}?append_to_response=${extra}`).then(d => {
      if (!d || !d.id) throw new Error('title not found');
      const { release_dates, credits, aggregate_credits, recommendations, [inSeason]: episodes, ...details } = d;
      if (type === 'movie') {
        if (release_dates?.results) digitalCache[id] ||= Promise.resolve(earliestReleases(release_dates));
      } else {
        tvDetails[id] = details;
        if (episodes?.episodes) seasonCache[`${id}-${season}`] = episodes;
      }
      return {
        runtime: details.runtime || 0,
        collection: details.belongs_to_collection?.id || 0,
        cast: ((credits || aggregate_credits)?.cast || []).slice(0, 20).map(c => ({
          id: c.id,
          name: c.name,
          photo: poster(c.profile_path, 'w185'),
          character: c.character ?? c.roles?.[0]?.character ?? '',
        })),
        similar: similarEntry(`/${type}/${id}/recommendations`, recommendations, type, id),
      };
    });
    titleLoads[key].catch(() => { delete titleLoads[key]; });   // retry after a failed fetch
  }
  return titleLoads[key];
}

// False once the modal has closed or moved on to another title
const isOpenTitle = (type, id) => currentModalItem?.id === id && currentModalItem.media_type === type;

/* ─── PLACEHOLDERS ─── */
const castSkeleton = `
  <div class="cast-sk" aria-hidden="true">
    <div class="cast-photo"></div>
    <div class="cast-name"><span class="sk sk-line">First Lastname</span></div>
    <div class="cast-character"><span class="sk sk-line">Character</span></div>
  </div>`;
const posterSkeleton = '<div class="skeleton" aria-hidden="true"></div>';
function showSkeletons(el, html, count) {
  el.innerHTML = html.repeat(count);
  el.classList.add('sk-pulse');
}

/* ─── PERSON VIEW (modal) ─── */
const personCache = {};
const fmtLongDate = d => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

function ageBetween(from, to) {
  const a = new Date(from), b = to ? new Date(to) : new Date();
  let age = b.getFullYear() - a.getFullYear();
  if (b.getMonth() < a.getMonth() || (b.getMonth() === a.getMonth() && b.getDate() < a.getDate())) age--;
  return age;
}

// One entry per title (a show can be credited several times), talk/news shows
// left out, best-known first
function personAppearances(p) {
  const byKey = new Map();
  for (const c of p.combined_credits?.cast || []) {
    if (!c.poster_path) continue;
    if ((c.genre_ids || []).some(g => g === 10767 || g === 10763)) continue;
    const key = `${c.media_type}-${c.id}`;
    const seen = byKey.get(key);
    if (seen) { if (c.character && !seen.characters.includes(c.character)) seen.characters.push(c.character); }
    else byKey.set(key, { item: c, characters: c.character ? [c.character] : [] });
  }
  return [...byKey.values()].sort((a, b) => (b.item.vote_count || 0) - (a.item.vote_count || 0));
}

const initialsOf = name => (name || '').split(' ').map(w => w[0]).filter(Boolean).slice(0, 2).join('');

// The small photo, already loaded in the list, sits under the large one until that arrives
function personPhoto(name, large, small) {
  const under = small ? ` style="background:url('${esc(small)}') center/cover"` : '';
  return large || small
    ? `<img class="person-photo" src="${esc(large || small)}" alt="${esc(name)}"${under}>`
    : `<div class="person-photo cast-photo-placeholder">${esc(initialsOf(name))}</div>`;
}

function personSkeleton(entry) {
  const line = width => `<span class="sk sk-line" style="width:${width}"></span>`;
  return `
    <div class="person-hero">
      <div class="person-head">
        ${personPhoto(entry.name, null, entry.photo)}
        <div style="flex:1;min-width:0">
          <h2 class="person-name">${esc(entry.name)}</h2>
          <div class="sk-pulse" aria-hidden="true">
            <div class="person-fact">${line('22rem')}</div>
            <div class="person-fact">${line('15rem')}</div>
          </div>
        </div>
      </div>
      <div class="person-bio sk-pulse" style="display:block" aria-hidden="true">${['100%', '97%', '100%', '94%', '60%'].map(line).join('<br>')}</div>
      <div class="person-bio-more" style="visibility:hidden">Read more</div>
    </div>
    <div class="person-credits">
      <div class="person-section-title">Appearances</div>
      <div class="grid person-grid sk-pulse" aria-hidden="true">${`
        <div>${posterSkeleton}<div class="appearance-role"><span class="sk sk-line">as Character</span></div></div>`.repeat(10)}</div>
    </div>`;
}

async function renderPerson(entry) {
  const el = $('person-content');
  try {
    let p = personCache[entry.id];
    if (!p) {
      el.innerHTML = personSkeleton(entry);
      p = await tmdb(`/person/${entry.id}?append_to_response=combined_credits`);
      if (!p || !p.name) throw new Error('person not found');
      personCache[entry.id] = p;
    }
    if (personViewEntry !== entry) return;   // navigated elsewhere meanwhile

    const apps  = personAppearances(p);
    const photo = poster(p.profile_path, 'h632');
    const bg    = apps.map(a => backdrop(a.item.backdrop_path)).find(Boolean);

    const facts = [];
    if (p.birthday) {
      let born = `Born ${fmtLongDate(p.birthday)}`;
      if (!p.deathday) born += ` (age ${ageBetween(p.birthday)})`;
      if (p.place_of_birth) born += ` · ${p.place_of_birth}`;
      facts.push(born);
    } else if (p.place_of_birth) facts.push(`Born in ${p.place_of_birth}`);
    if (p.deathday) facts.push(`Died ${fmtLongDate(p.deathday)}${p.birthday ? ` (aged ${ageBetween(p.birthday, p.deathday)})` : ''}`);
    const aka = (p.also_known_as || []).filter(n => /^[\p{Script=Latin}\s.'’,-]+$/u.test(n)).slice(0, 4);
    if (aka.length) facts.push(`Also known as: ${aka.join(', ')}`);

    el.innerHTML = `
      <div class="person-hero">
        <div class="person-hero-bg" ${bg ? `style="background-image:url('${bg}')"` : ''}></div>
        <div class="person-head">
          ${personPhoto(p.name, photo, entry.photo)}
          <div>
            <h2 class="person-name">${esc(p.name)}</h2>
            ${facts.map(f => `<div class="person-fact">${esc(f)}</div>`).join('')}
          </div>
        </div>
        <p class="person-bio" id="person-bio">${esc(p.biography || 'No biography available.')}</p>
        <button class="person-bio-more" id="person-bio-more" style="display:none">Read more</button>
      </div>
      ${apps.length ? `
      <div class="person-credits">
        <div class="person-section-title">Appearances<span class="count">${apps.length}</span></div>
        <div class="grid person-grid" id="person-grid"></div>
      </div>` : ''}`;

    const grid = $('person-grid');
    apps.forEach(({ item, characters }) => {
      const wrap = document.createElement('div');
      wrap.appendChild(makeCard(item));
      if (characters.length) {
        const role = document.createElement('div');
        role.className = 'appearance-role';
        role.textContent = `as ${characters.join(' / ')}`;
        wrap.appendChild(role);
      }
      grid.appendChild(wrap);
    });

    const bio = $('person-bio'), more = $('person-bio-more');
    if (bio.scrollHeight > bio.clientHeight + 1) more.style.display = '';
    more.addEventListener('click', () => {
      more.textContent = bio.classList.toggle('expanded') ? 'Show less' : 'Read more';
    });
  } catch {
    if (personViewEntry === entry)
      el.innerHTML = '<div class="empty" style="padding-top:6rem"><h3>Couldn’t load this person</h3><p>Please try again.</p></div>';
  }
}

/* ─── RUNTIME (modal) ─── */
const fmtRuntime = min => {
  const h = Math.floor(min / 60), m = min % 60;
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
};

// Shown only when TMDB knows it (unreleased films often have 0)
async function loadRuntime(id, data) {
  const { runtime } = await data.catch(() => ({}));
  const el = $('modal-runtime');
  if (!el || !isOpenTitle('movie', id)) return;
  if (!(runtime > 0)) { el.remove(); return; }
  el.className = '';
  el.removeAttribute('aria-hidden');
  el.textContent = fmtRuntime(runtime);
}

/* ─── RELEASE DATE BADGES (modal) ─── */
// Theatrical: type 3, else type 2 (limited run). Premieres (type 1) don't count.
// Home: type 4 (digital), else type 5 (physical), else type 6 (TV); the label names
// which one it is. All dates are the earliest across every region.
const RELEASE_BADGES = {
  theatrical: [
    { types: [3, 2], future: 'Theatrical Release', past: 'Theatrically Released' },
  ],
  home: [
    { types: [DIGITAL_TYPE], future: 'Digital Release',  past: 'Digitally Released' },
    { types: [5],            future: 'Physical Release', past: 'Physically Released' },
    { types: [6],            future: 'TV Release',       past: 'Aired on TV' },
  ],
};

// noneCls: dr-none (grey) or dr-missing (red) when no date exists
function paintReleaseBadge(el, dates, options, noneText, noneCls) {
  for (const opt of options) {
    const date = opt.types.map(t => dates[t]).find(Boolean);
    if (!date) continue;
    const future = new Date(date) > new Date();
    el.className = `dr-badge ${future ? 'dr-future' : 'dr-available'}`;
    el.innerHTML = `<span class="dr-dot"></span>${future ? opt.future : opt.past} · ${fmtShortDate(date)}`;
    return;
  }
  el.className = `dr-badge ${noneCls}`;
  el.innerHTML = `<span class="dr-dot"></span>${noneText}`;
}

async function loadReleaseBadges(item, data) {
  const box = $('modal-release');
  const th = $('modal-theatrical-release');
  const dg = $('modal-digital-release');
  // Placeholders hold the likely text, unseen, so they're about the size of the real badges
  const future = new Date(item.release_date) > new Date();
  const likely = ([opt]) => `<span class="dr-dot"></span>${future ? opt.future : opt.past} · ${fmtShortDate(item.release_date || '2000-09-30')}`;
  for (const [el, options] of [[th, RELEASE_BADGES.theatrical], [dg, RELEASE_BADGES.home]]) {
    el.style.display = '';
    el.className = 'dr-badge dr-loading';
    el.innerHTML = likely(options);
  }
  box.classList.add('sk-pulse');
  box.setAttribute('aria-hidden', 'true');
  let dates = null;
  try {
    if (!digitalCache[item.id]) await data;   // brings them along
    dates = await fetchReleaseDates(item.id);
  } catch {}
  if (!isOpenTitle('movie', item.id)) return;
  box.classList.remove('sk-pulse');
  box.removeAttribute('aria-hidden');
  if (!dates) { for (const el of [th, dg]) el.style.display = 'none'; return; }
  paintReleaseBadge(th, dates, RELEASE_BADGES.theatrical, 'No Theatrical Release Date', 'dr-none');
  paintReleaseBadge(dg, dates, RELEASE_BADGES.home, 'No Digital Release Date', 'dr-missing');
}

/* ─── CAST (modal) ─── */
async function loadCast(type, id, data) {
  const wrap = $('modal-cast');
  const sc   = $('cast-scroller');
  showSkeletons(sc, castSkeleton, 9);
  sc.scrollLeft = 0;
  wrap.style.display = '';

  const { cast = [] } = await data.catch(() => ({}));
  if (!isOpenTitle(type, id)) return;
  sc.classList.remove('sk-pulse');
  if (!cast.length) wrap.style.display = 'none';
  sc.innerHTML = cast.map(c => `
    <div class="cast-member" data-id="${c.id}">
      ${c.photo
        ? `<img class="cast-photo" src="${c.photo}" alt="${esc(c.name)}" loading="lazy">`
        : `<div class="cast-photo cast-photo-placeholder">${esc(initialsOf(c.name))}</div>`}
      <div class="cast-name">${esc(c.name)}</div>
      ${c.character ? `<div class="cast-character">${esc(c.character)}</div>` : ''}
    </div>`).join('');
}

{
  const sc = $('cast-scroller');
  const castWrap = $('modal-cast').querySelector('.cast-wrap');
  // Measured on hover (when the arrows would show), as the view may be hidden when the cast loads
  castWrap.addEventListener('mouseenter', () => castWrap.classList.toggle('static', sc.scrollWidth <= sc.clientWidth + 1));
  sc.addEventListener('click', e => {
    const m = e.target.closest('.cast-member');
    if (m && m.dataset.id) openPerson(m);
  });
  const step = () => Math.max(sc.clientWidth * 0.82, 200);
  $('modal-cast').querySelector('.arrow.left').addEventListener('click', () => sc.scrollBy({ left: -step(), behavior: 'smooth' }));
  $('modal-cast').querySelector('.arrow.right').addEventListener('click', () => sc.scrollBy({ left:  step(), behavior: 'smooth' }));
}

/* ─── SIMILAR TITLES AND COLLECTION (modal) ───
   Similar: TMDB's recommendations (what people who liked this also watched)
   match far better than /similar (shared genres and keywords), which only fills
   in when a title has no recommendations. Opening one pushes it like a cast
   member. Movies already in the collection are left out, and when that (or
   missing posters) leaves fewer than 20, TMDB's second page tops it up.

   Collection: a movie in a TMDB collection (a franchise or series of films)
   lists every film in it with a date, oldest first, the open one ringed. Shows
   have none, nor do most movies, so it gets no placeholder: it sits above the
   similar titles, whose placeholders stay until both are known. */
const collectionCache = {};

// path: the list it came from; more: whether that has a second page still to fetch
function similarEntry(path, data, type, id) {
  return {
    path,
    more: (data?.total_pages || 1) > 1,
    items: (data?.results || [])
      .filter(r => r.poster_path && r.id !== id)
      .map(r => ({ ...r, media_type: r.media_type || type })),
  };
}

async function similarTitles(type, id, title, leaveOut) {
  if (!title.similar.items.length && title.similar.path.endsWith('/recommendations')) {
    const path = `/${type}/${id}/similar`;
    title.similar = similarEntry(path, await tmdb(path), type, id);
  }
  const entry = title.similar;
  const kept = () => entry.items.filter(r => !leaveOut.has(r.id));
  if (kept().length < 20 && entry.more) {
    entry.more = false;
    try {
      const { items } = similarEntry(entry.path, await tmdb(`${entry.path}?page=2`), type, id);
      const seen = new Set(entry.items.map(r => r.id));
      entry.items.push(...items.filter(r => !seen.has(r.id)));
    } catch {}
  }
  return kept().slice(0, 20);
}

async function fetchCollection(cid) {
  if (!collectionCache[cid]) {
    const d = await tmdb(`/collection/${cid}`);
    if (!d || !Array.isArray(d.parts)) throw new Error('collection not found');
    // Films with no date yet are mostly rumours, so they're left out
    collectionCache[cid] = {
      name: d.name || 'Collection',
      parts: d.parts.filter(x => x.release_date)
        .sort((a, b) => a.release_date.localeCompare(b.release_date))
        .map(x => ({ ...x, media_type: 'movie' })),
    };
  }
  return collectionCache[cid];
}

async function loadRelated(type, id, data) {
  const colWrap = $('modal-collection'), colGrid = $('collection-grid');
  const simWrap = $('modal-similar'),    simGrid = $('similar-grid');
  colWrap.style.display = 'none';
  colGrid.innerHTML = '';
  showSkeletons(simGrid, posterSkeleton, 10);
  simWrap.style.display = '';

  const title = await data.catch(() => null);
  let parts = [], name = '', similar = [];
  if (title?.collection) {
    try {
      const col = await fetchCollection(title.collection);
      if (col.parts.length > 1) ({ name, parts } = col);
    } catch {}
  }
  if (title) {
    try { similar = await similarTitles(type, id, title, new Set(parts.map(x => x.id))); } catch {}
  }
  if (!isOpenTitle(type, id)) return;

  if (parts.length) {
    $('collection-name').textContent = name;
    colGrid.replaceChildren(...parts.map(x => {
      const card = makeCard(x);
      if (x.id === id) {
        card.classList.add('is-current');
        card.querySelector('.card-badge').textContent = 'Viewing';
      }
      return card;
    }));
    colWrap.style.display = '';
  }
  simGrid.classList.remove('sk-pulse');
  simGrid.replaceChildren(...similar.map(it => makeCard(it)));
  if (!similar.length) simWrap.style.display = 'none';
}

// The open movie's card does nothing (its My List button still works)
$('collection-grid').addEventListener('click', e => {
  if (e.target.closest('.card.is-current') && !e.target.closest('.card-add')) e.stopPropagation();
}, true);

const seasonCache = {};

async function loadTvSeasons(id, data) {
  const gen = ++pickerGen;
  tvFilling = true;
  try { await fillTvPickers(id, gen, data); }
  finally { if (gen === pickerGen) tvFilling = false; }
}

async function fillTvPickers(id, gen, data) {
  const seasonSel  = $('season-select');
  const episodeSel = $('episode-select');
  seasonSel.innerHTML  = '<option>Loading…</option>';
  episodeSel.innerHTML = '<option>Loading…</option>';
  const watch = modalWatch();

  try {
    // The season the card opens on comes with the rest of the card's data
    if (!tvDetails[id] || !seasonCache[`${id}-${watch?.season || 1}`]) await data;
    if (gen !== pickerGen) return;
    const seasons = (tvDetails[id].seasons || []).filter(s => s.season_number > 0);
    seasonSel.innerHTML = seasons.map(s =>
      `<option value="${s.season_number}" data-eps="${s.episode_count}">Season ${s.season_number} &nbsp;·&nbsp; ${s.episode_count} ep</option>`
    ).join('') || '<option value="1">Season 1</option>';

    seasonSel.replaceWith(seasonSel.cloneNode(true));
    const freshSel = $('season-select');
    freshSel.addEventListener('change', () => { tvLoad = updateEpisodes(id, ++pickerGen).then(paintResume); });
    // Open on the episode the user is up to
    if (watch && [...freshSel.options].some(o => +o.value === watch.season)) freshSel.value = watch.season;
    await updateEpisodes(id, gen);
    if (gen !== pickerGen) return;
    if (watch && +freshSel.value === watch.season && [...episodeSel.options].some(o => +o.value === watch.episode))
      episodeSel.value = watch.episode;
  } catch {
    if (gen !== pickerGen) return;
    $('season-select').innerHTML = '<option value="1">Season 1</option>';
    await updateEpisodes(id, gen);
  }
}

function fmtDate(d) {
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt)) return '';
  return dt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

async function updateEpisodes(tvId, gen = pickerGen) {
  const sel = $('season-select');
  const seasonNum = parseInt(sel.value || 1);
  const opt = sel.options[sel.selectedIndex];
  const eps = parseInt(opt?.dataset?.eps || 24);
  const epSel = $('episode-select');
  epSel.innerHTML = '<option>Loading…</option>';

  const cacheKey = `${tvId}-${seasonNum}`;
  try {
    let data = seasonCache[cacheKey];
    if (!data && tvId) { data = await tmdb(`/tv/${tvId}/season/${seasonNum}`); seasonCache[cacheKey] = data; }
    if (gen !== pickerGen) return;
    const episodes = data?.episodes || [];
    if (episodes.length) {
      epSel.innerHTML = episodes.map(ep => {
        const date = fmtDate(ep.air_date);
        const dateStr = date ? `  &nbsp;·&nbsp;  ${date}` : '';
        // Left out when TMDB doesn't know it (often 0 or missing before an episode airs)
        const timeStr = ep.runtime > 0 ? `  &nbsp;·&nbsp;  ${fmtRuntime(ep.runtime)}` : '';
        return `<option value="${ep.episode_number}">Ep ${ep.episode_number}${dateStr}${timeStr}</option>`;
      }).join('');
    } else { throw new Error('no episodes'); }
  } catch {
    if (gen !== pickerGen) return;
    epSel.innerHTML = Array.from({ length: eps }, (_, i) => `<option value="${i+1}">Episode ${i+1}</option>`).join('');
  }
}

$('modal-watch-btn').addEventListener('click', async () => {
  const item = currentModalItem;
  if (!item) return;
  // A show's pickers may still be filling in; play what they settle on
  if (tvLoad && mediaOf(item) === 'tv') {
    await tvLoad;
    if (currentModalItem !== item || !modalIsOpen()) return;
  }
  const s = parseInt($('season-select')?.value  || 1);
  const e = parseInt($('episode-select')?.value || 1);
  const watch = modalWatch();
  const startAt = watch && modalOnWatchEpisode(watch) ? resumeTime(watch) : 0;
  window.location.href = playerUrl(currentModalItem, s, e, startAt);
});
$('episode-select').addEventListener('change', paintResume);

$('modal-close').addEventListener('click', closeModal);
$('modal-backdrop').addEventListener('click', e => { if (e.target === $('modal-backdrop')) closeModal(); });
// One step back within the page; false when there was nothing to step out of.
// Esc uses it, and so does the Android app's Back button, which falls back to
// the page history (the card's own entries) when this returns false.
window.__tflixBack = () => {
  if (drawerIsOpen()) closeDrawer();
  else if (serverMenu.classList.contains('open')) { serverMenu.classList.remove('open'); window.__knavFocus(serverBtn); }
  else if (accountMenu.classList.contains('open')) { accountMenu.classList.remove('open'); window.__knavFocus($('account-btn')); }
  else if (authIsOpen()) closeAuth();
  else if (modalIsOpen()) return window.__knavModalEscape();   // key navigation: from a card's content back to Play
  else if ($('search-results-section').classList.contains('visible')) {
    goHome();
    window.__knavFocus(searchInput);
  }
  else return false;
  return true;
};
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !window.__tflixBack()) closeModal();
});
// Go through history so the pushed entry is consumed; popstate below does the actual step back
$('modal-back').addEventListener('click', () => history.back());

function closeModal() {
  if (!modalIsOpen()) return;
  $('modal-backdrop').classList.remove('open');
  document.body.style.overflow = '';
  document.documentElement.style.overflow = '';
  currentModalItem = null;
  modalStack = [];
  titleViewEntry = personViewEntry = null;
  if (window.__knavModalClosed) window.__knavModalClosed();
  // Unwind whatever modal history entries remain, so the next Back leaves
  // the page instead of having to be pressed once per card.
  const depth = modalDepth();
  if (depth) history.go(-depth);
}

window.addEventListener('popstate', () => {
  if (modalIsOpen()) {
    if (modalStack.length > 1) modalBack();
    else closeModal();
  } else if (modalDepth()) {
    history.go(-modalDepth());   // stale entry left from before a reload: skip back to the page
  }
});

/* ─── SEARCH ─── */
let searchTimer;
const searchWrap  = $('search-wrap');
const searchInput = $('search');
const clearBtn    = $('search-clear');

$('search-toggle').addEventListener('click', () => {
  const q = searchInput.value.trim();
  if (q) { clearTimeout(searchTimer); doSearch(q); }
  else searchInput.focus();
});

searchInput.addEventListener('input', () => {
  const q = searchInput.value.trim();
  clearBtn.classList.toggle('visible', q.length > 0);
  clearTimeout(searchTimer);
  if (!q) { resetSearch(); return; }
  searchTimer = setTimeout(() => doSearch(q), 280);
});

searchInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    clearTimeout(searchTimer);
    const q = searchInput.value.trim();
    if (q) doSearch(q);
  }
});

searchInput.addEventListener('focus', () => {
  clearBtn.classList.toggle('visible', searchInput.value.trim().length > 0);
});

// Empties the box and drops a search still waiting on its debounce
function clearSearchBox() {
  clearTimeout(searchTimer);
  searchInput.value = '';
  clearBtn.classList.remove('visible');
}

clearBtn.addEventListener('click', () => {
  clearSearchBox();
  resetSearch();
  searchInput.focus();
});

function resetSearch() {
  $('search-results-section').classList.remove('visible');
  $('main').style.display = '';
  $('hero').style.display = heroSlides.length ? '' : 'none';
  searchResults = [];
  searchPeople = [];
  currentFilter = 'all';
  document.querySelectorAll('.filter-tab').forEach(t => t.classList.toggle('active', t.dataset.filter === 'all'));
}

async function doSearch(q) {
  $('search-results-section').classList.add('visible');
  $('main').style.display = 'none';
  $('hero').style.display = 'none';
  $('search-term').textContent = `"${q}"`;
  const grid = $('search-grid');
  const people = currentFilter === 'person';
  grid.classList.toggle('people-grid', people);
  showSkeletons(grid, people ? castSkeleton : posterSkeleton, 20);
  $('sr-people').hidden = $('sr-titles-label').hidden = true;
  $('search-empty').style.display = 'none';
  $('search-count').textContent = '';
  window.scrollTo({ top: 0 });
  document.querySelectorAll('.nav-link, .drawer-link').forEach(l => l.classList.toggle('active', l.dataset.nav === 'home'));

  try {
    const [p1, p2, p3] = await Promise.all([
      tmdb(`/search/multi?query=${encodeURIComponent(q)}&include_adult=false&page=1`),
      tmdb(`/search/multi?query=${encodeURIComponent(q)}&include_adult=false&page=2`),
      tmdb(`/search/multi?query=${encodeURIComponent(q)}&include_adult=false&page=3`),
    ]);
    const all = [...(p1.results||[]), ...(p2.results||[]), ...(p3.results||[])];
    const seen = new Set();
    const unique = all.filter(r => {
      const key = `${r.media_type}-${r.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    searchResults = unique.filter(r => r.media_type === 'movie' || r.media_type === 'tv');
    // People without a photo are mostly obscure crew: they'd only clutter the results
    searchPeople = unique.filter(r => r.media_type === 'person' && r.profile_path);
    renderSearchResults();
  } catch {
    grid.innerHTML = '';
    grid.classList.remove('sk-pulse');
    $('search-empty').style.display = 'block';
  }
}

const PEOPLE_IN_ALL = 6;   // people shown above the titles under "All"
const countText = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function personCard(p) {
  return `
    <button class="person-card" type="button" data-id="${p.id}">
      <img class="cast-photo" src="${poster(p.profile_path, 'w185')}" alt="" loading="lazy">
      <span class="cast-name">${esc(p.name)}</span>
      ${p.known_for_department ? `<span class="cast-character">${esc(p.known_for_department)}</span>` : ''}
    </button>`;
}

function renderSearchResults() {
  const grid = $('search-grid');
  grid.innerHTML = '';
  grid.classList.remove('sk-pulse');
  const peopleTab = currentFilter === 'person';
  grid.classList.toggle('people-grid', peopleTab);
  const showRow = currentFilter === 'all' && searchPeople.length > 0;
  $('sr-people').hidden = !showRow;
  $('people-row').innerHTML = showRow ? searchPeople.slice(0, PEOPLE_IN_ALL).map(personCard).join('') : '';
  $('people-row').scrollLeft = 0;

  if (peopleTab) {
    $('sr-titles-label').hidden = true;
    $('search-count').textContent = countText(searchPeople.length, 'person', 'people');
    $('search-empty-title').textContent = 'No people found';
    $('search-empty').style.display = searchPeople.length ? 'none' : 'block';
    grid.innerHTML = searchPeople.map(personCard).join('');
    return;
  }

  const filtered = currentFilter === 'all'
    ? searchResults
    : searchResults.filter(r => r.media_type === currentFilter);
  $('search-count').textContent = countText(filtered.length, 'title', 'titles')
    + (showRow ? ` · ${countText(searchPeople.length, 'person', 'people')}` : '');
  $('sr-titles-label').hidden = !(showRow && filtered.length);
  $('search-empty-title').textContent = 'No titles found';
  $('search-empty').style.display = filtered.length || showRow ? 'none' : 'block';
  filtered.forEach(item => grid.appendChild(makeCard(item)));
}

$('search-results-section').addEventListener('click', e => {
  const card = e.target.closest('.person-card');
  if (card) openPerson(card);
});

document.querySelectorAll('.filter-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    currentFilter = tab.dataset.filter;
    document.querySelectorAll('.filter-tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    renderSearchResults();
  });
});

/* ─── MY LIST ───
   Saved titles keyed "movie_550" / "tv_1399". Signed out, they live in
   localStorage; signed in (and verified), in one Firestore doc —
   users/{uid} → { list: { key: entry } } — so loading the whole list is a
   single read. Entries keep the TMDB fields makeCard/openModal use, so the
   row renders without refetching anything. The row and its nav link only
   show while the list has something in it. */
const LIST_ICONS = `
  <svg class="ic-plus" width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
  <svg class="ic-check" width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>`;

let myList = readLocalList();   // key -> entry, from whichever store is active
let myListRef = null;           // the user's Firestore doc while synced, else null
let myListUnsub = null;
let myListScroller = null;

/* Signed in, both account rows hold skeletons until the account's doc is in, so
   they don't push the page down when it comes. A row that was empty last time
   stays hidden instead; not known yet means skeletons. */
const ROWS_KEY = 'tflix_account_rows';   // localStorage: { mylist, watching }, 1 or 0 for had titles
let rowsPending = !!localStorage.getItem(SIGNED_IN_KEY);

function showPendingRow(scroller, name) {
  scroller.closest('.row').hidden = readJsonStore(ROWS_KEY)[name] === 0;
}

// The account's titles are in, or aren't coming: show what there is
function settleRows() {
  if (!rowsPending) return;
  rowsPending = false;
  renderMyList();
  renderWatching();
}

function listKey(item) { return `${mediaOf(item)}_${item.id}`; }

function listEntry(item) {
  const e = { media_type: mediaOf(item), addedAt: Date.now() };
  for (const f of TITLE_FIELDS) if (item[f] != null) e[f] = item[f];
  return e;
}

function readLocalList() {
  try { return JSON.parse(localStorage.getItem(MYLIST_KEY)) || {}; } catch { return {}; }
}

function saveLocalList(list) {
  if (Object.keys(list).length) localStorage.setItem(MYLIST_KEY, JSON.stringify(list));
  else localStorage.removeItem(MYLIST_KEY);
}

function toggleMyList(item) {
  const key = listKey(item);
  const adding = !myList[key];
  const next = { ...myList };
  if (adding) next[key] = listEntry(item); else delete next[key];
  if (myListRef) {
    // A rejected write is rolled back by the snapshot listener
    writeRemoteList({ [key]: adding ? next[key] : fb.f.deleteField() })
      .catch(() => toast("Couldn't update My List, try again"));
  } else {
    saveLocalList(next);
  }
  setMyList(next);
  toast(adding ? 'Added to My List' : 'Removed from My List');
}

// Merges into the list map, touching only the given keys
function writeRemoteList(changes) {
  return fb.f.setDoc(myListRef, { list: changes }, { merge: true });
}

// Follows the signed-in user's list, or falls back to the local one
function startListSync() {
  const uid = canSync(authUser) ? authUser.uid : null;
  if (myListRef && myListRef.id === uid) return;
  if (myListUnsub) myListUnsub();
  myListUnsub = myListRef = null;
  setSyncUid(uid);
  watchRemote = {};
  if (!uid) { rowsPending = false; setMyList(readLocalList()); refreshWatching(); return; }

  myListRef = fb.f.doc(fb.db, 'users', uid);
  let first = true;
  myListUnsub = fb.f.onSnapshot(myListRef, snap => {
    const data = (snap.exists() && snap.data()) || {};
    const remote = data.list || {};
    watchRemote = data.watching || {};
    rowsPending = false;
    setMyList(remote);
    refreshWatching();
    // Offline, Firestore reports an empty doc: that says nothing about the account
    if (!snap.metadata.fromCache)
      writeJsonStore(ROWS_KEY, { mylist: Object.keys(remote).length ? 1 : 0, watching: watchingRowEntries().length ? 1 : 0 });
    if (first) { first = false; mergeLocalList(remote); flushWatching(); }
  }, err => {
    console.warn('My List sync failed', err);
    settleRows();
    toast("Couldn't load My List");
  });
}

// Titles saved and progress made while signed out only join the account if the
// user says so (it may be someone else's device)
let pendingMerge = null;

function clearLocalTitles() {
  saveLocalList({});
  writeJsonStore(WATCH_KEY, {});
}

function mergeRow(e, extra) {
  const src = poster(e.poster_path, 'w92');
  return `<div class="merge-item">
    ${src ? `<img class="merge-poster" src="${src}" alt="" loading="lazy">` : '<div class="merge-poster"></div>'}
    <div>
      <div class="merge-title">${esc(e.title || e.name || 'Untitled')}</div>
      <div class="merge-meta">${year(e.release_date || e.first_air_date)} · ${e.media_type === 'tv' ? 'Series' : 'Film'}${extra}</div>
    </div>
  </div>`;
}

function mergeLocalList(remote) {
  const list = Object.fromEntries(Object.entries(readLocalList()).filter(([k]) => !remote[k]));
  const progress = Object.fromEntries(Object.entries(readJsonStore(WATCH_KEY))
    .filter(([k, e]) => (e.updatedAt || 0) > (watchRemote[k]?.updatedAt || 0)));
  const n = Object.keys(list).length, w = Object.keys(progress).length;
  if (!n && !w) { clearLocalTitles(); return; }
  pendingMerge = { list, progress };
  $('auth-title').textContent = w
    ? `Add ${n + w} title${n + w !== 1 ? 's' : ''} to your account?`
    : `Add ${n} title${n !== 1 ? 's' : ''} to your list?`;
  $('auth-sub').textContent = 'You saved these on this device before signing in.';
  $('merge-add').textContent = w ? 'Add to my account' : 'Add to my list';
  const newestFirst = (x, y) => (y.addedAt || y.updatedAt || 0) - (x.addedAt || x.updatedAt || 0);
  const listRows = Object.values(list).sort(newestFirst).map(e => mergeRow(e, ''));
  const progressRows = Object.values(progress).sort(newestFirst)
    .map(e => mergeRow(e, e.media_type === 'tv' ? ` · S${Number(e.season)} E${Number(e.episode)}` : ''));
  $('merge-list').innerHTML = (n && w)
    ? ['<div class="merge-heading">My List</div>', ...listRows, '<div class="merge-heading">Continue Watching</div>', ...progressRows].join('')
    : [...listRows, ...progressRows].join('');
  showAuth('merge');
}

$('merge-add').addEventListener('click', () => {
  const add = pendingMerge;
  closeAuth();
  if (!add || !myListRef) return;
  // Each title replaces its whole entry, so none keeps fields from an older one
  const changes = {}, paths = [];
  for (const [field, titles] of [['list', add.list], ['watching', add.progress]]) {
    if (!Object.keys(titles).length) continue;
    changes[field] = titles;
    for (const key of Object.keys(titles)) paths.push(new fb.f.FieldPath(field, key));
  }
  fb.f.setDoc(myListRef, changes, { mergeFields: paths }).then(() => {
    clearLocalTitles();
    toast(changes.watching ? 'Added to your account' : 'Added to My List');
  }, () => toast("Couldn't add your saved titles"));
});

$('merge-discard').addEventListener('click', () => {
  clearLocalTitles();
  closeAuth();
});

function setMyList(list) {
  myList = list;
  renderMyList();
  refreshAiringRow();
}

function paintListBtn(btn) {
  const on = !!myList[btn.dataset.listKey];
  btn.classList.toggle('added', on);
  btn.title = on ? 'Remove from My List' : 'Add to My List';
}

// Adding the first title (or removing the last) shows/hides the My List row,
// shifting every row below it; scroll by the same amount so `el` stays put
function keepInView(el, change) {
  const top = el.getBoundingClientRect().top;
  change();
  if (el.isConnected && el.getClientRects().length)
    window.scrollBy({ top: el.getBoundingClientRect().top - top, behavior: 'instant' });
}

function popListBtn(btn) {
  btn.classList.remove('pop');
  void btn.offsetWidth;   // restart the animation on quick repeat clicks
  btn.classList.add('pop');
  btn.addEventListener('animationend', () => btn.classList.remove('pop'), { once: true });
}

function renderMyList() {
  const entries = Object.values(myList).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  // While the account loads, the link shows if the list had titles last time
  $('nav-mylist').hidden = $('drawer-mylist').hidden = rowsPending ? readJsonStore(ROWS_KEY).mylist !== 1 : !entries.length;
  if (myListScroller && rowsPending) showPendingRow(myListScroller, 'mylist');
  else if (myListScroller) {
    myListScroller.closest('.row').hidden = !entries.length;
    // Reuse the cards already there so the row keeps its scroll position and focus
    const cards = new Map([...myListScroller.children].map(c => [c.dataset.key, c]));
    myListScroller.replaceChildren(...entries.map(e => cards.get(listKey(e)) || makeCard(e)));
  }
  document.querySelectorAll('[data-list-key]').forEach(paintListBtn);
  updateActiveNav();
}

function loadMyListRow() {
  myListScroller = buildRow({ title: 'My List', anchor: 'mylist' });
  renderMyList();
}

$('modal-list-btn').addEventListener('click', () => {
  if (!currentModalItem) return;
  toggleMyList(currentModalItem);
  popListBtn($('modal-list-btn'));
});

/* ─── CONTINUE WATCHING ───
   The stream page records progress (assets/watching.js has the storage). This
   shows it: a row below My List whose cards go straight to the player, and
   Resume in the title modal. The row reads the same Firestore doc as My List,
   so it costs no extra read. Shows that are caught up stay out of the row
   until TMDB says a newer episode has aired. */
let watching = {};        // key -> entry, what's on screen
let watchRemote = {};     // what the account has, before queued changes
let watchScroller = null;
const caughtUpChecked = new Set();

function refreshWatching() {
  const uid = myListRef?.id || syncUid();
  watching = uid ? overlayQueue(watchRemote, readJsonStore(watchQueueKey(uid))) : readJsonStore(WATCH_KEY);
  renderWatching();
  paintResume();
  checkCaughtUp();
}

function sendWatching(key, item) {
  return writeWatching(fb.f, myListRef, key, item);
}

// Whatever a closed tab or a failed write left behind. Anything the account
// has a newer version of is out of date, so it's dropped instead.
function flushWatching() {
  if (!myListRef) return;
  const uid = myListRef.id;
  for (const [key, item] of Object.entries(readJsonStore(watchQueueKey(uid)))) {
    if ((watchRemote[key]?.updatedAt || 0) > item.updatedAt) { clearQueued(uid, key, item.updatedAt); continue; }
    sendWatching(key, item).then(() => clearQueued(uid, key, item.updatedAt),
                                 err => console.warn('Progress not synced yet', err));
  }
}

function saveWatching(key, entry) {
  const uid = myListRef?.id || syncUid();
  storeWatching(uid, key, entry);
  refreshWatching();
  if (myListRef) flushWatching();
}

function removeWatching(key) {
  saveWatching(key, null);
  toast('Removed from Continue Watching');
}

const resumeTime = e => e.time >= WATCH_MIN_RESUME ? e.time : 0;
const resumeUrl  = e => playerUrl(e, e.season, e.episode, resumeTime(e));
// What a card shows, so it's only made again when that changes
const watchSig   = e => `${e.season}-${e.episode}-${e.time || 0}-${e.duration || 0}-${isTVMode()}`;

function watchCardExtras(e) {
  const pct = e.duration ? Math.min(100, Math.max(0, e.time / e.duration * 100)) : 0;
  return `
    ${pct ? `<div class="card-progress"><span style="width:${pct.toFixed(1)}%"></span></div>` : ''}
    ${isTVMode() ? `<div class="card-bar">
      <button class="card-details" type="button"><svg width="11" height="11" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3.5" stroke-linecap="round"><path d="M12 11v9M12 4.5v.01"/></svg>Info</button>
      <button class="card-remove" type="button" aria-label="Remove from Continue Watching"><svg width="10" height="10" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3.5" stroke-linecap="round"><path d="M5 5l14 14M19 5L5 19"/></svg>Remove</button>
    </div>` : `<button class="card-remove" type="button" title="Remove from Continue Watching" aria-label="Remove from Continue Watching">
      <svg width="12" height="12" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
    </button>`}`;
}

const watchingRowEntries = () => Object.values(watching).filter(e => e.status !== 'caughtup');

function renderWatching() {
  if (!watchScroller) return;
  if (rowsPending) { showPendingRow(watchScroller, 'watching'); return; }
  const entries = watchingRowEntries().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  watchScroller.closest('.row').hidden = !entries.length;
  // Reuse unchanged cards so the row keeps its scroll position and focus, and
  // leave the row alone if nothing moved, as that would restart a hovered card
  const current = [...watchScroller.children];
  const cards = new Map(current.map(c => [c.dataset.key, c]));
  const next = entries.map(e => {
    const card = cards.get(listKey(e));
    return card && card.dataset.sig === watchSig(e) ? card : makeCard(e, { watch: e });
  });
  if (next.length !== current.length || next.some((c, i) => c !== current[i])) watchScroller.replaceChildren(...next);
}

function loadWatchingRow() {
  watchScroller = buildRow({ title: 'Continue Watching', anchor: 'continue' });
  refreshWatching();
}

// A new episode of a caught-up show puts it back in the row, on that episode
async function checkCaughtUp() {
  const due = Object.entries(watching).filter(([k, e]) => e.status === 'caughtup' && !caughtUpChecked.has(k));
  if (!due.length) return;
  due.forEach(([k]) => caughtUpChecked.add(k));
  await mapLimit(due, 6, async ([key, e]) => {
    try {
      let details = tvDetails[e.id];
      if (!details) { details = await tmdb(`/tv/${e.id}`); tvDetails[e.id] = details; }
      const last = details.last_episode_to_air;
      if (!last || watching[key]?.updatedAt !== e.updatedAt) return;
      let next = null;
      if (last.season_number > e.season) next = { season: e.season + 1, episode: 1 };
      else if (last.season_number === e.season && last.episode_number > e.episode) next = { season: e.season, episode: e.episode + 1 };
      if (next) saveWatching(key, { ...e, ...next, status: 'watching', updatedAt: Date.now() });
    } catch (err) { console.warn('Could not check for new episodes', err); }
  });
}

// Title modal: Resume when the selected episode is the one the user is up to
function modalWatch() {
  if (!currentModalItem) return null;
  const e = watching[listKey(currentModalItem)];
  return e && e.status !== 'caughtup' ? e : null;
}
function modalOnWatchEpisode(e) {
  return mediaOf(currentModalItem) === 'movie' || tvFilling ||   // still filling: they open on it
    (+$('season-select').value === e.season && +$('episode-select').value === e.episode);
}
function paintResume() {
  const e = modalWatch();
  const on = e && modalOnWatchEpisode(e);
  $('modal-watch-label').textContent = !on ? 'Play' : e.media_type === 'tv' ? `Resume S${Number(e.season)} E${Number(e.episode)}` : 'Resume';
}

// Back from the player can restore this page as it was, so it may be out of
// date; progress can also change in another tab or come online later
window.addEventListener('pageshow', e => { if (e.persisted) { refreshWatching(); flushWatching(); } });
window.addEventListener('storage', e => {
  if (!e.key || e.key === WATCH_KEY || e.key.startsWith('tflix_watching_queue_')) refreshWatching();
});
window.addEventListener('online', flushWatching);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { refreshWatching(); flushWatching(); } });

/* ─── ACCOUNT ───
   Firebase Auth (email + password) behind one "Username or email" field.
   A username signs in as <username>@USER_DOMAIN, an address that never gets
   mail, so only accounts made with a real email can reset their password.
   Email accounts must verify before My List syncs (the Firestore rules
   enforce the same). The SDK only loads when someone opens the account
   button, or on page load if this browser was signed in last time. */
const accountMenu = $('account-menu');

let fb = null;          // { a: auth module, f: firestore module, auth, db }
let fbLoading = null;
let authUser = null;
let authMode = 'signin';
let authView = null;    // 'form' | 'verify' | 'merge' while the dialog is open

const accountName = u => isUsernameAccount(u) ? u.email.split('@')[0] : u.email;
const authIsOpen  = () => $('auth-backdrop').classList.contains('open');

// Emails get a "Continue" link back to the site; that needs the domain to be
// authorized in Firebase, so fall back to the plain email if it isn't
const withContinueLink = send => send({ url: location.origin + '/' }).catch(err =>
  (err && String(err.code).includes('continue-uri')) ? send(undefined) : Promise.reject(err));

function ensureFirebase() {
  return fbLoading ||= (async () => {
    const base = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;
    const [{ initializeApp }, a, f] = await Promise.all([
      import(`${base}/firebase-app.js`),
      import(`${base}/firebase-auth.js`),
      import(`${base}/firebase-firestore.js`),
    ]);
    const app = initializeApp(FIREBASE_CONFIG);
    fb = { a, f, auth: a.getAuth(app), db: f.getFirestore(app) };
    a.onAuthStateChanged(fb.auth, onAuthChange);
    await fb.auth.authStateReady();
  })().catch(err => { fbLoading = null; throw err; });
}

function onAuthChange(user) {
  authUser = user;
  if (user) localStorage.setItem(SIGNED_IN_KEY, '1');
  else { localStorage.removeItem(SIGNED_IN_KEY); localStorage.removeItem(ROWS_KEY); }
  if (user) {   // the sign-up card is moot now, and may show again after a sign-out
    closeSignupPop();
    try { localStorage.removeItem(SIGNUP_SKIP_KEY); } catch {}
  }
  renderAccount();
  startListSync();
  if (user && !canSync(user)) refreshVerified();
}

// emailVerified only updates on reload, and the rules read it from the ID
// token, so a fresh token is needed before the list can sync
async function refreshVerified() {
  const u = fb && fb.auth.currentUser;
  if (!u || canSync(u)) return !!u;
  try {
    await u.reload();
    if (!u.emailVerified) return false;
    await u.getIdToken(true);
  } catch { return false; }
  renderAccount();
  startListSync();
  if (authView === 'verify') { closeAuth(); toast('Email verified, My List is synced'); }
  return true;
}

// Coming back from a verification / email-change email
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !authUser) return;
  if (!canSync(authUser)) refreshVerified();
  else if (emailChangeTo) checkEmailChanged();
});

// Confirming a new email revokes the account's sessions, so the reload fails
// and the user signs in again — now with that email instead of the username
let emailChangeTo = null;

async function checkEmailChanged() {
  const u = fb.auth.currentUser;
  try {
    await u.reload();
    if (u.email !== emailChangeTo) return;
    emailChangeTo = null;
    renderAccount();
    toast('Email added');
  } catch (err) {
    if (err.code === 'auth/network-request-failed') return;
    const email = emailChangeTo;
    emailChangeTo = null;
    await fb.a.signOut(fb.auth).catch(() => {});
    showAuth('form', 'signin');
    $('auth-id').value = email;
    setAuthMsg('Email confirmed. Sign in with your email and password.', true);
  }
}

function renderAccount() {
  const u = authUser;
  const btn = $('account-btn');
  btn.classList.toggle('signed-in', !!u);
  btn.classList.toggle('unverified', !!u && !canSync(u));
  btn.classList.toggle('app-outdated', !!appUpdate);
  btn.title = (u ? accountName(u) : 'Calendar & sign in') + (appUpdate ? ' · Update available' : '');
  const appsItem = `<div class="server-item account-item" data-act="apps">${appUpdate ? '<div class="s-dot warn"></div>' : ''}<span>Get Apps</span></div>`;
  const switches = `<div class="server-item account-item" data-act="lite" role="switch" aria-checked="${isLite()}" title="Fewer effects, for slower devices. Only changes this device."><span>Lite Version</span><i class="switch"></i></div>
    <div class="server-item account-item" data-act="tv" role="switch" aria-checked="${isTVMode()}" title="Easier to use with a remote. Only changes this device."><span>TV Mode</span><i class="switch"></i></div>`;
  $('account-initial').textContent = u ? accountName(u)[0].toUpperCase() : '';
  accountMenu.innerHTML = !u ? `
    <div class="server-item account-item" data-act="calendar"><span>Calendar</span></div>
    ${appsItem}
    ${switches}
    <div class="server-item account-item" data-act="help"><span>Help</span></div>
    <div class="server-item account-item" data-act="signin"><span>Sign In</span></div>` : `
    <div class="account-head">
      <div class="account-head-avatar">${esc(accountName(u)[0].toUpperCase())}</div>
      <div class="account-head-name">${esc(accountName(u))}</div>
    </div>
    ${canSync(u) ? '' : '<div class="server-item account-item" data-act="verify"><div class="s-dot warn"></div><span>Verify Email</span></div>'}
    <div class="server-item account-item" data-act="account"><span>My Account</span></div>
    <div class="server-item account-item" data-act="calendar"><span>Calendar</span></div>
    ${appsItem}
    ${switches}
    <div class="server-item account-item" data-act="help"><span>Help</span></div>
    <div class="server-item account-item" data-act="signout"><span>Sign Out</span></div>`;
  if (authView === 'account') renderAccountCard();
}

function renderAccountCard() {
  const u = fb.auth.currentUser;
  const username = isUsernameAccount(u);
  const n = Object.keys(myList).length;
  $('acct-avatar').textContent = accountName(u)[0].toUpperCase();
  $('acct-name').textContent = accountName(u);
  $('acct-kind').textContent = username ? 'Username account' : 'Email account';
  $('acct-info').innerHTML = `
    ${username ? `<div class="acct-row"><span>Username</span><span>${esc(accountName(u))}</span></div>` : ''}
    <div class="acct-row"><span>Email</span><span>${username ? '<span class="acct-badge warn">Not added</span>'
      : `${esc(u.email)}${u.emailVerified ? '<span class="acct-badge ok">Verified</span>' : '<span class="acct-badge warn">Not verified</span>'}`}</span></div>
    <div class="acct-row"><span>Password recovery</span><span>${username ? 'Not available' : 'By email'}</span></div>
    <div class="acct-row"><span>My List</span><span>${n} title${n !== 1 ? 's' : ''}</span></div>`;
  $('acct-actions').innerHTML = `
    ${!username && !u.emailVerified ? `<button class="acct-action" data-act="verify" type="button">
      <span class="acct-action-label"><span class="s-dot warn"></span>Verify your email</span>
    </button>` : ''}
    ${username ? '<button class="acct-action" data-act="add-email" type="button">Add email</button>' : ''}
    <button class="acct-action${username ? ' disabled' : ''}" data-act="password" type="button">
      <span class="acc-label">Change password</span><span class="acc-hint">Only available with an email</span>
    </button>
    <button class="acct-action no-arrow" data-act="signout" type="button">Sign Out</button>
    <button class="acct-action danger" data-act="delete" type="button">Delete account</button>`;
}

$('acct-actions').addEventListener('click', e => {
  const action = e.target.closest('.acct-action');
  if (!action || action.classList.contains('disabled')) return;
  // Close first: with nobody signed in, My Account has nothing to show
  if (action.dataset.act === 'signout') { closeAuth(); signOutUser(); return; }
  showAuth(action.dataset.act);
});

$('account-btn').addEventListener('click', e => {
  e.stopPropagation();
  serverMenu.classList.remove('open');
  accountMenu.classList.toggle('open');
});

accountMenu.addEventListener('click', async e => {
  const item = e.target.closest('.account-item');
  if (!item) { e.stopPropagation(); return; }   // the name header: keep the menu open
  const act = item.dataset.act;
  if (act === 'lite' || act === 'tv') {
    // Keep the menu open, so the switch is seen moving; it closes for the
    // question when turning TV Mode off on a TV
    if (flipSwitch(act)) e.stopPropagation();
    return;
  }
  if (act === 'signout') { signOutUser(); return; }
  if (act !== 'signin') { showAuth(act); return; }
  // Firebase only loads now; it may also turn out this browser is still signed in
  try { await ensureFirebase(); }
  catch { toast("Couldn't reach the account service"); return; }
  if (authUser) toast(`Signed in as ${accountName(authUser)}`);
  else showAuth('form', 'signin');
});

/* ─── GET APPS ───
   Release assets carry the version in their name and a release may ship only
   one of the apps, so a fixed /releases/latest/download link can't work: list
   the releases and take the newest asset per app. Until that answers (or if
   it fails) the buttons open the latest release page in a new tab.
   The answer is kept for an hour (GitHub allows 60 unauthenticated requests
   an hour), except that each app launch checks afresh. */
const RELEASES_API = 'https://api.github.com/repos/TomasTNunes/tflix/releases?per_page=50';
const RELEASES_KEY = 'tflix_releases';            // localStorage: { at, best }
const RELEASES_TTL = 60 * 60 * 1000;
const APP_ASSETS = {
  windows: /^tflix-windows\.setup\.(\d+(?:\.\d+)*)\.exe$/,
  'linux-deb-x64': /^tflix-linux\.(\d+(?:\.\d+)*)\.x64\.deb$/,
  'linux-flatpak-x64': /^tflix-linux\.(\d+(?:\.\d+)*)\.x64\.flatpak$/,
  'linux-appimage-x64': /^tflix-linux\.(\d+(?:\.\d+)*)\.x64\.AppImage$/,
  'linux-deb-arm64': /^tflix-linux\.(\d+(?:\.\d+)*)\.arm64\.deb$/,
  'linux-flatpak-arm64': /^tflix-linux\.(\d+(?:\.\d+)*)\.arm64\.flatpak$/,
  'linux-appimage-arm64': /^tflix-linux\.(\d+(?:\.\d+)*)\.arm64\.AppImage$/,
  android: /^tflix-android\.(\d+(?:\.\d+)*)\.apk$/,   // not the .debug. build
};
const APP_NAMES = { windows: 'Windows', linux: 'Linux', android: 'Android' };
let appReleases = null;

// The Linux app's own build, from its version label (data-pkg: deb,
// appimage or flatpak, data-arch: x64 or arm64, from app/desktop/main.js);
// a Linux app without them is taken for the x64 .deb
const LINUX_KINDS = ['deb', 'appimage', 'flatpak'];
function linuxBuild() {
  const l = $('tflix-version-label');
  return { kind: LINUX_KINDS.includes(l?.dataset.pkg) ? l.dataset.pkg : 'deb', arch: l?.dataset.arch === 'arm64' ? 'arm64' : 'x64' };
}

// The release asset this app updates from: Linux has one per kind and CPU
function appAsset() {
  if (inApp !== 'linux') return inApp;
  const { kind, arch } = linuxBuild();
  return `linux-${kind}-${arch}`;
}

// This computer's processor, for the Linux chooser: the Linux app's own, or
// the browser's when it runs on Linux. Chromium tells via userAgentData (its
// user agent says x86_64 even on ARM); Firefox's user agent tells the truth.
// Null when unsure: the chooser then lists x64 first and tags neither.
let linuxArchSeen = null;
if (!navigator.userAgentData && /\bLinux\b/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent))
  linuxArchSeen = /\b(aarch64|arm64)\b/i.test(navigator.userAgent) ? 'arm64' : /\b(x86_64|amd64)\b/i.test(navigator.userAgent) ? 'x64' : null;
navigator.userAgentData?.getHighEntropyValues?.(['architecture', 'bitness'])
  .then(v => {
    if (navigator.userAgentData.platform !== 'Linux' || v.bitness !== '64') return;
    linuxArchSeen = v.architecture === 'arm' ? 'arm64' : v.architecture === 'x86' ? 'x64' : null;
    syncLinuxChooser();
  }).catch(() => {});
const linuxArch = () => inApp === 'linux' ? linuxBuild().arch : linuxArchSeen;

// This computer's processor first, tagged
function syncLinuxChooser() {
  const own = linuxArch();
  const list = $('linux-groups');
  list.prepend(list.querySelector(`.linux-group[data-arch="${own || 'x64'}"]`));
  list.querySelectorAll('.linux-group').forEach(g => {
    const tag = g.querySelector('.linux-tag');
    tag.hidden = g.dataset.arch !== own;
    tag.textContent = inApp === 'linux' ? 'This app' : 'Your computer';
  });
}

const cmpVersion = (a, b) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
};

// → { windows: { version, url }, android: { … } }, from the cache if it's
// younger than maxAge; a failed request falls back to the cache, or {}
function loadReleases(maxAge = RELEASES_TTL) {
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(RELEASES_KEY)); } catch {}
  if (cached && Date.now() - cached.at < maxAge) return Promise.resolve(cached.best);
  return appReleases ||= fetch(RELEASES_API)
    .then(r => r.ok ? r.json() : Promise.reject(new Error(r.status)))
    .then(list => {
      const best = {};
      for (const rel of list) {
        if (rel.draft || rel.prerelease) continue;
        for (const asset of rel.assets || []) for (const [app, re] of Object.entries(APP_ASSETS)) {
          const m = asset.name.match(re);
          if (m && (!best[app] || cmpVersion(m[1], best[app].version) > 0))
            best[app] = { version: m[1], url: asset.browser_download_url };
        }
      }
      try { localStorage.setItem(RELEASES_KEY, JSON.stringify({ at: Date.now(), best })); } catch {}
      return best;
    })
    .catch(() => cached ? cached.best : {})
    .finally(() => { appReleases = null; });
}

function loadAppReleases() { loadReleases().then(paintAppButtons); }

// Inside an app: the installed version, from the small "v1.2.3" label the
// app adds to the page (app/desktop/preload-main.js, app/android's
// assets/version-label.js). Null in a browser or an app without the label.
// The Android app only added the label after 1.1.0, so an Android app that
// never adds one is 1.1.0. (Every Windows version that can open tflix.stream
// has it.)
const ANDROID_UNLABELLED = '1.1.0';
let appVersionGuess = null;   // set once that's clear, see waitForAppVersion

// The label normally lands within ~50ms of the load event, but on the first
// run after an Android install or update it can take 4–5s
const LABEL_GRACE = 12000;

function labelVersion() {
  const m = inApp && ($('tflix-version-label')?.textContent || '').match(/^v(\d+(?:\.\d+)*)$/);
  return m ? m[1] : null;
}
const installedAppVersion = () => labelVersion() || appVersionGuess;

// The label names the build as well: "v1.3.1 (Windows)", "v1.3.1 (deb x64)".
// The site adds that as CSS (::after from data-build), so it reaches every
// installed app without a new release, and the label's own text, which
// labelVersion reads, stays "v1.3.1".
const LINUX_KIND_NAMES = { deb: 'deb', appimage: 'AppImage', flatpak: 'Flatpak' };
function appBuildName() {
  if (inApp !== 'linux') return APP_NAMES[inApp];
  const { kind, arch } = linuxBuild();
  return `${LINUX_KIND_NAMES[kind]} ${arch === 'arm64' ? 'ARM64' : 'x64'}`;
}
function labelBuild() {
  const l = $('tflix-version-label');
  if (l && !l.dataset.build) l.dataset.build = appBuildName();
}
if (APP_NAMES[inApp]) {
  labelBuild();
  new MutationObserver(labelBuild).observe(document.body, { childList: true });
}

// Wait for the label until LABEL_GRACE past the load event. An Android app
// that still has none is taken for 1.1.0, but keep watching: if the label was
// only late, correctAppUpdate puts right what that guess showed.
function waitForAppVersion() {
  return new Promise(resolve => {
    if (!inApp || labelVersion()) return resolve(labelVersion());
    let t;
    const mo = new MutationObserver(() => {
      if (!labelVersion()) return;
      mo.disconnect(); clearTimeout(t);
      if (appVersionGuess) { appVersionGuess = null; correctAppUpdate(); }
      else resolve(labelVersion());
    });
    mo.observe(document.body, { childList: true });
    const giveUp = () => { t = setTimeout(() => {
      if (inApp === 'android') appVersionGuess = ANDROID_UNLABELLED;
      else mo.disconnect();
      resolve(installedAppVersion());
    }, LABEL_GRACE); };
    if (document.readyState === 'complete') giveUp(); else addEventListener('load', giveUp, { once: true });
  });
}

// The label turned up after the 1.1.0 guess: if this app is in fact current,
// take back the dot and the pop-up; if not, show the right "You have" version
function correctAppUpdate() {
  if (!appUpdate) return;   // the check hasn't finished; it re-reads the version itself
  const installed = labelVersion();
  if (cmpVersion(installed, appUpdate.version) < 0) {
    appUpdate.installed = installed;
    $('update-pop-text').innerHTML = `TFLIX <b>v${esc(appUpdate.version)}</b> for Android is out. You have v${esc(installed)}.`;
  } else {
    appUpdate = null;
    const pop = $('update-pop');
    if (pop.classList.contains('show')) { pop.classList.remove('show'); setTimeout(() => { pop.hidden = true; }, 300); }
  }
  renderAccount();
  if (authView === 'apps') loadAppReleases();
}

/* ─── APP UPDATE ───
   Inside an out-of-date app the profile icon and its Get Apps item carry a
   yellow dot for as long as it stays out of date. On each launch (a new
   app session, so not when coming back from the player) a pop-up offers the
   update too, unless "Don't show again" was ticked for that release. It
   closes itself after 20s, which honours the tick like Close does. */
const UPDATE_SEEN_KEY = 'tflix_update_seen';        // sessionStorage: this launch was checked
const UPDATE_SKIP_KEY = 'tflix_update_dismissed';   // localStorage: release not to pop up for
let appUpdate = null;   // { version, installed } while this app is out of date

async function checkAppUpdate() {
  const installed = await waitForAppVersion();
  if (!installed) return;
  let launch = false;
  try { launch = !sessionStorage.getItem(UPDATE_SEEN_KEY); sessionStorage.setItem(UPDATE_SEEN_KEY, '1'); } catch {}
  const latest = (await loadReleases(launch ? 0 : RELEASES_TTL))[appAsset()];
  const now = installedAppVersion() || installed;   // a late label may have replaced the guess meanwhile
  if (!latest || cmpVersion(now, latest.version) >= 0) return;
  appUpdate = { version: latest.version, installed: now };
  renderAccount();
  let skipped = null;
  try { skipped = localStorage.getItem(UPDATE_SKIP_KEY); } catch {}
  if (launch && skipped !== latest.version) showUpdatePop();
}

function showUpdatePop() {
  const pop = $('update-pop');
  $('update-pop-text').innerHTML = `TFLIX <b>v${esc(appUpdate.version)}</b> for ${APP_NAMES[inApp]} is out. You have v${esc(appUpdate.installed)}.`;
  showPop(pop);
}

function closeUpdatePop() {
  const pop = $('update-pop');
  if (!pop.classList.contains('show')) return;
  if ($('update-pop-skip').getAttribute('aria-checked') === 'true')
    try { localStorage.setItem(UPDATE_SKIP_KEY, appUpdate.version); } catch {}
  hidePop(pop);
}

/* ─── THE CARDS' TURNS ───
   Update, then Lite Version and TV Mode, then sign-up, each once per launch:
   one at a time, each a moment after the one before has slid away. The
   update card comes as soon as the check finds one; the others start a few
   seconds into the launch. */
let popTurns = null;   // the cards still to try, once their wait is over

function startPopTurns() {
  popTurns = [maybeShowTipsPop, maybeShowSignupPop];
  nextPop();
}

function nextPop() {
  if (!popTurns || document.querySelector('.update-pop.show')) return;
  while (popTurns.length) if (popTurns.shift()()) return;
}

function showPop(pop) {
  pop.querySelector('.update-pop-check').setAttribute('aria-checked', 'false');
  pop.hidden = false;
  requestAnimationFrame(() => requestAnimationFrame(() => pop.classList.add('show')));
}

function hidePop(pop) {
  const hadFocus = pop.contains(document.activeElement) || !!pop.querySelector('.kf');
  pop.classList.remove('show');
  setTimeout(() => { pop.hidden = true; }, 300);
  if (hadFocus) window.__knavFocus($('account-btn'));
  setTimeout(nextPop, 800);
}

document.querySelectorAll('.update-pop-check').forEach(b => b.addEventListener('click', () => {
  b.setAttribute('aria-checked', b.getAttribute('aria-checked') === 'true' ? 'false' : 'true');
}));
$('update-pop-close').addEventListener('click', closeUpdatePop);
// In the Linux app it goes on to the file list, where Back leads to Get Apps
$('update-pop-go').addEventListener('click', () => {
  closeUpdatePop();
  showAuth('apps');
  if (inApp === 'linux') showAuth('linux');
});
$('update-pop').addEventListener('animationend', closeUpdatePop);   // the 20s countdown ran out

/* ─── LITE VERSION AND TV MODE ───
   The two switches are in the profile menu and on a card of their own, which
   everyone gets once per launch until "Don't show again" is ticked. Turning
   TV Mode off in the Android TV app asks first: without it, the remote can't
   control the video player there. */
const TIPS_SEEN_KEY = 'tflix_tips_seen';        // sessionStorage: this launch was checked
const TIPS_SKIP_KEY = 'tflix_tips_dismissed';   // localStorage: "Don't show again" ticked

function maybeShowTipsPop() {
  if (authIsOpen()) return false;
  try {
    if (sessionStorage.getItem(TIPS_SEEN_KEY) || localStorage.getItem(TIPS_SKIP_KEY)) return false;
    sessionStorage.setItem(TIPS_SEEN_KEY, '1');
  } catch { return false; }
  const pop = $('tips-pop');
  pop.querySelectorAll('[role=switch]').forEach(s => s.setAttribute('aria-checked', s.dataset.act === 'lite' ? isLite() : isTVMode()));
  showPop(pop);
  return true;
}

function closeTipsPop() {
  const pop = $('tips-pop');
  if (!pop.classList.contains('show')) return;
  if ($('tips-pop-skip').getAttribute('aria-checked') === 'true')
    try { localStorage.setItem(TIPS_SKIP_KEY, '1'); } catch {}
  hidePop(pop);
}

// Changes a switch, or asks first; false when it asked. from: the card's switch, if that's where
function flipSwitch(act, from) {
  const on = !(act === 'lite' ? isLite() : isTVMode());
  // window.tflixCursor: the Android app on a TV, where TV Mode gives the remote the player
  if (act === 'tv' && !on && 'tflixCursor' in window) { askTVModeOff(from); return false; }
  applySwitch(act, on);
  return true;
}

function applySwitch(act, on) {
  if (act === 'lite') { setLite(on); paintHero(); }
  else { setTVMode(on); renderWatching(); }   // its cards have other buttons
  document.querySelectorAll(`[role=switch][data-act="${act}"]`).forEach(s => s.setAttribute('aria-checked', on));
  toast(`${act === 'lite' ? 'Lite version' : 'TV Mode'} ${on ? 'on' : 'off'} for this device`);
}

function askTVModeOff(from) {
  const pop = from && from.closest('.update-pop');
  if (pop) pop.classList.add('hold');   // its countdown waits for the answer (closeAuth lets it go)
  showAuth('tv-off');
  authOpener = pop ? from : null;   // back to the card's switch, or else the profile icon
  if (document.documentElement.classList.contains('keynav')) window.__knavFocus($('tv-off-no'));
}

$('tv-off-yes').addEventListener('click', () => { closeAuth(); applySwitch('tv', false); });
$('tv-off-no').addEventListener('click', closeAuth);
$('tips-pop').addEventListener('click', e => {
  const s = e.target.closest('[role=switch]');
  if (s) flipSwitch(s.dataset.act, s);
});
$('tips-pop-close').addEventListener('click', closeTipsPop);
$('tips-pop').addEventListener('animationend', closeTipsPop);   // the 20s countdown ran out

/* ─── SIGN-UP NUDGE ───
   A guest (no account signed in on this device) gets a card like the update
   one once per launch, pointing at accounts. "Don't show again" sticks until
   someone signs in here: signing in clears it, so after a later sign-out
   the card comes back. */
const SIGNUP_SEEN_KEY = 'tflix_signup_seen';        // sessionStorage: this launch was checked
const SIGNUP_SKIP_KEY = 'tflix_signup_dismissed';   // localStorage: "Don't show again" ticked

function maybeShowSignupPop() {
  if (authUser || localStorage.getItem(SIGNED_IN_KEY) || authIsOpen()) return false;
  try {
    if (sessionStorage.getItem(SIGNUP_SEEN_KEY) || localStorage.getItem(SIGNUP_SKIP_KEY)) return false;
    sessionStorage.setItem(SIGNUP_SEEN_KEY, '1');
  } catch { return false; }
  showPop($('signup-pop'));
  return true;
}

function closeSignupPop() {
  const pop = $('signup-pop');
  if (!pop.classList.contains('show')) return;
  if ($('signup-pop-skip').getAttribute('aria-checked') === 'true')
    try { localStorage.setItem(SIGNUP_SKIP_KEY, '1'); } catch {}
  hidePop(pop);
}

$('signup-pop-close').addEventListener('click', closeSignupPop);
$('signup-pop-go').addEventListener('click', () => { closeSignupPop(); showAuth('form', 'signup'); });
$('signup-pop').addEventListener('animationend', closeSignupPop);   // the 20s countdown ran out

// In a browser every button reads Download. On the card of the app you're in,
// it reads Update when a newer release exists (and downloads straight away),
// or stays Download and asks first when you already have the latest.
// Linux has six files, so its card's button, Download or Update, opens a
// chooser (#auth-linux) instead, where the Linux app's own file is
// highlighted, as Installed or Update.
const RELEASES_PAGE = 'https://github.com/TomasTNunes/tflix/releases/latest';
let lastAppReleases = null;

// One download button. a: its release file, if any; mine: the file this app updates from
function paintLink(link, a, mine, outdated) {
  // No such file (yet): the latest release page, in a new tab
  link.href = a ? a.url : RELEASES_PAGE;
  // A browser saves the file without leaving the page, so it needs no new
  // tab (that only flashes open and shut). The apps block navigating away,
  // so there it stays a pop-up, which they hand to the system browser.
  if (a && !inApp) link.removeAttribute('target'); else link.target = '_blank';
  link.textContent = outdated ? 'Update' : 'Download';
  link.classList.toggle('update', outdated);
  link.dataset.state = !mine ? '' : outdated ? 'update' : 'latest';
}

const verText = (a, mine, outdated, installed) => !a ? ''
  : outdated ? `v${a.version} · You have v${installed}` : mine ? `v${a.version} · Installed` : `v${a.version}`;

function paintAppButtons(best) {
  lastAppReleases = best;
  const installed = installedAppVersion();
  const myAsset = installed ? appAsset() : null;
  const myLatest = myAsset ? best[myAsset] : null;
  const myOutdated = !!myLatest && cmpVersion(installed, myLatest.version) < 0;

  // Windows and Android: one file each, on the card
  for (const app of ['windows', 'android']) {
    const mine = !!best[app] && app === myAsset, outdated = mine && myOutdated;
    paintLink(document.querySelector(`#auth-apps .app-dl[data-app="${app}"]`), best[app], mine, outdated);
    document.querySelector(`.app-ver[data-app="${app}"]`).textContent = verText(best[app], mine, outdated, installed);
    document.querySelector(`.app-dot[data-app="${app}"]`).hidden = !outdated;
  }

  // Linux chooser: six files; this app's own is highlighted
  document.querySelectorAll('#auth-linux .linux-opt').forEach(row => {
    const link = row.querySelector('.app-dl'), key = link.dataset.app;
    const mine = !!best[key] && key === myAsset, outdated = mine && myOutdated;
    // This app's own file asks first when it's already current, as the
    // Windows and Android cards do; the other files download straight away
    paintLink(link, best[key], mine, outdated);
    row.classList.toggle('mine', mine);
    row.querySelector('.linux-installed').hidden = !mine || outdated;
  });
  syncLinuxChooser();

  // Linux card: Download or Update, both open the chooser.
  // Its version is this app's file's, or else the newest Linux file's.
  const linuxMine = inApp === 'linux' && !!myLatest, linuxOutdated = linuxMine && myOutdated;
  const newest = Object.keys(best).filter(k => k.startsWith('linux-')).map(k => best[k])
    .reduce((n, a) => !n || cmpVersion(a.version, n.version) > 0 ? a : n, null);
  const lin = $('linux-dl');
  paintLink(lin, linuxOutdated ? myLatest : null, linuxMine, linuxOutdated);
  lin.dataset.state = 'choose';
  document.querySelector('.app-ver[data-app="linux"]').textContent = verText(linuxMine ? myLatest : newest, linuxMine, linuxOutdated, installed);
  document.querySelector('.app-dot[data-app="linux"]').hidden = !linuxOutdated;
}

// The card or Linux file of the app you're in, when it's already current
function confirmRedownload(e) {
  const link = e.target.closest('.app-dl');
  if (link?.dataset.state === 'choose') { e.preventDefault(); showAuth('linux'); return; }
  if (!link || link.dataset.state !== 'latest') return;
  e.preventDefault();
  showAuth('apps-again');
  $('auth-sub').textContent = `You already have the latest version of TFLIX for ${APP_NAMES[inApp]} (v${installedAppVersion()}${inApp === 'linux' ? `, ${appBuildName()}` : ''}). Download it again?`;
  $('again-download').href = link.href;
}
$('auth-apps').addEventListener('click', confirmRedownload);
$('auth-linux').addEventListener('click', confirmRedownload);
// Download anyway opens the link itself (as a pop-up, like the card's), then
// goes back to the list it came from (Get Apps or the Linux files); Cancel
// just goes back
$('again-download').addEventListener('click', () => setTimeout(() => showAuth(authBackTo), 0));
$('again-cancel').addEventListener('click', () => showAuth(authBackTo));

function setHowto(btn, open) {
  btn.setAttribute('aria-expanded', open);
  $(btn.getAttribute('aria-controls')).hidden = !open;
}

$('auth-apps').addEventListener('click', e => {
  const btn = e.target.closest('.app-howto-btn');
  if (btn) setHowto(btn, btn.getAttribute('aria-expanded') !== 'true');
  // The Apple card has nothing to download: its button opens the steps
  if (e.target.closest('#apple-add')) showAuth('apple');
});

async function signOutUser() {
  await fb.a.signOut(fb.auth);
  toast('Signed out');
}

const AUTH_VIEWS = ['form', 'verify', 'merge', 'moved', 'account', 'calendar', 'help', 'apps', 'apps-again', 'linux', 'apple', 'add-email', 'password', 'delete', 'tv-off'];
const AUTH_TEXT = {
  moved:       ['Welcome to tflix.stream', "TFLIX has a new address, so you'll need to sign in again. Your My List is saved in your account and comes right back."],
  account:     ['My Account', ''],
  calendar:    ['Calendar', 'New episodes, theatrical and digital releases for titles in My List.'],
  help:        ['Help', 'Answers to common questions about watching on TFLIX.'],
  apps:        ['Get the Apps', 'Watch TFLIX in its own app. The Android, Windows and Linux apps block the pop-ups and ad redirects (No Ads).'],
  'apps-again': ["You're up to date", ''],   // the line below is filled in by confirmRedownload
  linux:       ['TFLIX for Linux', 'Pick the file for your computer.'],
  apple:       ['TFLIX on Apple devices', "There's no TFLIX app for iPhone, iPad or Mac, but you can add the website to your Home Screen or Dock and open it like an app. The servers' pop-ups and ads still show there, as in the browser, so we recommend blocking them as shown below."],
  'add-email': ['Add email', "Use it to recover your password. Once you confirm it, you'll sign in with your email instead of your username."],
  password:    ['Change password', 'Enter your current password, then the new one.'],
  'tv-off':    ['Turn off TV Mode?', "The remote's arrows and OK will no longer control the video player: no pausing, skipping or using its buttons. You can turn it back on in the profile menu."],
  delete:      ['Delete account?', "This permanently deletes your account and My List. It can't be undone."],
};
let authBackTo = null;   // view the top-left Back returns to, if any
let authOpener = null;   // header button that opened the dialog, focused again on close

function showAuth(view, mode = authMode) {
  // Pages opened from My Account get a Back button to it, and those under
  // Get Apps one to it; "Download it again?" goes back to the list it came
  // from, Get Apps or the Linux files
  const from = authView;
  if (view !== authView) authBackTo = authView === 'account' && view !== 'account' ? 'account'
                                    : view === 'apps-again' && ['apps', 'linux'].includes(authView) ? authView
                                    : ['linux', 'apple'].includes(view) && ['apps', 'apps-again'].includes(authView) ? 'apps' : null;
  authView = view;
  authMode = mode;
  for (const v of AUTH_VIEWS) $(`auth-${v}`).hidden = v !== view;
  $('auth-back').hidden = !authBackTo;
  $('auth-dialog').classList.toggle('has-back', !!authBackTo);
  $('auth-dialog').classList.toggle('wide', view === 'calendar');
  $('auth-dialog').classList.toggle('apps', ['apps', 'linux', 'apple'].includes(view));
  $('auth-dialog').classList.toggle('help', view === 'help');
  $('auth-dialog').classList.toggle('brand', view === 'form');
  $('help-foot').hidden = view !== 'help';
  $('auth-dialog').querySelectorAll('.auth-msg').forEach(m => { m.textContent = ''; });

  if (view === 'account') renderAccountCard();
  if (view === 'calendar') openCalendar();
  if (view === 'apple' && from !== 'apple') $('auth-apple').closest('.auth-body').scrollTop = 0;
  if (view === 'help' && from !== 'help') { collapseFaq($('auth-help')); $('auth-help').closest('.auth-body').scrollTop = 0; }
  if (view === 'apps') {
    if (!['apps-again', 'linux', 'apple'].includes(from)) $('auth-apps').querySelectorAll('.app-howto-btn').forEach(b => setHowto(b, false));
    loadAppReleases();
  }
  if (AUTH_TEXT[view]) {
    [$('auth-title').textContent, $('auth-sub').textContent] = AUTH_TEXT[view];
    const u = fb && fb.auth.currentUser;   // none for a guest opening the calendar
    if (u) {
      $('auth-password').querySelector('[autocomplete=username]').value = u.email;   // for password managers
      $('delete-forgot').classList.toggle('disabled', isUsernameAccount(u));
    }
  } else if (view === 'form') {
    const up = mode === 'signup';
    $('auth-title').textContent  = up ? 'Create account' : 'Sign in';
    $('auth-sub').textContent    = up ? 'Pick a username, or use your email.' : 'Keep My List in sync on every device.';
    $('auth-submit').textContent = up ? 'Create account' : 'Sign in';
    $('auth-tabs').classList.toggle('up', up);
    $('auth-tabs').querySelectorAll('.auth-tab').forEach(t => t.setAttribute('aria-selected', t.dataset.mode === mode));
    $('auth-pass').autocomplete  = up ? 'new-password' : 'current-password';
    $('auth-note').hidden      = !up;
    $('auth-form-foot').hidden = up;
  } else if (view === 'verify') {
    $('auth-title').textContent = 'Check your inbox';
    $('auth-sub').textContent = `We sent a verification link to ${fb.auth.currentUser.email}. Open it to turn on My List sync.`;
  }

  $('auth-backdrop').classList.add('open');
  if (view === 'linux') { syncLinuxChooser(); loadAppReleases(); }
  // In an app, Get Apps starts on that app's card, and the Linux chooser on its file
  const first = (view === 'apps' && inApp && document.querySelector(`#auth-apps .app-dl[data-app="${inApp}"]`))
             || (view === 'linux' && $('auth-linux').querySelector('.linux-opt.mine .app-dl'))
             || (view === 'form' && $('auth-id'))   // past the Sign in / Create account tabs
             || $(`auth-${view}`).querySelector('input:not([hidden]), button, a[href]');
  if (document.documentElement.classList.contains('keynav')) window.__knavFocus(first);
  else if (first.tagName === 'INPUT' && matchMedia('(hover: hover)').matches) first.focus();
}

function closeAuth() {
  if (!authIsOpen()) return;
  $('auth-backdrop').classList.remove('open');
  document.querySelectorAll('.update-pop.hold').forEach(p => p.classList.remove('hold'));
  authView = null;
  pendingMerge = null;
  $('auth-dialog').querySelectorAll('input[type=password]').forEach(i => { i.value = ''; });
  if (document.activeElement && $('auth-dialog').contains(document.activeElement)) document.activeElement.blur();
  window.__knavFocus(authOpener || $('account-btn'));
  authOpener = null;
}

function setAuthMsg(text, ok = false, id = 'auth-msg') {
  $(id).textContent = text;
  $(id).classList.toggle('ok', ok);
}

function validateAuthId(v) {
  if (!v) return 'Enter a username or email.';
  if (v.includes('@')) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return "That email doesn't look right.";
    if (v.endsWith('@' + USER_DOMAIN)) return "That email can't be used.";
    return '';
  }
  if (!/^[a-z0-9_.]{3,20}$/.test(v)) return 'Usernames are 3–20 characters: letters, numbers, _ and .';
  return '';
}

function authErrorText(err, isEmail) {
  switch (err && err.code) {
    case 'auth/email-already-in-use':
      return isEmail ? 'This email is already registered. If it\'s yours, sign in and use "Forgot password?".'
                     : 'That username is taken.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':     return 'Wrong username/email or password.';
    case 'auth/weak-password':      return 'Password must be at least 6 characters.';
    case 'auth/invalid-email':      return "That email doesn't look right.";
    case 'auth/too-many-requests':  return 'Too many attempts. Try again in a few minutes.';
    case 'auth/network-request-failed': return 'Network error. Check your connection.';
    default: return 'Something went wrong. Try again.';
  }
}

renderFaq($('auth-help'));
$('calendar-btn').addEventListener('click', () => { showAuth('calendar'); authOpener = $('calendar-btn'); });

$('auth-tabs').querySelectorAll('.auth-tab').forEach(tab => tab.addEventListener('click', () => {
  if (tab.dataset.mode === authMode) return;
  showAuth('form', tab.dataset.mode);
  window.__knavFocus(tab);   // on a remote, stay on the tabs rather than jumping to the field
}));
$('auth-close').addEventListener('click', closeAuth);
$('auth-back').addEventListener('click', () => showAuth(authBackTo));
$('auth-backdrop').addEventListener('click', e => { if (e.target === $('auth-backdrop')) closeAuth(); });

$('auth-form').addEventListener('submit', async e => {
  e.preventDefault();
  const id = $('auth-id').value.trim().toLowerCase();
  const pass = $('auth-pass').value;
  const isEmail = id.includes('@');
  const problem = validateAuthId(id) || (!pass && 'Enter your password.');
  if (problem) { setAuthMsg(problem); return; }

  const email = isEmail ? id : `${id}@${USER_DOMAIN}`;
  const submit = $('auth-submit');
  submit.disabled = true;
  setAuthMsg('');
  try {
    await ensureFirebase();
    const { a, auth } = fb;
    const { user } = authMode === 'signup'
      ? await a.createUserWithEmailAndPassword(auth, email, pass)
      : await a.signInWithEmailAndPassword(auth, email, pass);
    $('auth-pass').value = '';
    if (authMode === 'signup' && isEmail) {
      await withContinueLink(s => a.sendEmailVerification(user, s)).catch(() => {});   // "Resend" covers a failure
      showAuth('verify');
    } else if (!canSync(user) && !(await refreshVerified())) {
      showAuth('verify');
    } else {
      if (authView === 'form') closeAuth();
      toast(authMode === 'signup' ? `Welcome, ${accountName(user)}` : `Signed in as ${accountName(user)}`);
    }
  } catch (err) {
    setAuthMsg(authErrorText(err, isEmail));
  } finally {
    submit.disabled = false;
  }
});

$('auth-forgot').addEventListener('click', async () => {
  const id = $('auth-id').value.trim().toLowerCase();
  if (!id.includes('@')) {
    setAuthMsg(id ? "Accounts without an email can't be recovered." : 'Enter the email you signed up with first.');
    return;
  }
  const problem = validateAuthId(id);
  if (problem) { setAuthMsg(problem); return; }
  try {
    await ensureFirebase();
    await withContinueLink(s => fb.a.sendPasswordResetEmail(fb.auth, id, s));
    setAuthMsg(`If an account uses ${id}, a reset link is on its way.`, true);
  } catch (err) {
    setAuthMsg(authErrorText(err, true));
  }
});

$('verify-check').addEventListener('click', async () => {
  if (!(await refreshVerified()))
    setAuthMsg('Not verified yet. Open the link in the email, then try again.', false, 'verify-msg');
});

$('verify-resend').addEventListener('click', async () => {
  try {
    await withContinueLink(s => fb.a.sendEmailVerification(fb.auth.currentUser, s));
    setAuthMsg('Sent! Check your inbox (and spam folder).', true, 'verify-msg');
  } catch (err) {
    setAuthMsg(authErrorText(err, true), false, 'verify-msg');
  }
});

$('verify-signout').addEventListener('click', async () => {
  await signOutUser();
  showAuth('form', 'signin');
});

// "Welcome to tflix.stream" card, shown after the move from the old domain
$('moved-signin').addEventListener('click', async () => {
  try { await ensureFirebase(); }
  catch { toast("Couldn't reach the account service"); return; }
  if (authUser) { closeAuth(); toast(`Signed in as ${accountName(authUser)}`); }
  else showAuth('form', 'signin');
});
$('moved-later').addEventListener('click', closeAuth);

/* Account settings forms. Firebase only allows these changes right after a
   sign-in, so each one confirms the current password first. */
async function reauth(password) {
  const { a, auth } = fb;
  const u = auth.currentUser;
  await a.reauthenticateWithCredential(u, a.EmailAuthProvider.credential(u.email, password));
  return u;
}

// Wires a settings form: busy state, and errors shown in its own message line
function onAccountForm(view, handler) {
  const form = $(`auth-${view}`);
  const msg = form.querySelector('.auth-msg').id;
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    setAuthMsg('', false, msg);
    try {
      await handler(text => setAuthMsg(text, false, msg), text => setAuthMsg(text, true, msg));
    } catch (err) {
      const code = err && err.code;
      setAuthMsg(code === 'auth/invalid-credential' || code === 'auth/wrong-password' ? 'Wrong password.'
               : code === 'auth/email-already-in-use'
                 ? 'This email is already registered to another account. If it\'s yours, sign out and sign in with it, using "Forgot password?" if needed.'
               : authErrorText(err, true), false, msg);
    } finally {
      submit.disabled = false;
    }
  });
}

onAccountForm('add-email', async (fail, ok) => {
  const email = $('add-email-input').value.trim().toLowerCase();
  const problem = email.includes('@') ? validateAuthId(email) : "That email doesn't look right.";
  if (problem) return fail(problem);
  if (!$('add-email-pass').value) return fail('Enter your current password.');
  const u = await reauth($('add-email-pass').value);
  await withContinueLink(s => fb.a.verifyBeforeUpdateEmail(u, email, s));
  emailChangeTo = email;
  $('add-email-pass').value = '';
  ok(`Link sent to ${email}. Open it to confirm, then sign in again with ${email} and your password.`);
});

onAccountForm('password', async fail => {
  const current = $('password-current').value, next = $('password-new').value;
  if (!current || !next) return fail('Fill in both passwords.');
  const u = await reauth(current);
  await fb.a.updatePassword(u, next);
  $('password-current').value = $('password-new').value = '';
  showAuth('account');
  toast('Password changed');
});

$('delete-forgot').addEventListener('click', async () => {
  const u = fb.auth.currentUser;
  if ($('delete-forgot').classList.contains('disabled')) return;
  try {
    await withContinueLink(s => fb.a.sendPasswordResetEmail(fb.auth, u.email, s));
    setAuthMsg(`Reset link sent to ${u.email}. Set a new password, then enter it here.`, true, 'delete-msg');
  } catch (err) {
    setAuthMsg(authErrorText(err, true), false, 'delete-msg');
  }
});

onAccountForm('delete', async fail => {
  if (!$('delete-pass').value) return fail('Enter your password to confirm.');
  const u = await reauth($('delete-pass').value);
  if (myListRef) {
    await fb.f.deleteDoc(myListRef);   // the rules only allow this while signed in
    writeJsonStore(watchQueueKey(myListRef.id), {});
  }
  await u.delete();
  closeAuth();
  toast('Account deleted');
});

/* ─── CALENDAR ───
   Month view of release dates for titles in My List: new episodes of saved
   shows and theatrical and digital releases of saved movies, all from TMDB. Show details,
   seasons and release dates stay cached for the session, so paging months
   only fetches seasons not seen yet. Weeks start on Monday. */
let calMonth = null;      // 1st of the month on show
let calSelected = null;   // 'YYYY-MM-DD'
let calEvents = {};       // 'YYYY-MM-DD' -> [{ kind, entry, label }]
let calToken = 0;         // drops results from a month the user already left
let calLoading = false;

const isoDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const pad2 = n => String(n).padStart(2, '0');

// Runs fn over items with at most n requests in flight; failures become null
async function mapLimit(items, n, fn) {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      try { out[i] = await fn(items[i]); } catch { out[i] = null; }
    }
  }));
  return out;
}

// Always six weeks (padded with the neighbouring months' days), so the grid
// keeps its size from month to month
function calDays() {
  const lead = (calMonth.getDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, i) =>
    new Date(calMonth.getFullYear(), calMonth.getMonth(), 1 - lead + i));
}

async function episodesBetween(entry, from, to) {
  let details = tvDetails[entry.id];
  if (!details) { details = await tmdb(`/tv/${entry.id}`); tvDetails[entry.id] = details; }
  const seasons = (details.seasons || []).filter(s => s.season_number > 0)
    .sort((a, b) => a.season_number - b.season_number);
  // A season runs from its premiere until the next one starts
  const wanted = seasons.filter((s, i) => {
    const next = seasons[i + 1];
    if (!s.air_date) return i === seasons.length - 1;   // announced, no date yet
    return s.air_date <= to && (!next || !next.air_date || next.air_date > from);
  });
  // That trusts season premiere dates, which some shows get wrong (a later season
  // dated years before the one still running). The seasons of the latest and next
  // episodes run at least from their premiere to that episode, so they join when
  // that overlaps the range. For most shows they're already in, so no extra fetch.
  for (const ep of [details.last_episode_to_air, details.next_episode_to_air]) {
    const s = seasons.find(x => x.season_number === ep?.season_number);
    if (s && ep.air_date && !wanted.includes(s) && (s.air_date || ep.air_date) <= to && ep.air_date >= from) wanted.push(s);
  }
  const events = [];
  for (const s of wanted) {
    const key = `${entry.id}-${s.season_number}`;
    let data = seasonCache[key];
    if (!data) { data = await tmdb(`/tv/${entry.id}/season/${s.season_number}`); seasonCache[key] = data; }
    for (const ep of data.episodes || []) {
      if (!ep.air_date || ep.air_date < from || ep.air_date > to) continue;
      events.push({ date: ep.air_date, kind: 'episode', entry, season: ep.season_number, episode: ep.episode_number,
        label: `S${pad2(ep.season_number)}E${pad2(ep.episode_number)}${ep.name ? ` · ${ep.name}` : ''}` });
    }
  }
  return events;
}

// Theatrical: type 3, else type 2 (limited run). Digital: type 4 only.
async function movieReleasesBetween(entry, from, to) {
  const dates = await fetchReleaseDates(entry.id);
  return [
    { date: dates[3] || dates[2], kind: 'theatrical', label: 'Theatrical release' },
    { date: dates[DIGITAL_TYPE],  kind: 'digital',    label: 'Digital release' },
  ].map(ev => ({ ...ev, date: (ev.date || '').slice(0, 10), entry }))
   .filter(ev => ev.date && ev.date >= from && ev.date <= to);
}

// Opens on today's month with today selected
function openCalendar() {
  const now = new Date();
  calMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  calSelected = isoDay(now);
  loadCalendar();
}

async function loadCalendar() {
  const token = ++calToken;
  const days = calDays();
  const from = isoDay(days[0]), to = isoDay(days[days.length - 1]);
  calEvents = {};
  renderCalendar(true);
  const found = await mapLimit(Object.values(myList), 6, e =>
    e.media_type === 'tv' ? episodesBetween(e, from, to) : movieReleasesBetween(e, from, to));
  if (token !== calToken) return;
  for (const ev of found.flat()) if (ev) (calEvents[ev.date] ||= []).push(ev);
  renderCalendar(false);
}

function renderCalendar(loading) {
  const today = isoDay(new Date());
  const month = calMonth.getMonth();
  calLoading = loading;
  $('cal-month').textContent = calMonth.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  $('cal-grid').classList.toggle('loading', loading);
  $('cal-grid').innerHTML =
    ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<div class="cal-wd">${d}</div>`).join('') +
    calDays().map(d => {
      const key = isoDay(d);
      const evs = calEvents[key] || [];
      const cls = ['cal-cell', d.getMonth() !== month && 'other', key === today && 'today', key === calSelected && 'selected']
        .filter(Boolean).join(' ');
      return `<button class="${cls}" data-day="${key}" type="button">
        <span class="cal-num">${d.getDate()}</span>
        ${evs.slice(0, 2).map(ev => `<span class="cal-chip ${ev.kind}">${esc(ev.entry.title || ev.entry.name)}</span>`).join('')}
        ${evs.length > 2 ? `<span class="cal-more">+${evs.length - 2} more</span>` : ''}
      </button>`;
    }).join('');
  renderCalendarDay(loading);
}

const CAL_BADGE = { episode: 'Episode', theatrical: 'Theatrical', digital: 'Digital' };

function renderCalendarDay(loading) {
  const evs = calEvents[calSelected] || [];
  const title = new Date(`${calSelected}T00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  let body;
  if (loading) body = '<div class="cal-empty">Loading release dates…</div>';
  else if (!Object.keys(myList).length) body = '<div class="cal-empty">Add shows and movies to My List to see their release dates here.</div>';
  else if (!evs.length) body = '<div class="cal-empty">Nothing from My List comes out on this day.</div>';
  else body = evs.map((ev, i) => {
    const src = poster(ev.entry.poster_path, 'w92');
    return `<button class="cal-item" data-i="${i}" type="button">
      ${src ? `<img class="cal-item-poster" src="${src}" alt="" loading="lazy">` : '<span class="cal-item-poster"></span>'}
      <span class="cal-item-text">
        <span class="cal-item-title">${esc(ev.entry.title || ev.entry.name)}</span>
        <span class="cal-item-sub">${esc(ev.label)}</span>
      </span>
      <span class="cal-badge ${ev.kind}">${CAL_BADGE[ev.kind]}</span>
    </button>`;
  }).join('');
  $('cal-day').innerHTML = `<div class="cal-day-title">${title}</div>${body}`;
}

function shiftCalendar(months, selectDay) {
  calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + months, 1);
  const today = new Date();
  calSelected = selectDay || (calMonth.getMonth() === today.getMonth() && calMonth.getFullYear() === today.getFullYear()
    ? isoDay(today) : isoDay(calMonth));
  loadCalendar();
}

$('cal-prev').addEventListener('click', () => shiftCalendar(-1));
$('cal-next').addEventListener('click', () => shiftCalendar(1));
$('cal-today').addEventListener('click', openCalendar);

$('cal-grid').addEventListener('click', e => {
  const cell = e.target.closest('.cal-cell');
  if (!cell) return;
  const day = cell.dataset.day;
  if (cell.classList.contains('other')) {   // a neighbouring month's day: go to that month
    const d = new Date(`${day}T00:00`);
    shiftCalendar((d.getFullYear() - calMonth.getFullYear()) * 12 + d.getMonth() - calMonth.getMonth(), day);
    return;
  }
  // Only restyle the cells, so a focused cell (TV remote) stays put
  calSelected = day;
  $('cal-grid').querySelectorAll('.cal-cell').forEach(c => c.classList.toggle('selected', c.dataset.day === day));
  renderCalendarDay(calLoading);
});

$('cal-day').addEventListener('click', e => {
  const item = e.target.closest('.cal-item');
  const ev = item && (calEvents[calSelected] || [])[item.dataset.i];
  if (!ev) return;
  closeAuth();
  openModal(ev.entry);
});

/* ─── INIT ─── */
(async function init() {
  if (importResult?.note) toast(importResult.note);
  if (importResult?.askSignIn) showAuth('moved');
  renderMyList();
  renderAccount();   // guest menu until Firebase reports a signed-in user
  // The other cards come after the app-update check, so they can wait their turn
  Promise.resolve(inApp && checkAppUpdate()).catch(() => {}).then(() => setTimeout(startPopTurns, 3000));
  if (localStorage.getItem(SIGNED_IN_KEY)) ensureFirebase().catch(err => {
    console.warn('Account restore failed', err);
    settleRows();
  });
  loadGenres();
  await loadHero();
  loadTop10();
  loadMyListRow();
  loadWatchingRow();
  for (const cfg of CATEGORY_ROWS) loadRow(cfg);
})();
