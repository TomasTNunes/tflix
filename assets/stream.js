/* ─── CONFIG ─── */
const API_BASE = "https://api.themoviedb.org/3";
const HEADERS = {
  // The deploy step fills the token in, here and in home.js
  'Authorization': 'Bearer __TMDB_TOKEN__',
  'accept': 'application/json'
};

const STORAGE_KEY = 'tflix_server';

const SERVERS = [
  { id: 2, name: 'Bard',    note: 'May have 4K. Generally better quality.' },
  { id: 3, name: 'Xayah',   note: 'Recommended for recently released movies.' },
  { id: 5, name: 'Naafiri', note: 'May have 4K. Generally better quality.' },
  { id: 4, name: 'Ekko',    note: 'May have 4K. Generally better quality.' },
  { id: 1, name: 'Rakan',   note: 'Generally better quality.' },
  { id: 6, name: 'Ryze',    note: 'Generally better quality.' },
];

/* Exact streaming source resolvers (ported from the original player) */
// Bard, Xayah, Naafiri and Ryze remember where you stopped and jump there by
// themselves, unless they're given a start time. This page decides where playback
// starts, so their links carry the smallest one each accepts (Bard takes 0,
// Ryze needs more than 1). withStartTime replaces it when resuming.
const serverUrlResolvers = {
  1: (p) => p.type === 'movie' ? `https://vixsrc.to/movie/${p.id}?autoPlay=true&lang=en&primaryColor=e50914` : `https://vixsrc.to/tv/${p.id}/${p.season}/${p.episode}?autoPlay=true&lang=en&primaryColor=e50914`,                                   // Rakan
  2: (p) => p.type === 'movie' ? `https://www.vidy.st/movie/${p.id}?autoplay=true&color=e50914&progress=0` : `https://www.vidy.st/tv/${p.id}/${p.season}/${p.episode}?autoplay=true&color=e50914&episodeSelector=true&nextEpisode=true&progress=0`, // Bard
  3: (p) => p.type === 'movie' ? `https://vidsrc.sh/embed/movie?tmdb=${p.id}&autoplay=1&startAt=1` : `https://vidsrc.sh/embed/tv?tmdb=${p.id}&season=${p.season}&episode=${p.episode}&autoplay=1&autonext=1&startAt=1`,                        // Xayah
  4: (p) => p.type === 'movie' ? `https://cinesrc.st/embed/movie/${p.id}?autoplay=true&prioritize=true&lastserver=nebula&color=%23e50914` :`https://cinesrc.st/embed/tv/${p.id}?s=${p.season}&e=${p.episode}&autoplay=true&autonext=true&prioritize=true&lastserver=nebula&color=%23e50914`, // Ekko
  5: (p) => p.type === 'movie' ? `https://player.vidfast.vc/movie/${p.id}?autoPlay=true&startAt=1&theme=e50914` : `https://player.vidfast.vc/tv/${p.id}/${p.season}/${p.episode}?autoPlay=true&startAt=1&theme=e50914`,                                                   // Naafiri
  // Ryze has no autoplay parameter on purpose: there it also forces the player to mute.
  // Without it, the video still starts by itself, with sound, when the browser allows that.
  6: (p) => p.type === 'movie' ? `https://vidlink.pro/movie/${p.id}?title=true&poster=true&nextbutton=true&player=jw&primaryColor=e50914&secondaryColor=ffffff&iconColor=ffffff&startAt=1.01` : `https://vidlink.pro/tv/${p.id}/${p.season}/${p.episode}?title=true&poster=true&nextbutton=true&player=jw&primaryColor=e50914&secondaryColor=ffffff&iconColor=ffffff&startAt=1.01` // Ryze
};

/* ─── STATE ─── */
const $ = id => document.getElementById(id);
const tmdb = async path => {
  const r = await fetch(`${API_BASE}${path}`, { headers: HEADERS });
  if (!r.ok) throw new Error('TMDB request failed');
  return r.json();
};

let state = null;          // { type, id, season, episode, server, title }
let tvData = null;         // /tv/{id} details
const seasonCache = {};    // cached season episode lists

