package app.aurora.mobile

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import androidx.activity.result.ActivityResult
import androidx.core.content.ContextCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.common.util.concurrent.ListenableFuture
import org.json.JSONObject
import java.io.IOException

@InvokeArg
class Item {
    lateinit var key: String
    var songId: Long = 0
    lateinit var url: String
    var title: String = ""
    var artist: String = ""
    var album: String = ""
    var art: String = ""
    var gain: Float = 1f
    var startMs: Long = 0
    var endMs: Long = 0
    var spanS: Double = 0.0
}

/** What the window wants of the player; `items` only when the list changed. */
@InvokeArg
class Order {
    var token: String = ""
    var items: List<Item>? = null
    var index: Int = 0
    var jump: Boolean = false
    var positionMs: Long = -1
    var play: Boolean? = null
    var repeat: String = "none"
    var volume: Float = 1f
    var pauseAtEnd: Boolean = false
    var sleepAt: Long = 0
}

@InvokeArg
class Seqs {
    var seqs: List<Long> = listOf()
}

@InvokeArg
class FileToSave {
    lateinit var name: String
    lateinit var type: String
    /** its bytes as Base64 */
    lateinit var content: String
}

@TauriPlugin(
    permissions = [
        Permission(strings = [Manifest.permission.READ_MEDIA_AUDIO], alias = "audio"),
        Permission(strings = [Manifest.permission.READ_EXTERNAL_STORAGE], alias = "storage"),
    ]
)
class AuroraPlugin(private val activity: Activity) : Plugin(activity) {
    private var controller: ListenableFuture<MediaController>? = null

    companion object {
        private var current: AuroraPlugin? = null

        /** Something changed in the player: the window asks what, if it is awake. */
        fun tell(event: String = "changed", what: JSObject = JSObject()) {
            current?.trigger(event, what)
        }
    }

    init {
        current = this
    }

    /** What the page is to leave free. Asking also says that it listens for Back. */
    @Command
    fun bars(invoke: Invoke) {
        Phone.listening = true
        invoke.resolve(Phone.bars)
    }

    /** Back on the first page: away from the app, and the music plays on. */
    @Command
    fun leave(invoke: Invoke) {
        activity.runOnUiThread {
            Phone.activity?.moveTaskToBack(true)
            invoke.resolve()
        }
    }

    /** Which right there is to ask for before the phone's music can be listed. */
    @Command
    fun musicAccess(invoke: Invoke) {
        val ret = JSObject()
        // Android 13 split the right to read files; asking for one this version does not know is refused
        ret.put("ask", if (Build.VERSION.SDK_INT >= 33) "audio" else "storage")
        invoke.resolve(ret)
    }

