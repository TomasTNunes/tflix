/* ───────────────────────────────────────────────────────────────
   TFLIX Desktop — the remote (or keyboard) on the stream players

   The same as the Android TV app's (PlayerCursor.kt, PlayerButtons.kt),
   for a computer under a TV driven by a remote, an air mouse or a
   keyboard. The players live in cross-origin iframes, so the site's key
   navigation can highlight one but never reach its buttons. With the
   site's TV Mode on (profile menu), the app takes the arrows while
   they're on the player:

     A stream page opens            highlight the player, go into it
     Enter on the highlighted       go into it
     player
     Enter on a server card         pick that server, then go into it

     Nothing on screen   Enter pauses and plays, ← 15 s back, → 30 s forward
                         (held, or several in a row, add up to one jump),
                         ↑ ↓ bring the controls up, on Play
     A button has the    arrows go to the next one, Enter presses it;
     ring                on the time bar ← → skip
     Hold Enter          change to the cursor, and back
     Backspace, Back     close a menu, leave fullscreen, then the player
     Esc                 the same; in fullscreen, Chromium itself takes it
                         to leave fullscreen
     The mouse           moving it hands the player back to it

   player-buttons.js (the Android app's, shared) finds the buttons inside
   the embed. This presses them with a real mouse, which a page can't
   fake: through the Chrome DevTools protocol, the one way to reach a
   cross-origin frame. preload-main.js draws the ring, the cursor and the
   hints in the page. Outside the player, the keys work as they always did.
   ─────────────────────────────────────────────────────────────── */

const { app, ipcMain, screen } = require('electron');
const path = require('path');
const fs = require('fs');

const BACK_SECONDS = 15;
const FORWARD_SECONDS = 30;
const HELD_MOVE_MS = 160;      // a held arrow: time between buttons…
const HELD_SKIP_MS = 250;      // …and between skips, which grow as it stays held
const FASTER_AFTER_MS = 2500;
const NO_ANSWER_MS = 700;      // no video there (or a player this can't reach)
const MESSAGE_MS = 1200;
const STEP = 14;               // the cursor: one press…
const STEP_GROWTH = 4;         // …and added per repeat while a key is held
const MAX_HOLD_REPEATS = 16;
const HIDE_AFTER_MS = 3000;
const TAP_MS = 50;
const HINT_MS = 6000;
const HOLD_OK_MS = 600;
const BUTTONS_AWAKE_MS = 6000; // a player's controls are kept up this long after a key…
const NUDGE_MS = 1000;         // …by moving the mouse this often
const AFTER_SERVER_PICK_MS = 250;
const READY_CHECK_MS = 250;    // a new stream page: how often to check it's laid out
const MAX_READY_CHECKS = 16;   // ~4 s, then go ahead anyway
const BOUNDS_WAIT_MS = 200;    // the window or the page moved: read the player's place after this
const MOUSE_GRACE_MS = 30;     // the app's own mouse events reach the mouse hook too

const BUTTONS_HINT = 'OK pauses  ·  ◀ 15 s  ·  30 s ▶  ·  ▲▼ buttons  ·  Hold OK for the cursor';
const CURSOR_HINT = 'Arrows move the cursor  ·  OK clicks  ·  Hold OK for the buttons';

// What the site's key navigation has highlighted, if anything
const HIGHLIGHTED_PLAYER = '.player-wrap.kf';
const HIGHLIGHTED_SERVER = '.server-card.kf';
const PLAYER = '#player-wrap';
// Set on a stream page once the remote went in by itself (or a key came first)
const AUTO_DONE = '__tflixAutoCursorDone';
// The site's TV Mode switch (assets/lite.js). Off by default on computers.
const TV_MODE_OFF = "!(typeof isTVMode === 'function' && isTVMode())";

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const BACK_KEYS = ['Backspace', 'Escape', 'BrowserBack'];