/* ─── PARAMS ─── */
function readParams() {
  const p = new URLSearchParams(location.search);
  const type = p.get('type');
  const id = p.get('id');
  if (!id || (type !== 'movie' && type !== 'tv')) return null;

  let server = parseInt(p.get('server'), 10);
  if (!server || !serverUrlResolvers[server]) {
    const saved = parseInt(localStorage.getItem(STORAGE_KEY), 10);
    server = (saved && serverUrlResolvers[saved]) ? saved : SERVERS[0].id;
  }

  const out = { type, id, server };
  if (type === 'tv') {
    out.season  = parseInt(p.get('s'), 10) || 1;
    out.episode = parseInt(p.get('e'), 10) || 1;
  }
  const t = parseInt(p.get('t'), 10);
  if (t >= WATCH_MIN_RESUME) out.startAt = t;
  return out;
}

function syncUrl() {
  const p = new URLSearchParams();
  p.set('type', state.type);
  p.set('id', state.id);
  if (state.type === 'tv') { p.set('s', state.season); p.set('e', state.episode); }
  p.set('server', state.server);
  // Keeps the place across a refresh, in the credits too: reopened there it just
  // counts as finished again
  if (session && session.time >= WATCH_MIN_RESUME) p.set('t', Math.floor(session.time));
  history.replaceState(null, '', `${location.pathname}?${p.toString()}`);
}

/* ─── PLAYER ─── */
function loadPlayer() {
  prepareSession();
  const src = withStartTime(serverUrlResolvers[state.server](state));
  const loader = $('player-loading');
  loader.classList.remove('hide');

  // Recreate the iframe on every load so the Permissions Policy
  // (allow="fullscreen; ...") is re-applied for the new origin.
  // Navigating an existing iframe via contentWindow.location drops the
  // fullscreen delegation for cross-origin servers, which is why fullscreen
  // only worked for the first/Rakan server before.
  const old = $('player');
  const frame = document.createElement('iframe');
  frame.id = 'player';
  frame.allowFullscreen = true;
  // Use "*" so the fullscreen permission cascades to nested cross-origin
  // iframes (Xayah / Ekko load the real player inside a second iframe).
  frame.setAttribute('allow', 'autoplay *; encrypted-media *; picture-in-picture *; fullscreen *; web-share *');
  frame.referrerPolicy = 'origin';
  frame.onload = () => loader.classList.add('hide');
  // Use replace so iframe loads don't pollute the browser history stack
  frame.src = src;
  old.replaceWith(frame);

  setTimeout(() => loader.classList.add('hide'), 4000); // fail-safe
  syncUrl();
  if (state.title) updateTitleBar();
}

function updateTitleBar() {
  const base = state.title || (state.type === 'movie' ? 'Movie' : 'Series');
  $('now-title').innerHTML = state.type === 'tv'
    ? `${esc(base)} <span class="ep-tag">· S${state.season} E${state.episode}</span>`
    : esc(base);
  document.title = `${base} — TFLIX`;
}

/* ─── CONTINUE WATCHING ───
   Records what's playing (assets/watching.js has the storage). The video is in
   a cross-origin iframe, so we only know what the server tells us with
   postMessage. Every server words those messages differently, so
   readPlayerEvent turns them into one shape. If no event ever arrives, the
   title and episode are still saved after a while, just without a position.
   Nothing here may ever get in the way of the video, so failures stay quiet. */
const SAVE_AFTER      = 30;        // seconds played before a new title counts as being watched (a seek counts at once)
const START_GRACE     = 20;        // seconds played near the start before believing a player that ignored the start time
const NO_EVENTS_AFTER = 120000;    // ms on the page before saving a server that reports nothing
const LOCAL_EVERY     = 5000;      // ms between saves to this browser
const REMOTE_EVERY    = 60000;     // ms between saves to the account during playback
const REMOTE_GAP      = 10000;     // same, for pause/seek/leaving, which can come in bursts
const FINISHED_AT     = { movie: 0.90, tv: 0.95 };   // a film's credits run 5-12 min, an episode's 1-2
const MAX_EVENT_GAP   = 15;        // seconds; a bigger jump in position is a seek, not playback

// Where each server's messages come from, besides the host in its embed URL
const EXTRA_ORIGINS = {};

let session = null;   // the episode or movie on screen; survives a server switch

const watchKey = () => `${state.type}_${state.id}`;

