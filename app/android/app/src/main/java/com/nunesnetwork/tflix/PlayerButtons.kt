/* ───────────────────────────────────────────────────────────────
   TFLIX Android TV — the remote on a player's own buttons

   The arrows go from button to button inside the player, with a ring
   around the current one, as they do on the rest of the site:

     Nothing on screen   OK pauses and plays, ← 15 s back, → 30 s forward
                         (held, or several in a row, add up to one jump),
                         ↑ ↓ bring the controls up, on Play
     A button has the    arrows go to the next one, OK presses it;
     ring                on the time bar ← → skip
     A menu is open      Back closes it

   player-buttons.js finds the buttons, inside the embed. This draws the
   ring and presses them with a real touch, which a page can't do. The ring
   leaves when its button does: players hide their controls by themselves.

   PlayerCursor owns this, and takes over with the cursor when there's
   nothing to find, or when OK is held.
   ─────────────────────────────────────────────────────────────── */

package com.nunesnetwork.tflix

import android.app.Activity
import android.graphics.Color
import android.graphics.RectF
import android.graphics.drawable.GradientDrawable
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import org.json.JSONException
import org.json.JSONObject
import kotlin.math.abs

class PlayerButtons(
    private val activity: Activity,
    private val webView: WebView,
    private val cursor: PlayerCursor,
) {
    private companion object {
        const val BACK_SECONDS = 15
        const val FORWARD_SECONDS = 30
        const val MEDIA_KEY_SECONDS = 10
        const val HELD_MOVE_MS = 160L       // a held arrow: time between buttons…
        const val HELD_SKIP_MS = 250L       // …and between skips, which grow as it stays held
        const val FASTER_AFTER_MS = 2500L
        const val NO_ANSWER_MS = 700L       // no video there (or a player this can't reach)
        const val RING_GAP_DP = 3
        const val RING_WIDTH_DP = 3
        const val MESSAGE_MS = 1200L
    }

    private val density = activity.resources.displayMetrics.density
    private val bounds get() = cursor.bounds

    private val ring = View(activity).apply {
        background = GradientDrawable().apply {
            cornerRadius = 8 * density
            setStroke((RING_WIDTH_DP * density).toInt(), 0xFFFF1F2D.toInt())
            setColor(Color.TRANSPARENT)
        }
        isClickable = false
        isFocusable = false
        visibility = View.GONE
        (activity.window.decorView as ViewGroup).addView(this, ViewGroup.LayoutParams(1, 1))
    }

    /* The button with the ring, in the player's own pixels, and the player's size in them */
    private var box: FloatArray? = null
    private var pageWidth = 1f
    private var pageHeight = 1f
    private var onTimeBar = false
    var inMenu = false                  // the button is in a menu the remote opened
        private set
    private val onButton get() = box != null

    private var lastPress = 0
    private var lastHeldStep = 0L

    /* ─── The remote ─── */
    fun onArrow(dx: Int, dy: Int, event: KeyEvent) {
        val held = event.repeatCount > 0
        val skips = dx != 0 && (!onButton || onTimeBar)
        if (held) {
            val wait = if (skips) HELD_SKIP_MS else HELD_MOVE_MS
            if (event.eventTime - lastHeldStep < wait) return
        }
        lastHeldStep = event.eventTime

        if (skips) {
            val faster = ((event.eventTime - event.downTime) / FASTER_AFTER_MS).toInt().coerceAtMost(3)
            val seconds = (if (dx > 0) FORWARD_SECONDS else -BACK_SECONDS) shl faster
            if (onButton) cursor.keepAwake()
            send("skip", "seconds: $seconds")
            return
        }
        if (!onButton) {
            if (held) return
            cursor.hoverAt(bounds.centerX(), bounds.centerY())
            send("show")
            return
        }
        cursor.keepAwake()
        send(if (dx < 0) "left" else if (dx > 0) "right" else if (dy < 0) "up" else "down")
    }

    fun onOk() {
        if (onButton) cursor.keepAwake()
        send(if (onButton) "ok" else "toggle")
    }

    /* The remote's own media keys, which work from anywhere on the page. */
    fun onMediaKey(event: KeyEvent): Boolean {
        var seconds = 0
        val key = when (event.keyCode) {
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> "toggle"
            KeyEvent.KEYCODE_MEDIA_PLAY -> "play"
            KeyEvent.KEYCODE_MEDIA_PAUSE -> "pause"
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> { seconds = MEDIA_KEY_SECONDS; "skip" }
            KeyEvent.KEYCODE_MEDIA_REWIND -> { seconds = -MEDIA_KEY_SECONDS; "skip" }
            else -> return false
        }
        if (event.action == KeyEvent.ACTION_DOWN && (event.repeatCount == 0 || seconds != 0)) {
            send(key, "seconds: $seconds", waitForAnswer = false)
        }
        return true
    }

    /* Back, with a menu open: closes it, rather than leaving fullscreen or the
       player. Returns false when there's no menu, and Back goes on as usual.
       If it turns out to be closed already, or the player doesn't answer, so it does. */
    private var backPastMenu: (() -> Unit)? = null
    private val noMenuAnswer = Runnable { goBackPastMenu() }
    fun closeMenu(otherwise: () -> Unit): Boolean {
        if (!inMenu) return false
        backPastMenu = otherwise
        cursor.keepAwake()
        send("back", waitForAnswer = false)
        webView.postDelayed(noMenuAnswer, NO_ANSWER_MS)
        return true
    }
    private fun goBackPastMenu() {
        webView.removeCallbacks(noMenuAnswer)
        val back = backPastMenu ?: return
        backPastMenu = null
        inMenu = false
        back()
    }

    fun leave() {
        webView.removeCallbacks(noAnswer)
        webView.removeCallbacks(noMenuAnswer)
        backPastMenu = null
        hideRing()
        send("leave", waitForAnswer = false)
    }

    /* ─── To the player ─── */
    private var unanswered = ""
    private val noAnswer = Runnable {
        // Nothing to pause yet: what a person would do is tap the player
        if (unanswered == "toggle") cursor.tapAt(bounds.centerX(), bounds.centerY()) else cursor.takeOver()
    }

    private fun send(key: String, extra: String = "", waitForAnswer: Boolean = true) {
        val press = ++lastPress
        webView.evaluateJavascript(
            "(function () { var f = document.getElementById('player');" +
                " if (f) f.contentWindow.postMessage({ tflixButtons: '$key', press: $press" +
                (if (extra.isEmpty()) "" else ", $extra") + " }, '*'); })();",
            null,
        )
        webView.removeCallbacks(noAnswer)
        if (!waitForAnswer) return
        unanswered = key
        webView.postDelayed(noAnswer, NO_ANSWER_MS)
    }

    /* ─── From the player (player-buttons.js) ───
       Any frame can send these, ads' included: all they can do is move the ring
       or tap inside the player, and only while the remote is on it. */
    fun onMessage(data: String) {
        try {
            val message = JSONObject(data)
            when (message.getString("type")) {
                "heard" -> webView.removeCallbacks(noAnswer)
                "ring" -> showRing(message)
                "gone" -> {
                    hideRing()
                    cursor.letSleep()
                }
                "tap" -> {
                    readPageSize(message)
                    val at = message.getJSONArray("box")
                    cursor.tapAt(windowX(at.getDouble(0)), windowY(at.getDouble(1)))
                }
                "tapMiddle" -> cursor.tapAt(bounds.centerX(), bounds.centerY())
                "nothing" -> cursor.takeOver()
                "closingMenu" -> {
                    webView.removeCallbacks(noMenuAnswer)
                    backPastMenu = null
                }
                "noMenu" -> goBackPastMenu()
                "playing" -> cursor.say(if (message.getBoolean("playing")) "Playing" else "Paused", MESSAGE_MS)
                "skipped" -> {
                    val by = message.getInt("by")
                    cursor.say((if (by < 0) "−" else "+") + time(abs(by)) + "   ·   " + time(message.getInt("at")), MESSAGE_MS)
                }
            }
        } catch (_: JSONException) {
            // Not one of ours
        }
    }

    private fun time(seconds: Int): String =
        if (seconds < 60) "$seconds s"
        else if (seconds < 3600) "%d:%02d".format(seconds / 60, seconds % 60)
        else "%d:%02d:%02d".format(seconds / 3600, seconds / 60 % 60, seconds % 60)

    private fun readPageSize(message: JSONObject) {
        pageWidth = message.getDouble("width").toFloat().coerceAtLeast(1f)
        pageHeight = message.getDouble("height").toFloat().coerceAtLeast(1f)
    }

    private fun windowX(x: Double) = bounds.left + x.toFloat() / pageWidth * bounds.width()
    private fun windowY(y: Double) = bounds.top + y.toFloat() / pageHeight * bounds.height()

    private fun showRing(message: JSONObject) {
        readPageSize(message)
        val numbers = message.getJSONArray("box")
        box = FloatArray(6) { numbers.getDouble(it).toFloat() }
        onTimeBar = message.getBoolean("isTimeBar")
        inMenu = message.optBoolean("menu")
        drawRing()
        // The mouse follows, so the player keeps its controls up and shows the button's name
        if (message.getBoolean("moved")) cursor.hoverAt(windowX(numbers.getDouble(4)), windowY(numbers.getDouble(5)))
    }

    /* Also when the player went in or out of fullscreen, and is somewhere else in the window. */
    fun drawRing() {
        val b = box ?: return
        val gap = (RING_GAP_DP + RING_WIDTH_DP) * density
        val area = RectF(
            windowX(b[0].toDouble()) - gap, windowY(b[1].toDouble()) - gap,
            windowX(b[2].toDouble()) + gap, windowY(b[3].toDouble()) + gap,
        )
        // Whole, even around a button at the very edge of the screen
        val window = activity.window.decorView
        area.intersect(0f, 0f, window.width.toFloat(), window.height.toFloat())
        ring.layoutParams = ring.layoutParams.apply {
            width = area.width().toInt()
            height = area.height().toInt()
        }
        ring.translationX = area.left
        ring.translationY = area.top
        ring.bringToFront()
        ring.visibility = View.VISIBLE
    }

    private fun hideRing() {
        box = null
        onTimeBar = false
        inMenu = false
        ring.visibility = View.GONE
    }
}
