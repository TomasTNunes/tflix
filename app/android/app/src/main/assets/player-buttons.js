/* ───────────────────────────────────────────────────────────────
   TFLIX Android TV — the remote on a player's own buttons

   MainActivity runs this before any page script, in every frame, on TVs
   only; the desktop app (app/desktop/player-remote.js) in every embed.
   It's the half of PlayerButtons.kt that lives inside the embed:
   the app sends down what the remote did, and this finds the button to go
   to and answers with where it is. The app draws the ring and does the
   pressing, with a real touch.

   Nothing here knows any player. On each key press it looks at what is
   clickable and visible at that moment, so a player that changes its
   design still works, and one where it finds nothing gets the cursor.
   ─────────────────────────────────────────────────────────────── */
(function () {
  if (window.top === window.self || !window.tflixCursor) return;

  var CLICKABLE = 'a[href],button,input:not([type=hidden]),select,label,summary,[onclick],' +
    '[role=button],[role=link],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],' +
    '[role=option],[role=slider],[role=tab],[role=switch],[role=radio]';
  var CHECK_MS = 300;        // how often to check that the button with the ring is still there
  var SEEK_AFTER_MS = 400;   // several skips in a row: one jump, this long after the last

  // The app draws the ring: no second one from the browser around whatever has
  // the focus. From the remote's first key, as the desktop app runs this for
  // everyone, and a keyboard without TV Mode still wants the browser's.
  var noOutline = false;
  function hideOutline() {
    if (noOutline) return;
    noOutline = true;
    try {
      var sheet = new CSSStyleSheet();
      sheet.replaceSync('*:focus, *:focus-visible { outline: none !important; }');
      document.adoptedStyleSheets = document.adoptedStyleSheets.concat(sheet);
    } catch (e) {}
  }

  var target = null;         // the button with the ring
  var columnX = 0;           // where ↑ and ↓ aim, so crossing the time bar keeps the side
  var opener = null;         // the button that opened the current menu
  var menuItems = [];        // the options it showed, in each of its panels
  var checking = 0;
  var sent = '';             // the last place sent to the app

  /* ─── Answers to the app ───
     The app only knows where the player is in the window, so a nested frame's
     answer goes up frame by frame, each adding where that frame sits in it.
     Some players pass every message up as well (Xayah), so each answer has an
     id, and goes up once: else a tap would be two. */
  var passedUp = [];
  function answer(message) {
    if (!message.id) message.id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    if (message.box) { message.width = innerWidth; message.height = innerHeight; }
    if (window.parent === window.top) window.tflixCursor.postMessage(JSON.stringify(message));
    else window.parent.postMessage({ tflixAnswer: message }, '*');
  }
  function answerFromChild(e) {
    var message = e.data.tflixAnswer, frames = document.querySelectorAll('iframe');
    if (!message || typeof message !== 'object' || !message.id || passedUp.indexOf(message.id) >= 0) return;
    passedUp.push(message.id);
    if (passedUp.length > 50) passedUp.shift();
    for (var i = 0; i < frames.length; i++) {
      if (frames[i].contentWindow !== e.source) continue;
      if (message.box) {
        var r = frames[i].getBoundingClientRect();
        message.box = message.box.map(function (v, n) { return v + (n % 2 ? r.top : r.left); });
      }
      answer(message);
      return;
    }
  }

  /* ─── Finding the buttons ─── */
  function parentOf(el) {
    return el.parentElement || (el.getRootNode().host || null);   // out of a shadow root too
  }
  function contains(outer, el) {
    for (; el; el = parentOf(el)) if (el === outer) return true;
    return false;
  }
  function elementAt(x, y) {
    var root = document, found = null, el;
    while ((el = root.elementFromPoint(x, y)) && el !== found) {
      found = el;
      if (!el.shadowRoot) break;
      root = el.shadowRoot;
    }
    return found;
  }
  function isShown(el) {
    if (getComputedStyle(el).visibility !== 'visible') return false;
    var opacity = 1;
    for (var p = el; p; p = parentOf(p)) {
      opacity *= parseFloat(getComputedStyle(p).opacity);
      if (opacity < 0.15) return false;
    }
    return true;
  }
  function label(el) {
    var icon = el.querySelector('svg');
    return [el.getAttribute('aria-label'), el.title, el.tagName, el.getAttribute('class'), el.id,
      icon && icon.getAttribute('class')].join(' ');
  }
  function text(el) { return (el.innerText || '').trim(); }
  function isClickable(el) {
    if (el.matches(CLICKABLE)) {
      // A link out of the player is an ad or a credit, and the app wouldn't open it
      return !(el.tagName === 'A' && (el.target === '_blank' || (/^https?:$/.test(el.protocol) && el.origin !== location.origin)));
    }
    // Children inherit the hand pointer: only the outermost one with it counts
    if (getComputedStyle(el).cursor !== 'pointer') return false;
    var parent = parentOf(el);
    return !parent || getComputedStyle(parent).cursor !== 'pointer';
  }

  /* Where an element is and which point of it to press, or null if it can't be
     seen there: outside the frame, transparent, or with something over it. */
  function place(el) {
    var r = el.getBoundingClientRect();
    var left = Math.max(r.left, 0), top = Math.max(r.top, 0);
    var right = Math.min(r.right, innerWidth), bottom = Math.min(r.bottom, innerHeight);
    var w = right - left, h = bottom - top;
    if (w < 8 || h < 3 || w * h > innerWidth * innerHeight * 0.3 || !isShown(el)) return null;
    var spots = [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75]];
    for (var i = 0; i < spots.length; i++) {
      var x = left + w * spots[i][0], y = top + h * spots[i][1], hit = elementAt(x, y);
      if (hit && contains(el, hit)) {
        return {
          el: el, left: left, top: top, right: right, bottom: bottom, x: x, y: y,
          isTimeBar: w > innerWidth * 0.5 && h < 60,
          slider: sliderIn.get(el),
        };
      }
    }
    return null;
  }

  var SLIDER = '[role=slider],input[type=range]';
  function isSlider(el) {
    return el.matches(SLIDER) || !!el.querySelector(SLIDER) ||
      !!(el.shadowRoot && el.shadowRoot.querySelector(SLIDER)) || /(range|slider)$/i.test(el.tagName);
  }

  /* ─── A menu's sliders ───
     Subtitle position, opacity, speed… (Ekko). The control itself is often
     hidden or just the knob, so the ring goes around the bar it's in. Only
     while a menu is open, and not the sliders that were there before it: those
     are the player's own volume and time bar. */
  var sliderIn = new WeakMap();   // a menu slider's bar → its control
  var ownSliders = null;          // the player's own; null with no menu open
  function barOf(control) {
    var bar = control;
    for (var p = parentOf(bar); p && p !== document.body; p = parentOf(p)) {
      if (p.getBoundingClientRect().height > 48 || p.querySelectorAll(SLIDER).length > 1 || p.querySelector('button,select,a[href]')) break;
      bar = p;
    }
    return bar;
  }
  function everySlider(root, found) {
    root.querySelectorAll('*').forEach(function (el) {
      if (el.matches(SLIDER)) found.push(el);
      if (el.shadowRoot) everySlider(el.shadowRoot, found);
    });
    return found;
  }
  function menuSliderBar(control) {
    if (!ownSliders || ownSliders.indexOf(control) >= 0 || /\b(volume|mute)\b/i.test(label(control))) return null;
    var bar = barOf(control);
    if (bar.getBoundingClientRect().width > innerWidth * 0.5) return null;   // the time bar
    sliderIn.set(bar, control);
    return bar;
  }
  // ← → on one: a step at a time, or a 40th of the way where steps are tiny
  function adjust(control, dx) {
    if (control.disabled || control.getAttribute('aria-disabled') === 'true') return;
    if (control.tagName !== 'INPUT') {
      var key = dx > 0 ? 'ArrowRight' : 'ArrowLeft', keyCode = dx > 0 ? 39 : 37;
      pressKey(control, 'keydown', key, key, keyCode);
      pressKey(control, 'keyup', key, key, keyCode);
      return;
    }
    var min = control.min === '' ? 0 : +control.min, max = control.max === '' ? 100 : +control.max;
    var part = (max - min) / 40, step = control.step === '' ? 1 : parseFloat(control.step);
    var by = step > 0 ? Math.max(Math.round(part / step), 1) * step : part;
    var was = control.value;
    // The browser's own setter: React replaces it on the element, and would miss the change
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      .call(control, Math.min(Math.max(+was + dx * by, min), max));
    if (control.value === was) return;
    control.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function everyClickable(root, found) {
    root.querySelectorAll('*').forEach(function (el) {
      var bar = el.matches(SLIDER) && menuSliderBar(el);
      if (bar) found.push(bar);
      else if (isClickable(el)) found.push(el);
      if (el.shadowRoot) everyClickable(el.shadowRoot, found);
    });
    return found;
  }
  function findButtons(root) {
    var all = everyClickable(root || document, []).map(place).filter(function (b) {
      // Other short sliders are the volume: the TV has its own
      return b && (b.isTimeBar || b.slider || !isSlider(b.el));
    });
    // One inside another is one button, unless the outer holds several
    all = all.filter(function (a) {
      return a.slider || all.filter(function (b) { return b !== a && contains(a.el, b.el); }).length < 2;
    });
    return all.filter(function (a) {
      return !all.some(function (b) { return b !== a && contains(b.el, a.el); });
    });
  }

  function mainVideo() {
    var video = null, largest = 0;
    document.querySelectorAll('video').forEach(function (v) {
      var r = v.getBoundingClientRect(), area = r.width * r.height;
      if (area > largest) { largest = area; video = v; }
    });
    return video;
  }

  function pressKey(el, type, key, code, keyCode) {
    el.dispatchEvent(new KeyboardEvent(type, {
      key: key, code: code, keyCode: keyCode, which: keyCode, bubbles: true, cancelable: true, composed: true,
    }));
  }

  /* ─── The ring ─── */
  function goTo(button, keepColumn) {
    target = button.el;
    // What a player sees when someone gets to a button with Tab: it keeps its
    // controls up for longer, even one that ignores the mouse (Rakan)
    pressKey(target, 'keyup', 'Tab', 'Tab', 9);
    if (!button.isTimeBar && !keepColumn) columnX = (button.left + button.right) / 2;
    sent = '';
    tell(button, true);
    clearInterval(checking);
    checking = setInterval(check, CHECK_MS);
  }
  function tell(button, moved) {
    var x = button.x, video = button.isTimeBar && mainVideo();
    // The mouse goes along with the ring, and players preview the moment under it
    if (video && video.duration > 0) x = button.left + (button.right - button.left) * video.currentTime / video.duration;
    var box = [button.left, button.top, button.right, button.bottom, x, button.y].map(Math.round);
    var now = box.slice(0, 4).join() + innerWidth + !!opener;
    if (now === sent) return;
    sent = now;
    // The app's Back closes the menu first, while one is open
    answer({ type: 'ring', box: box, isTimeBar: button.isTimeBar, moved: moved, menu: !!opener });
  }
  function check() {
    var button = target && place(target);
    if (button) tell(button, false);
    else if (!settling) drop();
  }
  function drop() {
    if (target) answer({ type: 'gone' });
    target = null;
    forgetMenu();
    clearInterval(checking);
  }
  function forgetMenu() {
    opener = null;
    menuItems = [];
    ownSliders = null;
  }

  /* ─── ↑ ↓: bring the player's controls up ───
     The app has just moved the mouse over the player. Some players only react to
     a tap (Rakan): then the app taps, and if that paused the video, it goes on. */
  var showing = 0;
  function show() {
    var video = mainVideo(), paused = video.paused, tapped = false, turn = ++showing;
    var until = performance.now() + 500;
    (function look() {
      if (turn !== showing) return;
      var buttons = findButtons();
      if (buttons.length > 1) {
        if (tapped) setPlaying(video, !paused);
        goTo(firstButton(buttons));
      } else if (performance.now() < until) {
        setTimeout(look, 60);
      } else if (!tapped) {
        tapped = true;
        until = performance.now() + 1000;
        answer({ type: 'tapMiddle' });
        setTimeout(look, 150);
      } else {
        setPlaying(video, !paused);
        answer({ type: 'nothing' });
      }
    })();
  }
  // Play, or else the first button under the time bar, where players have it
  function firstButton(buttons) {
    var play = buttons.filter(function (b) { return !b.isTimeBar && /\b(play|pause)\b/i.test(label(b.el)); });
    if (play.length) return play.reduce(function (a, b) { return b.bottom > a.bottom ? b : a; });
    var bar = buttons.filter(function (b) { return b.isTimeBar; })[0];
    var rest = buttons.filter(function (b) { return !b.isTimeBar; });
    if (!rest.length) return bar;
    var under = bar ? rest.filter(function (b) { return b.y > bar.y; }) : [];
    return (under.length ? under : rest).reduce(function (a, b) { return b.left < a.left ? b : a; });
  }

  /* ─── Arrows between buttons ─── */
  function next(from, buttons, dx, dy) {
    var best = null, bestScore = Infinity;
    buttons.forEach(function (b) {
      if (b.el === from.el) return;
      var score;
      if (dx) {
        // ← → stay on the same line
        var overlap = Math.min(b.bottom, from.bottom) - Math.max(b.top, from.top);
        if (overlap < 0.4 * Math.min(b.bottom - b.top, from.bottom - from.top)) return;
        var gapX = dx > 0 ? b.left - from.right : from.left - b.right;
        if (gapX < -0.3 * Math.min(b.right - b.left, from.right - from.left)) return;
        score = gapX;
      } else {
        var gapY = dy > 0 ? b.top - from.bottom : from.top - b.bottom;
        if (gapY < -0.4 * Math.min(b.bottom - b.top, from.bottom - from.top)) return;
        score = gapY + 0.5 * Math.max(b.left - columnX, columnX - b.right, 0);
      }
      if (score < bestScore) { best = b; bestScore = score; }
    });
    return best;
  }

  // A long menu: its options go on past the ones in view, so scroll to them
  function nextInList(from, dy) {
    for (var list = parentOf(from.el); list; list = parentOf(list)) {
      if (list.scrollHeight <= list.clientHeight + 4 || !/auto|scroll/.test(getComputedStyle(list).overflowY)) continue;
      var options = everyClickable(list, []).map(function (el) {
        var r = el.getBoundingClientRect();
        return { el: el, left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      }).filter(function (o) { return o.right > o.left && o.bottom > o.top; });
      var to = next(from, options, 0, dy);
      if (!to) return null;
      // A slider's name and value are above it: in the middle, they show too
      to.el.scrollIntoView({ block: sliderIn.has(to.el) ? 'center' : 'nearest', behavior: 'instant' });
      return place(to.el);
    }
    return null;
  }

  function move(dx, dy) {
    var from = target && place(target);
    if (!from) { drop(); show(); return; }
    if (from.isTimeBar && dx) return;                 // the app sends skips instead
    if (from.slider && dx) { adjust(from.slider, dx); return; }
    var to = (dy && nextInList(from, dy)) || next(from, findButtons(), dx, dy);
    if (to) goTo(to, !!dy);
  }

  /* ─── OK on a button ───
     The app taps it. Then: the options of a menu it opened get the ring; a
     button redrawn by the player (Play turning into Pause) keeps it; and when
     a menu closes, it goes back to the button that opened it. */
  var settling = 0;
  function press() {
    var button = target && place(target);
    if (!button) { drop(); show(); return; }
    if (button.isTimeBar) { playOrPause(); return; }
    if (button.slider) return;                        // a tap would move it there
    button.text = text(button.el);
    var before = findButtons().map(function (b) { return b.el; });
    // Pressing the button that opened the menu closes it, in most players
    if (button.el === opener) forgetMenu();
    // Any other slider that shows up from here on is the menu's
    if (!opener) ownSliders = everySlider(document, []).filter(function (el) { return place(barOf(el)); });
    tap(button);
    var tries = 0, turn = ++pressTurn;
    settling = 1;
    (function look() {
      setTimeout(function () {
        if (turn !== pressTurn) return;
        if (!settle(button, before) && ++tries < 4) { look(); return; }
        settling = 0;
        if (!opener) ownSliders = null;
      }, 220);
    })();
  }
  var pressTurn = 0;
  /* The mouse that follows the ring makes players show the button's name. One
     (Rakan) never takes it down again once the button has been touched: so the
     mouse leaves it first, as far as the player can tell. */
  function tap(button) {
    button.el.dispatchEvent(new MouseEvent('mouseout', {
      bubbles: true, composed: true, relatedTarget: parentOf(button.el),
    }));
    answer({ type: 'tap', box: [button.x, button.y] });
  }
  function settle(pressed, before) {
    if (target !== pressed.el) return true;           // an arrow moved on meanwhile
    var buttons = findButtons();
    var still = buttons.filter(function (b) { return b.el === target; })[0];
    var fresh = buttons.filter(function (b) { return before.indexOf(b.el) < 0; });
    if (fresh.length > 1 && !/\b(play|pause)\b|full-?screen/i.test(label(pressed.el))) {
      // Not its close button, nor a title that goes back ("Speed", after pressing "Speed  Normal")
      var options = fresh.filter(function (b) {
        return text(b.el) && pressed.text.indexOf(text(b.el)) !== 0 && !/\b(close|back)\b/i.test(label(b.el));
      });
      if (!options.length) options = fresh;
      var chosen = options.filter(function (b) {
        return b.el.matches('[aria-checked=true],[aria-selected=true],[aria-pressed=true],[aria-current=true]');
      })[0];
      // A button that stays, even under the menu it opened (Naafiri), opened a menu; an
      // option of one opened its next panel
      var stays = still || (pressed.el.isConnected && pressed.el.getClientRects().length > 0 && isShown(pressed.el));
      if (stays && menuItems.indexOf(pressed.el) < 0) { opener = pressed.el; menuItems = []; }
      if (opener) menuItems = menuItems.concat(fresh.map(function (b) { return b.el; }));
      goTo(chosen || options.reduce(function (a, b) { return b.top < a.top - 4 ? b : a; }));
      return true;
    }
    if (still) return false;                          // nothing yet, or nothing to do
    var same = buttons.filter(function (b) {
      return b.left <= pressed.x && b.right >= pressed.x && b.top <= pressed.y && b.bottom >= pressed.y;
    })[0];
    var back = buttons.filter(function (b) { return b.el === opener; })[0];
    if (same || back) { if (!same) forgetMenu(); goTo(same || back); return true; }
    return false;
  }

  /* ─── Back with a menu open: close it ───
     With its own close button if it has one, else the button that opened it,
     which most players take as closing it, else Escape, as on a computer (a
     menu that covers the player, as Naafiri's do). The ring goes back to
     the button that opened it. */
  var CLOSE_STEP_MS = 400;
  function menuIsOpen() {
    return menuItems.some(function (el) { return place(el); });
  }
  function closeMenu() {
    if (!opener || !menuIsOpen()) {
      forgetMenu();
      answer({ type: 'noMenu' });
      if (target) { sent = ''; check(); }
      return;
    }
    answer({ type: 'closingMenu' });
    var openedBy = opener, steps = [pressClose, pressOpener, pressEscape], step = 0, turn = ++pressTurn;
    settling = 1;
    (function next() {
      if (turn !== pressTurn) return;
      if (menuIsOpen() && step < steps.length) {
        if (steps[step++]()) setTimeout(next, CLOSE_STEP_MS); else next();
        return;
      }
      forgetMenu();
      // A menu that fades still covers the button for a moment
      var tries = 0;
      (function backToOpener() {
        if (turn !== pressTurn) return;
        var button = place(openedBy);
        if (button) { settling = 0; goTo(button); }
        else if (++tries < 10) setTimeout(backToOpener, 100);
        else { settling = 0; drop(); }
      })();
    })();

    function pressClose() {
      var close = findButtons().filter(function (b) {
        return menuItems.indexOf(b.el) >= 0 && (/\bclose\b/i.test(label(b.el)) || /^[×✕✖]$/.test(text(b.el)));
      })[0];
      if (close) tap(close);
      return !!close;
    }
    function pressOpener() {
      var button = place(openedBy);
      if (button) tap(button);
      return !!button;
    }
    function pressEscape() {
      var el = document.activeElement || document.body;
      pressKey(el, 'keydown', 'Escape', 'Escape', 27);
      pressKey(el, 'keyup', 'Escape', 'Escape', 27);
      return true;
    }
  }

  /* ─── Pausing and skipping ───
     Asks the player first, with the Space key: one that only finds its video
     paused may set it playing again when its controls come or go (Bard). One
     that doesn't react to it (Ekko) follows the video. */
  var SPACE_MS = 300;
  function setPlaying(video, play) {
    if (video.paused !== play) return;
    pressKey(video, 'keydown', ' ', 'Space', 32);
    pressKey(video, 'keyup', ' ', 'Space', 32);
    var until = performance.now() + SPACE_MS;
    (function look() {
      if (video.paused !== play) return;
      if (performance.now() < until) setTimeout(look, 30);
      else if (play) video.play();
      else video.pause();
    })();
  }
  function playOrPause(play) {
    var video = mainVideo();
    if (video.paused && !video.played.length) {
      // Not started yet: some players (Xayah) only load the film on a real click
      if (play !== false) answer({ type: 'tapMiddle' });
      return;
    }
    if (play === undefined) play = video.paused;
    setPlaying(video, play);
    answer({ type: 'playing', playing: play });
  }

  var skipFrom = 0, skipped = 0, seekTimer = 0;
  function skip(seconds) {
    var video = mainVideo();
    var end = video.duration > 0 ? Math.max(video.duration - 5, 0) : Infinity;
    var first = !seekTimer;
    if (first) { skipFrom = video.currentTime; skipped = 0; }
    var to = Math.min(Math.max(skipFrom + skipped + seconds, 0), end);
    skipped = to - skipFrom;
    // The first jumps at once; more of them, or a held arrow, add up to one more jump
    if (first) video.currentTime = to;
    clearTimeout(seekTimer);
    seekTimer = setTimeout(function () {
      seekTimer = 0;
      if (Math.abs(video.currentTime - to) > 3) video.currentTime = to;
      var bar = target && place(target);
      if (bar && bar.isTimeBar) { sent = ''; tell(bar, true); }
    }, SEEK_AFTER_MS);
    answer({ type: 'skipped', by: Math.round(skipped), at: Math.round(to) });
  }

  /* ─── What the remote did ───
     The video may be in a nested iframe, so each frame passes the message further
     in, and only the one with the video acts. Some players relay every message as
     well: each press has a number, and repeats are ignored. */
  var lastPress = 0;
  window.addEventListener('message', function (e) {
    if (!e.data) return;
    if (e.data.tflixAnswer) { answerFromChild(e); return; }
    var key = e.data.tflixButtons;
    if (!key || e.source !== window.parent || e.data.press === lastPress) return;
    lastPress = e.data.press;
    if (key !== 'leave') hideOutline();
    if (mainVideo()) {
      answer({ type: 'heard', press: lastPress });
      if (key === 'show') show();
      else if (key === 'up') move(0, -1);
      else if (key === 'down') move(0, 1);
      else if (key === 'left') move(-1, 0);
      else if (key === 'right') move(1, 0);
      else if (key === 'ok') press();
      else if (key === 'toggle') playOrPause();
      else if (key === 'play') playOrPause(true);
      else if (key === 'pause') playOrPause(false);
      else if (key === 'skip') skip(e.data.seconds);
      else if (key === 'back') closeMenu();
      else if (key === 'leave') { showing++; pressTurn++; settling = 0; target = null; forgetMenu(); clearInterval(checking); }
    }
    for (var i = 0; i < window.frames.length; i++) window.frames[i].postMessage(e.data, '*');
  });
})();