function newSession() {
  return {
    season: state.season, episode: state.episode,
    time: 0, duration: 0, lastT: null, played: 0,
    gotEvents: false, tracked: false,
    settled: true, loadPlayed: 0,
    finished: false, finishedAt: 0,
    lastLocal: 0, lastRemote: 0, sentTime: null, noEventsTimer: null,
  };
}

// Called for every player load: a new title or episode starts over, while
// switching server on the same one carries on from the same place
function prepareSession() {
  const previous = session;
  if (previous) clearTimeout(previous.noEventsTimer);

  if (!previous) {
    const saved = readOwnWatching(syncUid())[watchKey()];
    const same = saved && (state.type === 'movie' || (saved.season === state.season && saved.episode === state.episode));
    if (!state.startAt && same && saved.time >= WATCH_MIN_RESUME) state.startAt = Math.floor(saved.time);
    session = newSession();
    // Opening something already in progress keeps it up to date from the start.
    // A caught-up show isn't in progress until its last episode is really rewatched.
    session.tracked = !!((same && saved.status !== 'caughtup') || state.startAt);
    session.time = state.startAt || 0;
    if (same && saved.duration) session.duration = saved.duration;
  } else if (previous.season === state.season && previous.episode === state.episode) {
    // Another server for the same video carries on from the same place; a finished
    // one stays finished, so its credits don't bring it back
    state.startAt = previous.time >= WATCH_MIN_RESUME ? Math.floor(previous.time) : 0;
    previous.lastT = null;
    previous.gotEvents = false;
  } else {
    state.startAt = 0;
    session = newSession();
  }

  const s = session;
  s.settled = !state.startAt;
  s.loadPlayed = 0;
  s.noEventsTimer = setTimeout(() => {
    if (s === session && !s.gotEvents) saveProgress(true);
  }, NO_EVENTS_AFTER);
}

function withStartTime(src) {
  if (!state.startAt) return src;
  const u = new URL(src);
  if (state.server === 4) {
    u.searchParams.set('t', state.startAt);
    u.searchParams.set('continueprompt', 'false');
  } else if (state.server === 2) {
    u.searchParams.set('progress', state.startAt);
  } else {
    u.searchParams.set('startAt', state.startAt);
  }
  return u.href;
}

function readPlayerEvent(server, d) {
  // Bard sends its messages as JSON text
  if (server === 2 && typeof d === 'string') {
    try { d = JSON.parse(d); } catch { return null; }
  }
  if (!d || typeof d !== 'object') return null;
  let name, time, duration, season, episode, id;
  if (server === 4) {
    if (typeof d.type !== 'string' || !d.type.startsWith('cinesrc:')) return null;
    name = d.type.slice('cinesrc:'.length);
    time = d.currentTime; duration = d.duration;
    if (name === 'nextepisode') { season = d.season; episode = d.episode; }
  } else {
    // Rakan puts the details under "event", the others under "data"
    const p = server === 1 ? d.event : d.data;
    if (d.type !== 'PLAYER_EVENT' || !p || typeof p !== 'object') return null;
    if (server === 3) {
      name = p.player_status; time = p.player_progress; duration = p.player_duration;
      season = p.player_info?.season; episode = p.player_info?.episode; id = p.player_info?.tmdb;
    } else {
      name = p.event; time = p.currentTime; duration = p.duration;
      season = p.season; episode = p.episode; id = server === 2 ? p.id : p.tmdbId;
    }
  }
  const num = v => (v != null && Number.isFinite(Number(v)) && Number(v) >= 0) ? Number(v) : undefined;
  return {
    time: num(time), duration: num(duration), season: num(season), episode: num(episode), id,
    ended: name === 'ended' || name === 'completed',
    stopped: name === 'pause' || name === 'paused' || name === 'seeked',
    next: server === 6 && name === 'nextEpisode',
  };
}

// The apps' scripts inside the players (Android: embed-guard.js, desktop:
// preload-main.js) ask whether Lite is on, to turn off their transitions too
window.addEventListener('message', e => {
  if (e.data?.tflixAsk === 'lite' && isLite()) e.source?.postMessage({ tflixLite: true }, '*');
});

