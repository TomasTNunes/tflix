/* ───────────────────────────────────────────────────────────────
   TFLIX Android TV — the remote on the stream players

   The players live in cross-origin iframes, so the site's key navigation
   can highlight one but never reach its buttons. So on TVs the app takes
   the remote while it's on the player:

     A stream page opens            highlight the player, go into it
     OK on the highlighted player   go into it
     OK on a server card            pick that server, then go into it
     Arrows and OK                  the player's buttons (PlayerButtons.kt)
     Hold OK                        change to the cursor, and back
     Back                           close a menu, leave fullscreen, then the player

   The cursor is for what the buttons don't reach: the remote drives a
   pointer, and the app sends real touches wherever it points, which works on
   any player. It also comes on by itself where no buttons are found, and then
   leaves when it fades. It brightens over anything clickable (embed-guard.js
   tells it, from inside the embed).

   Only with the site's TV Mode on (profile menu; on by default on TVs).
   Outside the player, the remote works as it always did.
   ─────────────────────────────────────────────────────────────── */

package com.nunesnetwork.tflix

import android.animation.ArgbEvaluator
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.drawable.GradientDrawable
import android.os.SystemClock
import android.util.TypedValue
import android.view.Gravity
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.TextView
import kotlin.math.acos
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

@SuppressLint("ViewConstructor")
class PlayerCursor(
    private val activity: Activity,
    private val webView: WebView,
) : View(activity) {

    private companion object {
        const val VIEW_DP = 64          // room for the arrow, its shadow and rings
        const val TIP_INSET_DP = 18     // where the arrow's tip sits inside the view
        const val DROP_RADIUS_DP = 12.5f
        const val DROP_CENTER_DP = 18f  // the teardrop circle's centre, right of and below the tip
        const val STEP_DP = 14          // one press
        const val STEP_GROWTH_DP = 4    // added per repeat while a key is held
        const val MAX_HOLD_REPEATS = 16
        const val HIDE_AFTER_MS = 3000L
        const val TAP_MS = 50L
        const val HINT_MS = 6000L
        const val HOLD_OK_MS = 600L
        const val BUTTONS_AWAKE_MS = 6000L   // a player's controls are kept up this long after a key…
        const val NUDGE_MS = 1000L           // …by moving the mouse this often
        const val BUTTONS_HINT = "OK pauses  ·  ◀ 15 s  ·  30 s ▶  ·  ▲▼ buttons  ·  Hold OK for the cursor"
        const val CURSOR_HINT = "Arrows move the cursor  ·  OK clicks  ·  Hold OK for the buttons"
        const val AFTER_SERVER_PICK_MS = 250L
        const val READY_CHECK_MS = 250L      // a new stream page: how often to check it's laid out
        const val MAX_READY_CHECKS = 16      // ~4 s, then go ahead anyway
        const val CLICKABLE_SCALE = 0.12f
        const val PLAIN_RED = 0xFF8E0B13.toInt()
        const val CLICKABLE_RED = 0xFFFF3B47.toInt()

        // What the site's key navigation has highlighted, if anything
        const val HIGHLIGHTED_PLAYER = ".player-wrap.kf"
        const val HIGHLIGHTED_SERVER = ".server-card.kf"
        const val PLAYER = "#player-wrap"
        // Set on a stream page once its cursor came on by itself (or the remote got there first)
        const val AUTO_DONE = "__tflixAutoCursorDone"
        // The site's TV Mode switch (assets/lite.js)
        const val TV_MODE_OFF = "(typeof isTVMode === 'function' && !isTVMode())"
    }

    private val density = resources.displayMetrics.density
    private val tipInset = TIP_INSET_DP * density

    val bounds = RectF()                 // the player, in window pixels
    private var cursorX = 0f
    private var cursorY = 0f
    private var fullscreenView: View? = null   // the player's fullscreen, while it's on

    var active = false                   // the remote is on the player…
        private set
    private var cursorOn = false         // …moving the cursor, rather than between its buttons
    private var cursorOnByItself = false
    private val buttons = PlayerButtons(activity, webView, this)

    /* ─── Drawing: a teardrop with its tip at the pointing spot ───
       A circle down-right of the tip, joined to the tip by the two straight
       lines that touch the circle. Dark red, light vivid red over anything clickable. */
    private val drop = Path().apply {
        val radius = DROP_RADIUS_DP * density
        val center = DROP_CENTER_DP * density
        val towardsTip = 225f   // degrees, from the circle's centre to the tip
        val tangent = Math.toDegrees(acos(radius / (center * sqrt(2f))).toDouble()).toFloat()
        val startAngle = towardsTip + tangent
        val startRadians = Math.toRadians(startAngle.toDouble())
        moveTo(0f, 0f)
        lineTo(center + radius * cos(startRadians).toFloat(), center + radius * sin(startRadians).toFloat())
        arcTo(RectF(center - radius, center - radius, center + radius, center + radius), startAngle, 360 - 2 * tangent)
        close()
    }
    private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL_AND_STROKE
        strokeWidth = 1.5f * density       // with the round join, softens the tip
        strokeJoin = Paint.Join.ROUND
        setShadowLayer(7 * density, 0f, 2.5f * density, 0x99000000.toInt())
    }
    private val edgePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1.2f * density
        strokeJoin = Paint.Join.ROUND
        color = 0x55FFFFFF                 // keeps the dark red visible on dark scenes
    }
    private val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val colors = ArgbEvaluator()

    private var clickableAmount = 0f   // 0 = plain, 1 = over something clickable
    private var clickableAnimator: ValueAnimator? = null
    private var pressAmount = 0f       // 0 = nothing, then runs 1 → 0 after a tap
    private var pressAnimator: ValueAnimator? = null

    override fun onDraw(canvas: Canvas) {
        // The ring a tap leaves behind
        if (pressAmount > 0f) {
            ringPaint.style = Paint.Style.STROKE
            ringPaint.strokeWidth = 2 * density
            ringPaint.color = Color.argb((pressAmount * 200).toInt(), 255, 255, 255)
            canvas.drawCircle(tipInset, tipInset, (1 - pressAmount) * 15 * density + 3 * density, ringPaint)
        }
        val scale = 1 + clickableAmount * CLICKABLE_SCALE
        fillPaint.color = colors.evaluate(clickableAmount, PLAIN_RED, CLICKABLE_RED) as Int
        canvas.save()
        canvas.translate(tipInset, tipInset)
        canvas.scale(scale, scale)
        canvas.drawPath(drop, fillPaint)
        canvas.drawPath(drop, edgePaint)
        canvas.restore()
    }

    /* Called from embed-guard.js as the cursor crosses a player's controls. */
    fun setOverClickable(clickable: Boolean) {
        val target = if (clickable && active) 1f else 0f
        if (target == clickableAmount) return
        clickableAnimator?.cancel()
        clickableAnimator = ValueAnimator.ofFloat(clickableAmount, target).apply {
            duration = 140
            addUpdateListener {
                clickableAmount = it.animatedValue as Float
                invalidate()
            }
            start()
        }
    }

    private fun showPress() {
        pressAnimator?.cancel()
        pressAnimator = ValueAnimator.ofFloat(1f, 0f).apply {
            duration = 280
            addUpdateListener {
                pressAmount = it.animatedValue as Float
                invalidate()
            }
            start()
        }
    }

    /* ─── The hint shown when the cursor turns on ─── */
    private val hint = TextView(activity).apply {
        setTextColor(Color.WHITE)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
        val horizontal = (22 * density).toInt()
        val vertical = (11 * density).toInt()
        setPadding(horizontal, vertical, horizontal, vertical)
        background = GradientDrawable().apply {
            cornerRadius = 26 * density
            setColor(0xEB15151B.toInt())
            setStroke((1 * density).toInt(), 0x33FFFFFF)
        }
        visibility = GONE
    }
    private val hideHint = Runnable {
        hint.animate().alpha(0f).setDuration(300).withEndAction { hint.visibility = GONE }
    }

    // Faded, the mouse leaves the player too, so players that keep their
    // controls up while a mouse is over them (Bard) hide them like the others.
    private val hide = Runnable {
        sendHoverOutside()
        animate().alpha(0f).setDuration(400)
        if (cursorOnByItself) showCursor(false)
    }

    init {
        // A shadow on a path needs software drawing; the view is small and rarely redraws.
        setLayerType(LAYER_TYPE_SOFTWARE, null)
        // Never takes input itself: touches and hovers pass straight to what's under it.
        isClickable = false
        isFocusable = false
        visibility = GONE
        val size = (VIEW_DP * density).toInt()
        val root = activity.window.decorView as ViewGroup
        root.addView(this, ViewGroup.LayoutParams(size, size))
        root.addView(
            hint,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL,
            ).apply { bottomMargin = (96 * density).toInt() },  // above the players' control bars
        )
    }

    /* ─── Remote keys. Returns true when the key was used up here. ─── */
    fun handleKey(event: KeyEvent): Boolean {
        val isOk = event.keyCode == KeyEvent.KEYCODE_DPAD_CENTER ||
            event.keyCode == KeyEvent.KEYCODE_ENTER ||
            event.keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER

        if (!active) {
            if (autoEnterPending && event.action == KeyEvent.ACTION_DOWN) cancelEnterOnStreamPage()
            // The key still reaches the site: it picks a server card, and does nothing on the player.
            if (isOk && event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) onOkOnSite()
            return false
        }

        val dx: Int
        val dy: Int
        when (event.keyCode) {
            KeyEvent.KEYCODE_DPAD_LEFT -> { dx = -1; dy = 0 }
            KeyEvent.KEYCODE_DPAD_RIGHT -> { dx = 1; dy = 0 }
            KeyEvent.KEYCODE_DPAD_UP -> { dx = 0; dy = -1 }
            KeyEvent.KEYCODE_DPAD_DOWN -> { dx = 0; dy = 1 }
            else -> {
                if (!isOk) return false
                onOk(event)
                return true
            }
        }
        if (event.action != KeyEvent.ACTION_DOWN) return true
        if (!cursorOn) {
            buttons.onArrow(dx, dy, event)
        } else {
            val step = (STEP_DP + min(event.repeatCount, MAX_HOLD_REPEATS) * STEP_GROWTH_DP) * density
            moveTo(cursorX + dx * step, cursorY + dy * step)
        }
        return true
    }

    fun handleMediaKey(event: KeyEvent): Boolean = buttons.onMediaKey(event)

    /* Back: a menu of the player's that the remote opened closes first.
       False when there's none, and otherwise() runs if it turns out there wasn't. */
    fun closeMenu(otherwise: () -> Unit): Boolean = menuOpen && buttons.closeMenu(otherwise)
    val menuOpen get() = active && !cursorOn && buttons.inMenu

    /* A short OK acts when it's let go, as it may still turn out to be a held one. */
    private var okIsDown = false
    private val onOkHeld = Runnable {
        okIsDown = false
        cursorOnByItself = false
        showCursor(!cursorOn)
        say(if (cursorOn) CURSOR_HINT else BUTTONS_HINT, HINT_MS)
    }
    private fun onOk(event: KeyEvent) {
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            okIsDown = true
            postDelayed(onOkHeld, HOLD_OK_MS)
        } else if (event.action == KeyEvent.ACTION_UP && okIsDown) {
            forgetOk()
            if (cursorOn) tap() else buttons.onOk()
        }
    }
    private fun forgetOk() {
        okIsDown = false
        removeCallbacks(onOkHeld)
    }

    /* ─── Between the buttons and the cursor ─── */
    private fun showCursor(on: Boolean) {
        if (cursorOn == on) return
        cursorOn = on
        if (on) {
            removeCallbacks(keepMoving)
            buttons.leave()
            visibility = VISIBLE
            bringOnTop()
            moveTo(bounds.centerX(), bounds.centerY())
        } else {
            removeCallbacks(hide)
            animate().cancel()
            visibility = GONE
            setOverClickable(false)
            sendHoverOutside()
        }
    }

    /* PlayerButtons found nothing to go to. */
    fun takeOver() {
        if (!active || cursorOn) return
        cursorOnByItself = true
        showCursor(true)
        say(CURSOR_HINT, HINT_MS)
    }

    /* What embed-guard.js and player-buttons.js say, from inside the player. */
    fun onMessage(data: String) {
        when {
            data == "clickable" || data == "plain" -> setOverClickable(data == "clickable")
            active && !cursorOn -> buttons.onMessage(data)
        }
    }

    /* ─── Turning it on and off ─── */
    private fun onOkOnSite() {
        val js = "$TV_MODE_OFF ? '' : document.querySelector('$HIGHLIGHTED_SERVER') ? 'server' : " +
            "document.querySelector('$HIGHLIGHTED_PLAYER') ? 'player' : ''"
        webView.evaluateJavascript(js) { result ->
            when (result) {
                "\"player\"" -> enter()
                // Let the site load the server first, then move its highlight to the player.
                "\"server\"" -> postDelayed({
                    webView.evaluateJavascript(
                        "window.__knavFocus && window.__knavFocus(document.querySelector('$PLAYER'))",
                    ) { enter() }
                }, AFTER_SERVER_PICK_MS)
            }
        }
    }

    /* A stream page just loaded: start on the player with the cursor on, as
       picking a server does. A TV show's season and episode panel appears a
       moment later, above the player, so wait for it before placing the cursor.
       Once per page: Android reports a page as loaded more than once (again
       when the server's player has loaded), and by then the remote may be
       elsewhere. The page itself remembers (AUTO_DONE), so a later report or
       any remote key before the cursor is placed leaves it alone. */
    fun enterOnStreamPage() {
        readyChecks = 0
        autoEnterPending = true
        removeCallbacks(checkStreamPageReady)
        post(checkStreamPageReady)
    }

    private var readyChecks = 0
    private var autoEnterPending = false
    private val checkStreamPageReady: Runnable = object : Runnable {
        override fun run() {
            val js = """
                (function () {
                  if ($TV_MODE_OFF || window.$AUTO_DONE || !document.querySelector('$PLAYER')) return 'none';
                  var panel = document.getElementById('tv-panel');
                  var tv = /[?&]type=tv(&|${'$'})/.test(location.search);
                  return !tv || (panel && !panel.hidden) ? 'ready' : 'wait';
                })()
            """.trimIndent()
            webView.evaluateJavascript(js) { result ->
                when {
                    !autoEnterPending -> Unit
                    active || result == "\"none\"" -> autoEnterPending = false
                    result == "\"wait\"" && ++readyChecks < MAX_READY_CHECKS -> postDelayed(this, READY_CHECK_MS)
                    else -> { autoEnterPending = false; highlightPlayerAndEnter() }
                }
            }
        }
    }

    // The site's key navigation starts on the first arrow key: start it, then
    // move its highlight to the player, which enter() looks for.
    private fun highlightPlayerAndEnter() {
        val js = "(function () {" +
            " if (window.$AUTO_DONE) return;" +
            " window.$AUTO_DONE = true;" +
            " if (!document.documentElement.classList.contains('keynav'))" +
            "   document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown'," +
            "     keyCode: 40, which: 40, bubbles: true, cancelable: true }));" +
            " window.__knavFocus && window.__knavFocus(document.querySelector('$PLAYER'));" +
            "})()"
        webView.evaluateJavascript(js) { enter() }
    }

    /* The remote was used before the cursor came on: the person has their own plan. */
    private fun cancelEnterOnStreamPage() {
        autoEnterPending = false
        removeCallbacks(checkStreamPageReady)
        webView.evaluateJavascript("window.$AUTO_DONE = true;", null)
    }

    private fun enter() {
        readPlayerBounds(HIGHLIGHTED_PLAYER) { found ->
            if (!found || active) return@readPlayerBounds
            active = true
            bringOnTop()
            say(BUTTONS_HINT, HINT_MS)
        }
    }

    fun exit() {
        autoEnterPending = false                // a new page, or Back while it waited
        removeCallbacks(checkStreamPageReady)
        if (!active) return
        active = false
        forgetOk()
        cursorOnByItself = false
        showCursor(false)
        removeCallbacks(keepMoving)
        buttons.leave()
        hideHintNow()
        sendHoverOutside()
        sendHover(MotionEvent.ACTION_HOVER_EXIT)
        // Taps moved the focus into the iframe; hand the keys back to the site.
        webView.evaluateJavascript("if (document.activeElement) document.activeElement.blur(); window.focus();", null)
    }

    fun say(text: String, forMs: Long) {
        hint.text = text
        hint.removeCallbacks(hideHint)
        hint.animate().cancel()
        hint.alpha = 1f
        hint.visibility = VISIBLE
        hint.postDelayed(hideHint, forMs)
    }

    private fun hideHintNow() {
        hint.removeCallbacks(hideHint)
        hint.animate().cancel()
        hint.visibility = GONE
    }

    /* The player's fullscreen goes straight on the window, above this view. */
    fun onFullscreenChanged(view: View?) {
        fullscreenView = view
        if (!active) return
        bringOnTop()
        if (view != null) {
            val root = activity.window.decorView
            bounds.set(0f, 0f, root.width.toFloat(), root.height.toFloat())
            onBoundsChanged()
        } else {
            readPlayerBounds(PLAYER) { onBoundsChanged() }
        }
    }

    private fun onBoundsChanged() {
        if (!active) return
        if (cursorOn) moveTo(cursorX, cursorY) else buttons.drawRing()
    }

    private fun bringOnTop() {
        (parent as? ViewGroup)?.run {
            bringChildToFront(hint)
            bringChildToFront(this@PlayerCursor)
        }
    }

    /* Asks the page where the player is, in window pixels. */
    private fun readPlayerBounds(selector: String, done: (Boolean) -> Unit) {
        val js = """
            (function () {
              var el = document.querySelector('$selector');
              if (!el) return '';
              el.scrollIntoView({ block: 'center', behavior: 'instant' });
              var r = el.getBoundingClientRect();
              return [r.left, r.top, r.right, r.bottom, window.devicePixelRatio].join(',');
            })()
        """.trimIndent()
        webView.evaluateJavascript(js) { result ->
            val parts = result?.trim('"')?.split(',')?.mapNotNull { it.toFloatOrNull() }
            if (parts == null || parts.size != 5) {
                done(false)
                return@evaluateJavascript
            }
            val inWindow = IntArray(2).also { webView.getLocationInWindow(it) }
            val scale = parts[4]
            bounds.set(
                inWindow[0] + parts[0] * scale,
                inWindow[1] + parts[1] * scale,
                inWindow[0] + parts[2] * scale,
                inWindow[1] + parts[3] * scale,
            )
            done(true)
        }
    }

    /* ─── Moving and tapping ─── */
    private fun moveTo(x: Float, y: Float) {
        // Keep the tip a little inside, so it can still reach the player's edge buttons.
        cursorX = x.coerceIn(bounds.left, bounds.right - 1)
        cursorY = y.coerceIn(bounds.top, bounds.bottom - 1)
        translationX = cursorX - tipInset
        translationY = cursorY - tipInset
        wake()
        // Players show their controls when a mouse moves over them.
        sendHover(MotionEvent.ACTION_HOVER_MOVE)
    }

    /* For the buttons: the same mouse and touch, without the cursor showing. */
    fun hoverAt(x: Float, y: Float) {
        cursorX = x.coerceIn(bounds.left, bounds.right - 1)
        cursorY = y.coerceIn(bounds.top, bounds.bottom - 1)
        keepAwake()
    }

    /* Players hide their controls 2 or 3 seconds after the mouse stops, too soon
       to look for a button: for a while after each key, it keeps moving by a pixel. */
    private var nudge = 1f
    private var awakeUntil = 0L
    private val keepMoving = object : Runnable {
        override fun run() {
            if (!active || cursorOn) return
            if (SystemClock.uptimeMillis() >= awakeUntil) {
                sendHoverOutside()
                return
            }
            nudge = -nudge
            cursorX = (cursorX + nudge).coerceIn(bounds.left, bounds.right - 1)
            sendHover(MotionEvent.ACTION_HOVER_MOVE)
            postDelayed(this, NUDGE_MS)
        }
    }
    fun keepAwake() {
        awakeUntil = SystemClock.uptimeMillis() + BUTTONS_AWAKE_MS
        removeCallbacks(keepMoving)
        keepMoving.run()
    }

    /* The ring is gone: nothing to keep up any more. */
    fun letSleep() {
        removeCallbacks(keepMoving)
        if (active && !cursorOn) sendHoverOutside()
    }

    fun tapAt(x: Float, y: Float) {
        if (!active) return
        cursorX = x.coerceIn(bounds.left, bounds.right - 1)
        cursorY = y.coerceIn(bounds.top, bounds.bottom - 1)
        touch()
    }

    private fun wake() {
        removeCallbacks(hide)
        animate().cancel()
        alpha = 1f
        postDelayed(hide, HIDE_AFTER_MS)
    }

    private fun tap() {
        wake()
        showPress()
        touch()
    }

    private fun touch() {
        val downTime = SystemClock.uptimeMillis()
        sendTouch(downTime, downTime, MotionEvent.ACTION_DOWN)
        postDelayed({ sendTouch(downTime, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP) }, TAP_MS)
    }

    private fun sendTouch(downTime: Long, eventTime: Long, action: Int) {
        val event = MotionEvent.obtain(downTime, eventTime, action, cursorX, cursorY, 0)
        event.source = InputDevice.SOURCE_TOUCHSCREEN
        activity.dispatchTouchEvent(event)
        event.recycle()
    }

    private fun sendHover(action: Int) {
        val event = mouseEvent(action, cursorX, cursorY)
        activity.dispatchGenericMotionEvent(event)
        event.recycle()
    }

    /* Moves the mouse just off the page, so the player sees it leave. HOVER_EXIT
       isn't enough: some players (Bard) ignore it and keep their controls up. It
       goes straight to the view showing the page (the WebView, or the player's
       fullscreen), as the window would turn it into a HOVER_EXIT, and off the
       page rather than onto it, where any mouse movement turns the site's key
       navigation off. The next cursor move brings it back. */
    private fun sendHoverOutside() {
        val event = mouseEvent(MotionEvent.ACTION_HOVER_MOVE, -1f, -1f)
        (fullscreenView ?: webView).dispatchGenericMotionEvent(event)
        event.recycle()
    }

    private fun mouseEvent(action: Int, atX: Float, atY: Float): MotionEvent {
        val properties = MotionEvent.PointerProperties().apply {
            id = 0
            toolType = MotionEvent.TOOL_TYPE_MOUSE
        }
        val coords = MotionEvent.PointerCoords().apply {
            x = atX
            y = atY
            pressure = 0f
            size = 1f
        }
        val now = SystemClock.uptimeMillis()
        return MotionEvent.obtain(
            now, now, action, 1, arrayOf(properties), arrayOf(coords),
            0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_MOUSE, 0,
        )
    }
}