    /** Aurora's page in Android's settings: after two refusals only there a right can still be given. */
    @Command
    fun appSettings(invoke: Invoke) {
        activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null)))
        invoke.resolve()
    }

    /** Android's own list of music, by folder: each with the number of songs that lie in it directly. */
    @Command
    fun musicFolders(invoke: Invoke) {
        Thread {
            // the kinds of file the server reads (SUPPORTED_EXTENSIONS)
            val kinds = setOf("mp3", "flac", "m4a", "ogg", "opus", "wav", "wma", "aac", "aiff", "ape", "wv")
            val songs = HashMap<String, Int>()
            try {
                activity.contentResolver.query(
                    MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, arrayOf(MediaStore.Audio.Media.DATA),
                    // not ringtones, alarms or recordings
                    "${MediaStore.Audio.Media.IS_MUSIC} != 0", null, null,
                )?.use { rows ->
                    while (rows.moveToNext()) {
                        val file = rows.getString(0) ?: continue
                        if (file.substringAfterLast('.').lowercase() in kinds) songs.merge(file.substringBeforeLast('/'), 1, Int::plus)
                    }
                }
                val folders = JSArray()
                for ((path, count) in songs) folders.put(JSObject().apply {
                    put("path", path)
                    put("songs", count)
                })
                invoke.resolve(JSObject().apply { put("folders", folders) })
            } catch (e: RuntimeException) {
                invoke.reject(e.message)
            }
        }.start()
    }

    /** Android asks where the file goes, and under which name. */
    @Command
    fun saveFile(invoke: Invoke) {
        val file = invoke.parseArgs(FileToSave::class.java)
        val ask = Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(file.type).putExtra(Intent.EXTRA_TITLE, file.name)
        try {
            startActivityForResult(invoke, ask, "placeChosen")
        } catch (e: ActivityNotFoundException) {
            invoke.reject("This device has no app that saves files")
        }
    }

    @ActivityCallback
    fun placeChosen(invoke: Invoke, result: ActivityResult) {
        val place = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || place == null) return invoke.resolve(JSObject().apply { put("saved", false) })
        Thread {
            val files = activity.contentResolver
            try {
                val bytes = Base64.decode(invoke.parseArgs(FileToSave::class.java).content, Base64.DEFAULT)
                // "wt" also cuts off what a longer file of that name had
                (files.openOutputStream(place, "wt") ?: throw IOException("the place is gone")).use { it.write(bytes) }
                invoke.resolve(JSObject().apply { put("saved", true) })
            } catch (e: Exception) {
                // half a file looks like a whole one
                runCatching { DocumentsContract.deleteDocument(files, place) }
                invoke.reject("The file could not be saved: ${e.message}")
            }
        }.start()
    }

    /** Run on the main thread once the player is there; the first call starts it, from a visible window. */
    private fun withPlayer(invoke: Invoke, job: (ExoPlayer) -> Unit) {
        // the service may have gone since: then join the new one
        if (Media3Service.player == null) controller = null
        val token = SessionToken(activity, ComponentName(activity, Media3Service::class.java))
        val future = controller ?: MediaController.Builder(activity, token).buildAsync().also { controller = it }
        future.addListener({
            val player = Media3Service.player
            if (player == null) {
                controller = null
                invoke.reject("no player")
            } else {
                try {
                    job(player)
                } catch (e: IllegalArgumentException) {
                    invoke.reject(e.message)
                }
            }
        }, ContextCompat.getMainExecutor(activity))
    }

    @Command
    fun playerSet(invoke: Invoke) {
        val order = invoke.parseArgs(Order::class.java)
        // nothing to play and nothing yet: do not start the player for that
        if (order.items?.isEmpty() == true && controller == null) return invoke.resolve()
        withPlayer(invoke) { player ->
            apply(player, order)
            invoke.resolve()
        }
    }

    private fun apply(player: ExoPlayer, order: Order) {
        if (order.token.isNotEmpty()) Media3Service.server.setDefaultRequestProperties(mapOf("X-Aurora-Token" to order.token))
        val items = order.items?.map { Media3Service.media(it) }
        if (items != null) {
            val playing = player.currentMediaItem?.mediaId
            val keep = if (order.jump) -1 else items.indexOfFirst { it.mediaId == playing }
            if (items.isEmpty()) {
                player.clearMediaItems()
            } else if (keep >= 0) {
                swapAround(player, items, keep)
            } else {
                val item = order.items!![order.index]
                player.setMediaItems(items, order.index, (order.positionMs - item.startMs).coerceAtLeast(0))
                player.prepare()
            }
        } else if (order.positionMs >= 0) {
            val start = player.currentMediaItem?.mediaMetadata?.extras?.getLong("startMs") ?: 0
            player.seekTo((order.positionMs - start).coerceAtLeast(0))
        }
        player.repeatMode = when (order.repeat) {
            "one" -> Player.REPEAT_MODE_ONE
            "all" -> Player.REPEAT_MODE_ALL
            else -> Player.REPEAT_MODE_OFF
        }
        player.pauseAtEndOfMediaItems = order.pauseAtEnd
        Media3Service.volume = order.volume
        Media3Service.sleepTimer(order.sleepAt)
        Media3Service.level()
        when (order.play) {
            true -> {
                if (player.playbackState == Player.STATE_IDLE) player.prepare()
                if (player.playbackState == Player.STATE_ENDED) player.seekTo(0)
                player.play()
            }
            false -> player.pause()
            null -> {}
        }
    }

    /** A new list around the song that sounds, which is left as it is. */
    private fun swapAround(player: ExoPlayer, items: List<MediaItem>, keep: Int) {
        val at = player.currentMediaItemIndex
        if (at + 1 < player.mediaItemCount) player.removeMediaItems(at + 1, player.mediaItemCount)
        if (at > 0) player.removeMediaItems(0, at)
        player.addMediaItems(0, items.subList(0, keep))
        player.addMediaItems(items.subList(keep + 1, items.size))
        // another loudness mode: only the song's factor changes, the sound goes on
        val now = player.currentMediaItem!!
        val gain = items[keep].mediaMetadata.extras?.getFloat("gain", 1f)
        if (now.mediaMetadata.extras?.getFloat("gain", 1f) != gain && now.clippingConfiguration == items[keep].clippingConfiguration) {
            player.replaceMediaItem(keep, items[keep])
        }
    }

    @Command
    fun playerState(invoke: Invoke) {
        activity.runOnUiThread {
            val player = Media3Service.player
            val item = player?.currentMediaItem
            val ret = JSObject()
            ret.put("key", item?.mediaId ?: JSONObject.NULL)
            val start = item?.mediaMetadata?.extras?.getLong("startMs") ?: 0
            ret.put("positionMs", start + (player?.currentPosition ?: 0))
            // a call or another player holds it back for a while: that is not playing
            ret.put("playing", player != null && player.playWhenReady && player.playbackState != Player.STATE_ENDED &&
                player.playbackState != Player.STATE_IDLE && player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE)
            ret.put("ended", player?.playbackState == Player.STATE_ENDED)
            ret.put("slept", Media3Service.slept)
            ret.put("volume", (player?.volume ?: 0f).toDouble())
            val listens = Listens.of(activity)
            val heard = JSArray()
            for (l in listens.all()) heard.put(listens.json(l))
            ret.put("listens", heard)
            if (Media3Service.failed > 0) ret.put("failed", Media3Service.failed)
            Media3Service.failed = 0
            invoke.resolve(ret)
        }
    }

    @Command
    fun playerAck(invoke: Invoke) {
        val seqs = invoke.parseArgs(Seqs::class.java).seqs.toSet()
        activity.runOnUiThread {
            Listens.of(activity).forget(seqs)
            invoke.resolve()
        }
    }
}