window.addEventListener('message', e => {
  try {
    const frame = $('player');
    if (!state || !session || !frame || e.source !== frame.contentWindow) return;
    const origins = [new URL(frame.src).origin, ...(EXTRA_ORIGINS[state.server] || [])];
    if (!origins.includes(e.origin)) return;
    const ev = readPlayerEvent(state.server, e.data);
    if (ev) onPlayerEvent(ev);
  } catch (err) { console.warn('Player event ignored', err); }
});

// The length to expect, to tell the video from an ad playing before it
function expectedRuntime() {
  if (state.type === 'movie') return (state.runtime || 0) * 60;
  const ep = seasonCache[`${state.id}-${state.season}`]?.episodes?.find(x => x.episode_number === state.episode);
  return (ep?.runtime || tvData?.episode_run_time?.[0] || 0) * 60;
}
function plausibleDuration(d) {
  const expected = expectedRuntime();
  return expected ? d >= expected * 0.5 : d >= 60;
}

function onPlayerEvent(ev) {
  // Ryze's own next button keeps the start time and can't change season, so this
  // page takes over and loads the next episode itself
  if (ev.next) { if (state.type === 'tv') goNextEpisode(); return; }
  trackPlayerEvent(ev);
  // Bard's own move to the next episode at the end drops the link's settings
  // (autoplay, colour, its episode buttons) and stays within the season, so this
  // page does it instead, once the finished episode is recorded
  if (ev.ended && state.server === 2 && state.type === 'tv') goNextEpisode();
}

function trackPlayerEvent(ev) {
  if (state.type === 'tv' && ev.season > 0 && ev.episode > 0 &&
      (ev.season !== state.season || ev.episode !== state.episode)) {
    followEpisode(ev.season, ev.episode);
  }
  if (ev.id != null && String(ev.id) !== String(state.id)) return;

  const s = session;
  if (ev.duration) {
    if (!plausibleDuration(ev.duration)) return;
    s.duration = ev.duration;
  }
  let jumped = false;
  if (ev.time != null && s.duration) {
    s.gotEvents = true;
    const delta = s.lastT == null ? 0 : ev.time - s.lastT;
    if (delta > 0 && delta <= MAX_EVENT_GAP) { s.played += delta; s.loadPlayed += delta; }
    s.lastT = ev.time;
    // Until a player opened at a saved place is really there, it may still report
    // the start of the video, which mustn't replace the place. It counts once it
    // moves forward past the opening seconds, or has played on for a while anyway.
    if (!s.settled) {
      if ((ev.time < WATCH_MIN_RESUME || delta <= 0) && s.loadPlayed < START_GRACE) return;
      s.settled = true;
    } else {
      jumped = Math.abs(delta) > MAX_EVENT_GAP;
    }
    s.time = ev.time;
  }
  if (!s.duration) return;

  const pct = s.time / s.duration;
  const limit = FINISHED_AT[state.type];
  if (s.finished) {
    // The credits keep reporting, which mustn't bring it back. Seeking back does.
    // The URL still follows them, for a refresh or another server.
    if (s.time >= s.finishedAt - 10 || pct >= limit) {
      if (Date.now() - s.lastLocal >= LOCAL_EVERY) { s.lastLocal = Date.now(); syncUrl(); }
      return;
    }
    s.finished = false;
    s.lastLocal = 0;   // it was removed, so save it again right away
  }

  // Seeking shows real interest, wherever it lands, except into the credits
  if (s.played >= SAVE_AFTER || (jumped && s.time >= WATCH_MIN_RESUME && pct < limit)) s.tracked = true;
  if (!s.tracked) return;
  if (pct >= limit || (ev.ended && pct >= 0.5)) { finishSession(); return; }
  saveProgress(ev.stopped || jumped);
}

function buildEntry() {
  const s = session;
  const e = { ...state.meta, media_type: state.type, status: 'watching', updatedAt: Date.now() };
  if (state.type === 'tv') { e.season = s.season; e.episode = s.episode; }
  if (s.time > 0) e.time = Math.floor(s.time);
  if (s.duration) e.duration = Math.floor(s.duration);
  return e;
}

