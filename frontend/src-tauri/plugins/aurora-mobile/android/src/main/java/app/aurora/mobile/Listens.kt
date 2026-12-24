package app.aurora.mobile

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import org.json.JSONArray
import org.json.JSONObject

/** One play of one song: how much of it was really heard. The window decides what counts. */
class Listen(val seq: Long, val songId: Long, val startedAt: Long, val spanS: Double, var listenedMs: Long, var done: Boolean)

/**
 * What was heard, kept on disk until the window has passed it to the library: the window may sleep through many songs,
 * or be gone. All on the main thread.
 */
class Listens private constructor(context: Context) {
    private val kept = context.getSharedPreferences("aurora-listens", Context.MODE_PRIVATE)
    private val list = mutableListOf<Listen>()
    private var current: Listen? = null
    private var since = 0L
    private var lastSeq = 0L

    companion object {
        private var one: Listens? = null

        fun of(context: Context): Listens = one ?: Listens(context.applicationContext).also { one = it }
    }

    init {
        // what an earlier process left: none of it goes on
        val old = JSONArray(kept.getString("list", "[]"))
        for (i in 0 until old.length()) {
            val o = old.getJSONObject(i)
            list += Listen(o.getLong("seq"), o.getLong("songId"), o.getLong("startedAt"), o.getDouble("spanS"), o.getLong("listenedMs"), true)
        }
    }

    /** Add the time since the last look to the song that is heard. */
    fun add() {
        if (since == 0L) return
        val now = SystemClock.elapsedRealtime()
        current?.let { it.listenedMs += now - since }
        since = now
    }

    /** The song that sounds now, or none; a new play starts with the first sound. */
    fun heard(item: MediaItem?, playing: Boolean) {
        add()
        val extras = item?.mediaMetadata?.extras
        if (playing && current == null && extras != null) {
            val started = System.currentTimeMillis()
            lastSeq = maxOf(started, lastSeq + 1)
            current = Listen(lastSeq, extras.getLong("songId"), started / 1000, extras.getDouble("spanS"), 0, false).also { list += it }
        }
        since = if (playing && current != null) SystemClock.elapsedRealtime() else 0
        save()
    }

    /** This play is over; the next sound starts another. */
    fun finish() {
        add()
        current?.done = true
        current = null
        since = 0
        save()
    }

    fun save() {
        val out = JSONArray()
        for (l in list) out.put(json(l))
        kept.edit().putString("list", out.toString()).apply()
    }

    fun json(l: Listen): JSONObject = JSONObject()
        .put("seq", l.seq).put("songId", l.songId).put("startedAt", l.startedAt)
        .put("spanS", l.spanS).put("listenedMs", l.listenedMs).put("done", l.done)

    fun all(): List<Listen> {
        add()
        return list
    }

    fun forget(seqs: Set<Long>) {
        list.removeAll { it.done && it.seq in seqs }
        save()
    }

    /** Watch a player; the running total is written down every few seconds, for a process that is killed. */
    fun watch(player: Player) {
        val clock = Handler(Looper.getMainLooper())
        val tick = object : Runnable {
            override fun run() {
                add()
                save()
                if (player.isPlaying) clock.postDelayed(this, 5000)
            }
        }
        player.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                heard(player.currentMediaItem, isPlaying)
                clock.removeCallbacks(tick)
                if (isPlaying) clock.postDelayed(tick, 5000)
            }

            override fun onMediaItemTransition(item: MediaItem?, reason: Int) {
                // the same copy of the same song again is a new play only when the player itself came round to it
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED && item?.mediaMetadata?.extras?.getLong("songId") == current?.songId) return
                finish()
                heard(item, player.isPlaying)
            }

            override fun onPlaybackStateChanged(state: Int) {
                if (state == Player.STATE_ENDED) finish()
            }
        })
    }
}