/* player-buttons.js: the Android app's file, which electron-builder packs next
   to this one; `npm start` uses it in place. preload-main.js asks for it once
   per embed, and runs it there before the embed's own scripts. */
const BUTTONS_SCRIPT = app.isPackaged
  ? path.join(__dirname, 'player-buttons.js')
  : path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'assets', 'player-buttons.js');
let buttonsScript = null;

const remotes = new Map();   // webContents → its PlayerRemote

ipcMain.on('tflix:player-buttons', (e) => {
  if (buttonsScript === null) {
    try { buttonsScript = fs.readFileSync(BUTTONS_SCRIPT, 'utf8'); } catch { buttonsScript = ''; }
  }
  e.returnValue = remotes.has(e.sender) ? buttonsScript : '';
});
// From inside the player (player-buttons.js, and the preload's clickable check).
// Any frame can send these, ads' included: all they can do is move the ring or
// click inside the player, and only while the remote is on it.
ipcMain.on('tflix:player', (e, data) => remotes.get(e.sender)?.onMessage(String(data)));
// The page scrolled under the ring (preload-main.js, only while something is drawn)
ipcMain.on('tflix:remote-moved', (e) => remotes.get(e.sender)?.refreshBounds());
// Whether the pages are to leave Enter alone (preload-main.js, as each frame loads)
ipcMain.on('tflix:remote-keys', (e) => { e.returnValue = !!remotes.get(e.sender)?.active; });