function saveProgress(force = false) {
  const s = session;
  if (!s || s.finished || !state.meta) return;
  const now = Date.now();
  if (!force && now - s.lastLocal < LOCAL_EVERY) return;
  s.lastLocal = now;
  const uid = syncUid();
  storeWatching(uid, watchKey(), buildEntry());
  syncUrl();
  const send = uid && now - s.lastRemote >= (force ? REMOTE_GAP : REMOTE_EVERY);
  if (send || !uid) s.sentTime = s.time;
  if (send) {
    s.lastRemote = now;
    sendQueued(uid, watchKey());
  }
}

// A finished movie is removed. A finished episode moves the show on to the
// next one that has aired, or marks it caught up.
function finishSession() {
  const s = session;
  s.finished = true;
  s.finishedAt = s.time;
  const uid = syncUid();
  if (state.type === 'movie') {
    storeWatching(uid, watchKey(), null);
  } else {
    if (!state.meta) return;
    const e = buildEntry();
    delete e.time;
    delete e.duration;
    const next = nextAiredEpisode();
    if (next) { e.season = next.season; e.episode = next.episode; }
    else e.status = 'caughtup';
    storeWatching(uid, watchKey(), e);
  }
  syncUrl();
  if (uid) sendQueued(uid, watchKey());
}

function nextAiredEpisode() {
  const next = computeNext();
  const last = tvData?.last_episode_to_air;
  if (!next || !last) return null;
  const aired = next.season < last.season_number ||
    (next.season === last.season_number && next.episode <= last.episode_number);
  return aired ? next : null;
}

// The player moved to another episode by itself (auto-next, its own menu):
// the page follows it without reloading the player
function followEpisode(season, episode) {
  clearTimeout(session.noEventsTimer);
  const seasonChanged = season !== state.season;
  state.season = season;
  state.episode = episode;
  state.startAt = 0;
  session = newSession();
  session.gotEvents = true;
  if (seasonChanged) { $('season-select').value = season; populateEpisodes(true); }
  else { $('episode-select').value = episode; updateEpNav(); }
  syncUrl();
  if (state.title) updateTitleBar();
}

// Leaving or hiding the page only writes if the place has changed since the last send
const flushProgress = () => {
  if (session && session.tracked && session.gotEvents && session.time !== session.sentTime) saveProgress(true);
};
window.addEventListener('pagehide', flushProgress);
document.addEventListener('visibilitychange', () => { if (document.hidden) flushProgress(); });

// The account: Firebase only loads when there's something to send, or when this
// browser is signed in but hasn't been told yet which account progress syncs to
let syncLoading = null;

function loadSync() {
  return syncLoading ||= (async () => {
    const base = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;
    const [{ initializeApp }, a, f] = await Promise.all([
      import(`${base}/firebase-app.js`),
      import(`${base}/firebase-auth.js`),
      import(`${base}/firebase-firestore.js`),
    ]);
    const app = initializeApp(FIREBASE_CONFIG);
    const auth = a.getAuth(app);
    await auth.authStateReady();
    const user = auth.currentUser;
    const uid = canSync(user) ? user.uid : null;
    setSyncUid(uid);
    return { f, db: f.getFirestore(app), uid };
  })().catch(err => { syncLoading = null; throw err; });
}

// What can't be sent stays queued; the main page retries it
async function sendQueued(uid, key) {
  try {
    const item = readJsonStore(watchQueueKey(uid))[key];
    if (!item) return;
    const { f, db, uid: current } = await loadSync();
    if (current !== uid) return;
    await writeWatching(f, f.doc(db, 'users', uid), key, item);
    clearQueued(uid, key, item.updatedAt);
  } catch (err) {
    console.warn('Progress not synced yet', err);
  }
}

// TITLE_FIELDS from a TMDB details response, which lists genres in full
function titleMeta(data) {
  const meta = {};
  for (const f of TITLE_FIELDS) if (data[f] != null) meta[f] = data[f];
  if (!meta.genre_ids && Array.isArray(data.genres)) meta.genre_ids = data.genres.map(g => g.id);
  return meta;
}

/* ─── SERVERS ─── */
function buildServers() {
  const grid = $('server-grid');
  grid.innerHTML = '';
  SERVERS.forEach(s => {
    const el = document.createElement('button');
    el.className = 'server-card' + (s.id === state.server ? ' selected' : '');
    el.dataset.id = s.id;
    el.innerHTML = `
      <span class="s-dot"></span>
      <span class="s-meta">
        <span class="s-name">${esc(s.name)}</span>
        <span class="s-note">${esc(s.note)}</span>
      </span>`;
    el.addEventListener('click', () => {
      if (s.id === state.server) return;
      state.server = s.id;
      document.querySelectorAll('.server-card').forEach(c => c.classList.toggle('selected', c === el));
      loadPlayer();
      toast(`Now streaming from ${s.name}`);
    });
    grid.appendChild(el);
  });
}

/* ─── TV SEASON / EPISODE ─── */
async function setupTv() {
  $('tv-panel').hidden = false;
  const seasonSel  = $('season-select');
  const episodeSel = $('episode-select');

  try {
    tvData = await tmdb(`/tv/${state.id}`);
    if (!tvData || (!tvData.name && !tvData.original_name)) throw new Error('not found');
    state.title = tvData.name || tvData.original_name;
    state.meta = titleMeta(tvData);
    updateTitleBar();

    const seasons = (tvData.seasons || []).filter(s => s.season_number > 0);
    seasonSel.innerHTML = (seasons.length ? seasons : [{ season_number: 1, episode_count: 1 }])
      .map(s => `<option value="${s.season_number}" data-eps="${s.episode_count}">Season ${s.season_number} · ${s.episode_count} ep</option>`)
      .join('');
    seasonSel.value = state.season;
    if (!seasonSel.value) { state.season = parseInt(seasonSel.options[0].value); seasonSel.value = state.season; }
  } catch {
    showFatal();
    return;
  }

  await populateEpisodes(true);

  seasonSel.addEventListener('change', async () => {
    state.season = parseInt(seasonSel.value) || 1;
    state.episode = 1;
    await populateEpisodes(true);
    loadPlayer();
  });
  episodeSel.addEventListener('change', () => {
    state.episode = parseInt(episodeSel.value) || 1;
    updateEpNav();
    loadPlayer();
  });

  $('nextep-btn').addEventListener('click', goNextEpisode);
  $('prevep-btn').addEventListener('click', goPrevEpisode);
}

async function populateEpisodes(setToState) {
  const seasonSel  = $('season-select');
  const episodeSel = $('episode-select');
  const opt = seasonSel.options[seasonSel.selectedIndex];
  const fallbackCount = parseInt(opt?.dataset?.eps || 24);

  episodeSel.innerHTML = '<option>Loading…</option>';
  const key = `${state.id}-${state.season}`;
  try {
    let data = seasonCache[key];
    if (!data) { data = await tmdb(`/tv/${state.id}/season/${state.season}`); seasonCache[key] = data; }
    const eps = data?.episodes || [];
    if (!eps.length) throw new Error('no eps');
    episodeSel.innerHTML = eps.map(ep => {
      const d = fmtDate(ep.air_date);
      // Left out when TMDB doesn't know it (often 0 or missing before an episode airs)
      const t = ep.runtime > 0 ? fmtRuntime(ep.runtime) : '';
      return `<option value="${ep.episode_number}">Ep ${ep.episode_number}${d ? ' · ' + d : ''}${t ? ' · ' + t : ''}</option>`;
    }).join('');
  } catch {
    episodeSel.innerHTML = Array.from({ length: fallbackCount }, (_, i) =>
      `<option value="${i+1}">Episode ${i+1}</option>`).join('');
  }

  if (setToState) {
    if (![...episodeSel.options].some(o => parseInt(o.value) === state.episode)) state.episode = 1;
    episodeSel.value = state.episode;
  }
  updateEpNav();
}

function episodeCountFor(seasonNum) {
  const cached = seasonCache[`${state.id}-${seasonNum}`];
  if (cached?.episodes?.length) return cached.episodes.length;
  const s = (tvData?.seasons || []).find(x => x.season_number === seasonNum);
  return s ? s.episode_count : null;
}

function computeNext() {
  const curCount = episodeCountFor(state.season);
  if (curCount && state.episode < curCount) return { season: state.season, episode: state.episode + 1 };
  const nextSeason = state.season + 1;
  const exists = (tvData?.seasons || []).some(s => s.season_number === nextSeason);
  if (exists) return { season: nextSeason, episode: 1 };
  return null;
}