class PlayerRemote {
  constructor(win) {
    this.win = win;
    this.wc = win.webContents;
    remotes.set(this.wc, this);
    this.wc.once('destroyed', () => remotes.delete(this.wc));

    this.bounds = { left: 0, top: 0, right: 1, bottom: 1 };   // the player, in the page's CSS pixels
    this.fullscreen = false;
    this.active = false;              // the remote is on the player…
    this.cursorOn = false;            // …moving the cursor, rather than between its buttons
    this.cursorOnByItself = false;
    this.cursorX = 0;
    this.cursorY = 0;
    this.cursorFaded = false;
    this.overClickable = false;
    this.presses = 0;                 // the cursor's clicks, for the ring each one leaves
    this.pill = null;

    // The button with the ring, in the player's own pixels, and the player's size in them
    this.box = null;
    this.pageWidth = 1;
    this.pageHeight = 1;
    this.onTimeBar = false;
    this.inMenu = false;              // the button is in a menu the remote opened
    this.lastPress = 0;
    this.lastHeldStep = 0;
    this.unanswered = '';
    this.backPastMenu = null;

    this.heldKey = '';
    this.heldSince = 0;
    this.repeats = 0;
    this.okIsDown = false;
    this.autoEnterPending = false;
    this.readyChecks = 0;
    this.awakeUntil = 0;
    this.nudge = 1;
    this.synthetic = 0;               // the app's own mouse events, on their way
    this.mousePoint = null;           // where the real mouse was when the remote went in
    this.timers = {};

    this.wc.on('before-input-event', (e, input) => this.onKey(e, input));
    this.wc.on('before-mouse-event', (_e, mouse) => this.onMouse(mouse));
    // A new page: the remote was on the old page's player
    this.wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) this.exit();
    });
    this.wc.on('did-finish-load', () => {
      let url = null;
      try { url = new URL(this.wc.getURL()); } catch {}
      if (url && /^https?:$/.test(url.protocol) && /^\/stream(\/|$)/.test(url.pathname)) this.enterOnStreamPage();
    });
    this.wc.on('enter-html-full-screen', () => { this.fullscreen = true; this.refreshBounds(); });
    this.wc.on('leave-html-full-screen', () => { this.fullscreen = false; this.refreshBounds(); });
    win.on('resize', () => this.refreshBounds());
  }

  /* ─── Timers, by name ─── */
  later(name, ms, fn) {
    clearTimeout(this.timers[name]);
    this.timers[name] = setTimeout(() => { delete this.timers[name]; fn(); }, ms);
  }
  cancel(...names) {
    names.forEach((name) => { clearTimeout(this.timers[name]); delete this.timers[name]; });
  }

  js(code) {
    if (this.wc.isDestroyed()) return Promise.resolve(null);
    return this.wc.executeJavaScript(code).catch(() => null);
  }

  /* ─── Keys ─── */
  onKey(event, input) {
    if (input.type !== 'keyDown' && input.type !== 'keyUp') return;
    if (input.alt || input.control || input.meta || input.shift) return;
    const down = input.type === 'keyDown';
    const key = input.key;

    if (!this.active) {
      if (this.autoEnterPending && down) this.cancelEnterOnStreamPage();
      // The key still reaches the site: it picks a server card, and does nothing on the player.
      if (key === 'Enter' && down && !input.isAutoRepeat) this.onOkOnSite();
      return;
    }

    if (down) {
      if (input.isAutoRepeat && key === this.heldKey) this.repeats++;
      else { this.heldKey = key; this.heldSince = Date.now(); this.repeats = 0; }
    } else if (key === this.heldKey) {
      this.heldKey = '';
    }

    const arrow = ARROWS[key];
    if (arrow) {
      event.preventDefault();
      if (!down) return;
      const [dx, dy] = arrow;
      if (!this.cursorOn) this.onArrow(dx, dy);
      else {
        const step = STEP + Math.min(this.repeats, MAX_HOLD_REPEATS) * STEP_GROWTH;
        this.moveTo(this.cursorX + dx * step, this.cursorY + dy * step);
      }
    } else if (key === 'Enter') {
      // Not stopped here: Chromium would then drop its keyUp, which tells a
      // short OK from a held one. The pages leave it alone (blockEnter).
      this.onOk(down, input.isAutoRepeat);
    } else if (BACK_KEYS.includes(key)) {
      event.preventDefault();
      if (down && !input.isAutoRepeat) this.back();
    } else if (key === ' ' && !this.cursorOn) {
      // A keyboard's pause, as on the player itself
      event.preventDefault();
      if (down && !input.isAutoRepeat) this.send('toggle');
    }
  }

  /* A short OK acts when it's let go, as it may still turn out to be a held one. */
  onOk(down, isRepeat) {
    if (down && !isRepeat) {
      this.okIsDown = true;
      this.later('okHeld', HOLD_OK_MS, () => {
        this.okIsDown = false;
        this.cursorOnByItself = false;
        this.showCursor(!this.cursorOn);
        this.say(this.cursorOn ? CURSOR_HINT : BUTTONS_HINT, HINT_MS);
      });
    } else if (!down && this.okIsDown) {
      this.forgetOk();
      if (this.cursorOn) this.click();
      else {
        if (this.box) this.keepAwake();
        this.send(this.box ? 'ok' : 'toggle');
      }
    }
  }
  forgetOk() {
    this.okIsDown = false;
    this.cancel('okHeld');
  }

  onArrow(dx, dy) {
    const now = Date.now();
    const held = this.repeats > 0;
    const skips = dx !== 0 && (!this.box || this.onTimeBar);
    if (held && now - this.lastHeldStep < (skips ? HELD_SKIP_MS : HELD_MOVE_MS)) return;
    this.lastHeldStep = now;

    if (skips) {
      const faster = Math.min(Math.floor((now - this.heldSince) / FASTER_AFTER_MS), 3);
      const seconds = (dx > 0 ? FORWARD_SECONDS : -BACK_SECONDS) * 2 ** faster;
      if (this.box) this.keepAwake();
      this.send('skip', { seconds });
      return;
    }
    if (!this.box) {
      if (held) return;
      this.hoverAt(this.centerX, this.centerY);
      this.send('show');
      return;
    }
    this.keepAwake();
    this.send(dx < 0 ? 'left' : dx > 0 ? 'right' : dy < 0 ? 'up' : 'down');
  }

  /* Back: a menu of the player's that the remote opened closes first, then
     fullscreen, then the remote leaves the player. If the menu turns out to
     be closed already, or the player doesn't answer, Back goes on. */
  back() {
    if (this.inMenu && !this.cursorOn) {
      this.backPastMenu = () => this.goBackPastMenu();
      this.keepAwake();
      this.send('back', {}, false);
      this.later('noMenuAnswer', NO_ANSWER_MS, () => this.menuWasClosed());
      return;
    }
    this.goBackPastMenu();
  }
  menuWasClosed() {
    this.cancel('noMenuAnswer');
    const back = this.backPastMenu;
    if (!back) return;
    this.backPastMenu = null;
    this.inMenu = false;
    back();
  }
  goBackPastMenu() {
    if (this.fullscreen) this.js('document.fullscreenElement && document.exitFullscreen(), 0');
    else this.exit();
  }

  /* A real mouse took over: the remote leaves the player. The app's own mouse
     events come here too, and so does the one the system sends when the
     window changes size under a resting mouse: only real movement counts. */
  onMouse(mouse) {
    if (!this.active || this.synthetic > 0) return;
    if (/^mouse(Move|Enter|Leave)$/.test(mouse.type)) {
      const now = screen.getCursorScreenPoint();
      const was = this.mousePoint;
      this.mousePoint = now;
      if (was && now.x === was.x && now.y === was.y) return;
    }
    this.exit(true);
  }

  /* ─── To the player ─── */
  send(key, extra = {}, waitForAnswer = true) {
    const message = JSON.stringify({ tflixButtons: key, press: ++this.lastPress, ...extra });
    this.js(`(function () { var f = document.getElementById('player');
      if (f) f.contentWindow.postMessage(${message}, '*'); })()`);
    this.cancel('noAnswer');
    if (!waitForAnswer) return;
    this.unanswered = key;
    // Nothing to pause yet: what a person would do is click the player
    this.later('noAnswer', NO_ANSWER_MS, () => {
      if (this.unanswered === 'toggle') this.clickAt(this.centerX, this.centerY);
      else this.takeOver();
    });
  }

  /* ─── From the player (player-buttons.js) ─── */
  onMessage(data) {
    if (data === 'clickable' || data === 'plain') { this.setOverClickable(data === 'clickable'); return; }
    if (!this.active || this.cursorOn) return;
    let message;
    try { message = JSON.parse(data); } catch { return; }
    if (!message || typeof message.type !== 'string') return;
    switch (message.type) {
      case 'heard': this.cancel('noAnswer'); break;
      case 'ring': this.showRing(message); break;
      case 'gone': this.hideRing(); this.letSleep(); break;
      case 'tap': {
        const at = numbers(message.box, 2);
        if (!at) break;
        this.readPageSize(message);
        this.clickAt(this.windowX(at[0]), this.windowY(at[1]));
        break;
      }
      case 'tapMiddle': this.clickAt(this.centerX, this.centerY); break;
      case 'nothing': this.takeOver(); break;
      case 'closingMenu': this.cancel('noMenuAnswer'); this.backPastMenu = null; break;
      case 'noMenu': this.menuWasClosed(); break;
      case 'playing': this.say(message.playing ? 'Playing' : 'Paused', MESSAGE_MS); break;
      case 'skipped': {
        const by = Number(message.by) || 0;
        this.say(`${by < 0 ? '−' : '+'}${time(Math.abs(by))}   ·   ${time(Number(message.at) || 0)}`, MESSAGE_MS);
        break;
      }
    }
  }

  readPageSize(message) {
    this.pageWidth = Math.max(Number(message.width) || 1, 1);
    this.pageHeight = Math.max(Number(message.height) || 1, 1);
  }
  windowX(x) { return this.bounds.left + x / this.pageWidth * (this.bounds.right - this.bounds.left); }
  windowY(y) { return this.bounds.top + y / this.pageHeight * (this.bounds.bottom - this.bounds.top); }
  get centerX() { return (this.bounds.left + this.bounds.right) / 2; }
  get centerY() { return (this.bounds.top + this.bounds.bottom) / 2; }

  showRing(message) {
    const box = numbers(message.box, 6);
    if (!box) return;
    this.readPageSize(message);
    this.box = box;
    this.onTimeBar = !!message.isTimeBar;
    this.inMenu = !!message.menu;
    this.draw();
    // The mouse follows, so the player keeps its controls up and shows the button's name
    if (message.moved) this.hoverAt(this.windowX(box[4]), this.windowY(box[5]));
  }
  hideRing() {
    this.box = null;
    this.onTimeBar = false;
    this.inMenu = false;
    this.draw();
  }
  leaveButtons() {
    this.cancel('noAnswer', 'noMenuAnswer');
    this.backPastMenu = null;
    this.hideRing();
    this.send('leave', {}, false);
  }

  /* ─── Between the buttons and the cursor ─── */
  showCursor(on, quietly = false) {
    if (this.cursorOn === on) return;
    this.cursorOn = on;
    if (on) {
      this.cancel('keepMoving');
      this.leaveButtons();
      this.moveTo(this.centerX, this.centerY);
    } else {
      this.cancel('hide');
      this.overClickable = false;
      this.draw();
      if (!quietly) this.hoverOutside();
    }
  }

  /* player-buttons.js found nothing to go to. */
  takeOver() {
    if (!this.active || this.cursorOn) return;
    this.cursorOnByItself = true;
    this.showCursor(true);
    this.say(CURSOR_HINT, HINT_MS);
  }

  /* The preload, as the cursor crosses a player's controls. */
  setOverClickable(clickable) {
    const over = clickable && this.active;
    if (over === this.overClickable) return;
    this.overClickable = over;
    if (this.cursorOn) this.draw();
  }

  /* ─── Turning it on and off ─── */
  async onOkOnSite() {
    const result = await this.js(`${TV_MODE_OFF} ? '' : document.querySelector('${HIGHLIGHTED_SERVER}') ? 'server' :
      document.querySelector('${HIGHLIGHTED_PLAYER}') ? 'player' : ''`);
    if (result === 'player') this.enter();
    // Let the site load the server first, then move its highlight to the player.
    else if (result === 'server') {
      this.later('serverPick', AFTER_SERVER_PICK_MS, async () => {
        await this.js(`window.__knavFocus && window.__knavFocus(document.querySelector('${PLAYER}'))`);
        this.enter();
      });
    }
  }

  /* A stream page just loaded: start on the player, as picking a server does.
     A TV show's season and episode panel appears a moment later, above the
     player, so wait for it. The page remembers (AUTO_DONE), and any key
     pressed before then leaves the remote where it is. */
  enterOnStreamPage() {
    this.readyChecks = 0;
    this.autoEnterPending = true;
    this.later('ready', 0, () => this.checkStreamPageReady());
  }
  async checkStreamPageReady() {
    const result = await this.js(`(function () {
      if (${TV_MODE_OFF} || window.${AUTO_DONE} || !document.querySelector('${PLAYER}')) return 'none';
      var panel = document.getElementById('tv-panel');
      var tv = /[?&]type=tv(&|$)/.test(location.search);
      return !tv || (panel && !panel.hidden) ? 'ready' : 'wait';
    })()`);
    if (!this.autoEnterPending) return;
    if (this.active || result === 'none' || result === null) this.autoEnterPending = false;
    else if (result === 'wait' && ++this.readyChecks < MAX_READY_CHECKS) this.later('ready', READY_CHECK_MS, () => this.checkStreamPageReady());
    else { this.autoEnterPending = false; this.highlightPlayerAndEnter(); }
  }
  // The site's key navigation starts on the first arrow key: start it, then
  // move its highlight to the player, which enter() looks for.
  async highlightPlayerAndEnter() {
    await this.js(`(function () {
      if (window.${AUTO_DONE}) return;
      window.${AUTO_DONE} = true;
      if (!document.documentElement.classList.contains('keynav'))
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown',
          keyCode: 40, which: 40, bubbles: true, cancelable: true }));
      window.__knavFocus && window.__knavFocus(document.querySelector('${PLAYER}'));
    })()`);
    this.enter();
  }
  cancelEnterOnStreamPage() {
    this.autoEnterPending = false;
    this.cancel('ready');
    this.js(`window.${AUTO_DONE} = true;`);
  }

  async enter() {
    const found = await this.readPlayerBounds(HIGHLIGHTED_PLAYER, true);
    if (!found || this.active) return;
    this.active = true;
    this.blockEnter();
    this.mousePoint = screen.getCursorScreenPoint();
    this.say(BUTTONS_HINT, HINT_MS);
  }

  exit(byMouse = false) {
    this.autoEnterPending = false;   // a new page, or Back while it waited
    this.cancel('ready', 'serverPick');
    if (!this.active) return;
    this.active = false;
    this.blockEnter();
    this.forgetOk();
    this.cursorOnByItself = false;
    this.showCursor(false, true);
    this.cancel('keepMoving', 'hide', 'pill');
    this.leaveButtons();
    this.pill = null;
    this.draw();
    if (!byMouse) this.hoverOutside();
    // Clicks moved the focus into the iframe; hand the keys back to the site.
    this.js('if (document.activeElement) document.activeElement.blur(); window.focus();');
    this.later('detach', 500, () => {
      try { if (!this.active && this.wc.debugger.isAttached()) this.wc.debugger.detach(); } catch {}
    });
  }

  /* Every frame's preload stops Enter from reaching the page while the remote
     is on the player (and asks, as a frame loads). */
  blockEnter() {
    if (this.wc.isDestroyed()) return;
    for (const frame of this.wc.mainFrame.framesInSubtree) {
      try { frame.send('tflix:remote-keys', this.active); } catch {}
    }
  }

  say(text, forMs) {
    this.pill = text;
    this.draw();
    this.later('pill', forMs, () => { this.pill = null; this.draw(); });
  }

  /* ─── Where the player is ─── */
  async readPlayerBounds(selector, scroll) {
    const result = await this.js(`(function () {
      if (document.fullscreenElement) return [0, 0, innerWidth, innerHeight].join(',');
      var el = document.querySelector('${selector}');
      if (!el) return '';
      ${scroll ? "el.scrollIntoView({ block: 'center', behavior: 'instant' });" : ''}
      var r = (document.getElementById('player') || el).getBoundingClientRect();
      return [r.left, r.top, r.right, r.bottom].join(',');
    })()`);
    const parts = typeof result === 'string' ? result.split(',').map(Number) : [];
    if (parts.length !== 4 || !parts.every(Number.isFinite) || parts[2] <= parts[0] || parts[3] <= parts[1]) return false;
    [this.bounds.left, this.bounds.top, this.bounds.right, this.bounds.bottom] = parts;
    return true;
  }

  /* Fullscreen, a window resized, or the page scrolled: the player moved. */
  refreshBounds() {
    if (!this.active) return;
    this.later('bounds', BOUNDS_WAIT_MS, async () => {
      if (!this.active || !(await this.readPlayerBounds(PLAYER, false))) return;
      if (this.cursorOn) this.moveTo(this.cursorX, this.cursorY);
      else this.draw();
    });
  }

  /* ─── Drawing (preload-main.js) ─── */
  draw() {
    if (this.wc.isDestroyed()) return;
    const gap = 6;   // the ring's own width and the space inside it
    const b = this.active && !this.cursorOn && this.box;
    this.wc.send('tflix:remote-draw', {
      ring: b ? [this.windowX(b[0]) - gap, this.windowY(b[1]) - gap, this.windowX(b[2]) + gap, this.windowY(b[3]) + gap] : null,
      cursor: this.active && this.cursorOn
        ? { x: this.cursorX, y: this.cursorY, faded: this.cursorFaded, clickable: this.overClickable, presses: this.presses }
        : null,
      // Above the players' control bars
      pill: this.active && this.pill ? { text: this.pill, x: this.centerX, y: Math.max(this.bounds.bottom - 96, this.centerY) } : null,
    });
  }

  /* ─── Moving and clicking ─── */
  clampX(x) { return Math.min(Math.max(x, this.bounds.left), this.bounds.right - 1); }
  clampY(y) { return Math.min(Math.max(y, this.bounds.top), this.bounds.bottom - 1); }

  moveTo(x, y) {
    this.cursorX = this.clampX(x);
    this.cursorY = this.clampY(y);
    this.wake();
    // Players show their controls when a mouse moves over them.
    this.hover();
  }

  /* For the buttons: the same mouse, without the cursor showing. */
  hoverAt(x, y) {
    this.cursorX = this.clampX(x);
    this.cursorY = this.clampY(y);
    this.keepAwake();
  }

  /* Players hide their controls 2 or 3 seconds after the mouse stops, too soon
     to look for a button: for a while after each key, it keeps moving by a pixel. */
  keepAwake() {
    this.awakeUntil = Date.now() + BUTTONS_AWAKE_MS;
    this.keepMoving();
  }
  keepMoving() {
    this.cancel('keepMoving');
    if (!this.active || this.cursorOn) return;
    if (Date.now() >= this.awakeUntil) { this.hoverOutside(); return; }
    this.nudge = -this.nudge;
    this.cursorX = this.clampX(this.cursorX + this.nudge);
    this.hover();
    this.later('keepMoving', NUDGE_MS, () => this.keepMoving());
  }
  /* The ring is gone: nothing to keep up any more. */
  letSleep() {
    this.cancel('keepMoving');
    if (this.active && !this.cursorOn) this.hoverOutside();
  }

  clickAt(x, y) {
    if (!this.active) return;
    this.cursorX = this.clampX(x);
    this.cursorY = this.clampY(y);
    this.press();
  }
  click() {
    this.wake();
    this.presses++;
    this.draw();
    this.press();
  }
  async press() {
    const x = this.cursorX, y = this.cursorY;
    await this.mouse('mouseMoved', x, y);
    await this.mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 });
    setTimeout(() => this.mouse('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: 1 }), TAP_MS);
  }

  // The cursor fades after a while, and the mouse leaves the player too, so
  // players that keep their controls up while a mouse is over them (Bard)
  // hide them like the others.
  wake() {
    this.cursorFaded = false;
    this.draw();
    this.later('hide', HIDE_AFTER_MS, () => {
      this.hoverOutside();
      this.cursorFaded = true;
      this.draw();
      if (this.cursorOnByItself) this.showCursor(false);
    });
  }

  hover() { return this.mouse('mouseMoved', this.cursorX, this.cursorY); }
  // Just off the page, so the player sees the mouse leave
  hoverOutside() { return this.mouse('mouseMoved', -1, -1); }

  /* A mouse event as the page sees a real one: through the DevTools protocol,
     the one way into a cross-origin frame (sendInputEvent stops at the page). */
  async mouse(type, x, y, extra = {}) {
    try {
      if (!this.wc.debugger.isAttached()) this.wc.debugger.attach('1.3');
    } catch {
      return;   // DevTools has it
    }
    this.cancel('detach');
    this.synthetic++;
    try {
      await this.wc.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, ...extra });
    } catch {
      // The page went away
    } finally {
      setTimeout(() => { this.synthetic--; }, MOUSE_GRACE_MS);
    }
  }
}

function numbers(list, count) {
  if (!Array.isArray(list) || list.length < count) return null;
  const out = list.slice(0, count).map(Number);
  return out.every(Number.isFinite) ? out : null;
}

function time(seconds) {
  const pad = (n) => String(n).padStart(2, '0');
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}:${pad(seconds % 60)}`;
  return `${Math.floor(seconds / 3600)}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}

module.exports = { PlayerRemote };