// Back one episode, or to the last episode of the season before
function computePrev() {
  if (state.episode > 1) return { season: state.season, episode: state.episode - 1 };
  const prevSeason = state.season - 1;
  if (prevSeason < 1 || !(tvData?.seasons || []).some(s => s.season_number === prevSeason)) return null;
  return { season: prevSeason, episode: episodeCountFor(prevSeason) };
}

function updateEpNav() {
  const btn = $('nextep-btn');
  const next = computeNext();
  btn.disabled = !next;
  btn.title = next ? `Next: S${next.season} E${next.episode}` : 'No next episode';
  const pbtn = $('prevep-btn');
  const prev = computePrev();
  pbtn.disabled = !prev;
  pbtn.title = !prev ? 'No previous episode'
    : prev.episode ? `Previous: S${prev.season} E${prev.episode}` : `Previous: Season ${prev.season}`;
}

async function goPrevEpisode() {
  const prev = computePrev();
  if (!prev) return;
  if (prev.season !== state.season) {
    // The season's real list decides its last episode, not TMDB's count
    state.season = prev.season;
    $('season-select').value = state.season;
    await populateEpisodes(false);
    const opts = $('episode-select').options;
    state.episode = parseInt(opts[opts.length - 1]?.value) || 1;
  } else state.episode = prev.episode;
  $('episode-select').value = state.episode;
  updateEpNav();
  loadPlayer();
}

async function goNextEpisode() {
  const next = computeNext();
  if (!next) return;
  const seasonChanged = next.season !== state.season;
  state.season = next.season;
  state.episode = next.episode;
  if (seasonChanged) { $('season-select').value = state.season; await populateEpisodes(true); }
  else $('episode-select').value = state.episode;
  updateEpNav();
  loadPlayer();
}

/* ─── MOVIE TITLE ─── */
async function setupMovie() {
  try {
    const data = await tmdb(`/movie/${state.id}`);
    if (!data || (!data.title && !data.original_title)) throw new Error('not found');
    state.title = data.title || data.original_title;
    state.meta = titleMeta(data);
    state.runtime = data.runtime;
  } catch {
    showFatal();
    return;
  }
  updateTitleBar();
}

/* ─── UTILS ─── */
function showFatal() {
  $('main').innerHTML = `
    <div class="fatal">
      <h2>Title not found</h2>
      <p>This title does not exist or could not be loaded.</p>
      <a href="/">Back to TFLIX</a>
    </div>`;
  document.title = 'TFLIX';
}
function esc(s){ return (s||'').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function fmtDate(d){
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt)) return '';
  return dt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
function fmtRuntime(min){
  const h = Math.floor(min / 60), m = min % 60;
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}
function toast(msg){
  const t = $('toast');
  t.innerHTML = `<span class="s-live"></span>${esc(msg)}`;
  t.classList.add('show');
  clearTimeout(t._tm);
  t._tm = setTimeout(() => t.classList.remove('show'), 2200);
}

/* ─── NAV ─── */
$('logo').addEventListener('click', () => { location.href = '/'; });
$('back-btn').addEventListener('click', () => {
  if (history.length > 1 && document.referrer.includes(location.host)) history.back();
  else location.href = '/';
});

/* ─── HELP ─── */
const helpIsOpen = () => $('help-backdrop').classList.contains('open');
renderFaq($('faq-list'));
function openHelp() {
  collapseFaq($('faq-list'));
  $('help-body').scrollTop = 0;
  $('help-backdrop').classList.add('open');
  window.__knavFocus(document.querySelector('.faq-q'));
}
function closeHelp() {
  if (!helpIsOpen()) return;
  $('help-backdrop').classList.remove('open');
  if (document.activeElement && $('help-backdrop').contains(document.activeElement)) document.activeElement.blur();
  window.__knavFocus($('help-btn'));
}
$('help-btn').addEventListener('click', openHelp);
$('help-close').addEventListener('click', closeHelp);
$('help-backdrop').addEventListener('click', e => { if (e.target === $('help-backdrop')) closeHelp(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeHelp(); });
// The Android app's Back asks this first; false means there was nothing to close
window.__tflixBack = () => {
  if (!helpIsOpen()) return false;
  closeHelp();
  return true;
};

/* ─── INIT ─── */
(async function init() {
  state = readParams();
  if (!state) {
    $('main').innerHTML = `
      <div class="fatal">
        <h2>Nothing to play</h2>
        <p>This link is missing the title information.</p>
        <a href="/">Back to TFLIX</a>
      </div>`;
    document.title = 'TFLIX';
    return;
  }

  buildServers();
  loadPlayer();              // start streaming immediately
  if (localStorage.getItem(SIGNED_IN_KEY) && !syncUid()) loadSync().catch(() => {});

  if (state.type === 'tv') await setupTv();
  else await setupMovie();
})();

/* ─── TV / D-PAD NAVIGATION ───
   Same model as the main page: arrow keys + Enter (what a TV remote sends)
   walk the page's controls — back/help buttons → season/episode →
   previous/next episode → server cards. Activates on the first arrow key, deactivates on mouse or
   touch, so pointer users never see it. Back itself is handled outside the
   page (browser/back gesture/Android app). */
(function () {
  let active = false;
  let cur = null;

  const vis = el => !!(el && el.getClientRects().length);

  function setFocus(el, scroll = true) {
    if (!el) return;
    if (cur) cur.classList.remove('kf');
    cur = el;
    el.classList.add('kf');
    if (el.tagName === 'SELECT' || el.tagName === 'BUTTON') el.focus({ preventScroll: true });
    if (scroll) el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
  }

  function getSections() {
    // Help open → only its controls, top to bottom
    if (helpIsOpen())
      return [$('help-close'), ...document.querySelectorAll('.faq-q'), $('help-issues'), $('help-src')].map(el => ({ items: [el] }));
    const secs = [];
    const header = [$('back-btn'), $('help-btn')].filter(vis);
    if (header.length) secs.push({ items: header });
    const tv = $('tv-panel');
    if (tv && !tv.hidden) {
      const sels = [$('season-select'), $('episode-select')].filter(vis);
      if (sels.length) secs.push({ items: sels });
      const epNav = [$('prevep-btn'), $('nextep-btn')].filter(vis);
      if (epNav.length) secs.push({ items: epNav });
    }
    // The player itself is a focus stop: selecting it just scrolls the video
    // to the middle of the screen (handy on a TV). It's a cross-origin iframe,
    // so we never send real focus into it — setFocus only adds the highlight
    // and scrolls; Enter on it is a harmless no-op click on the wrapper.
    const player = $('player-wrap');
    if (vis(player)) secs.push({ items: [player] });
    document.querySelectorAll('.server-card').forEach(c => { if (vis(c)) secs.push({ items: [c] }); });
    return secs;
  }

  /* The help dialog moves focus into itself on open and back on close */
  window.__knavFocus = el => { if (active && vis(el)) setFocus(el, false); };

  function focusInitial() {
    const sel = document.querySelector('.server-card.selected');
    if (sel && vis(sel)) { setFocus(sel); return; }
    const secs = getSections();
    if (secs.length) setFocus(secs[0].items[0]);
  }

  function move(dx, dy) {
    const secs = getSections();
    if (!secs.length) return;
    const si = secs.findIndex(s => s.items.indexOf(cur) >= 0);
    if (si < 0) { focusInitial(); return; }
    const sec = secs[si];
    const ii = sec.items.indexOf(cur);

    if (dx) {
      const ni = ii + dx;
      if (ni >= 0 && ni < sec.items.length) setFocus(sec.items[ni]);
      return;
    }
    if (dy) {
      const ns = secs[si + dy];
      if (!ns) return;
      setFocus(ns.items[Math.max(0, Math.min(ii, ns.items.length - 1))]);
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

    if (k === 'Enter') {
      if (!cur) { focusInitial(); return; }
      if (cur.tagName === 'SELECT') {
        // Older WebViews lack showPicker — there the native Enter opens it.
        if (typeof cur.showPicker === 'function') { e.preventDefault(); try { cur.showPicker(); } catch (err) {} }
        return;
      }
      e.preventDefault();
      cur.click();
      return;
    }

    if (arrows[k]) { e.preventDefault(); move(arrows[k][0], arrows[k][1]); }
  });

  ['mousemove', 'mousedown', 'touchstart'].forEach(ev =>
    document.addEventListener(ev, () => {
      if (!active) return;
      active = false;
      document.documentElement.classList.remove('keynav');
    }, { passive: true }));
})();
