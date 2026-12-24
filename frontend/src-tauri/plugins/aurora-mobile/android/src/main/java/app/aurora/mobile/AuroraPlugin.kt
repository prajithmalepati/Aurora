package app.aurora.mobile

import android.Manifest
import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.os.Environment
import android.webkit.WebView
import androidx.core.content.ContextCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.common.util.concurrent.ListenableFuture

@InvokeArg
class SessionArgs {
    var playing: Boolean = false
    var title: String = ""
    var artist: String = ""
    var position: Double = 0.0
    var duration: Double = 0.0
    /** Ask Android for the sound, so that a call or another player stops ours. */
    var focus: Boolean = false
    /** Trial: undo the web view's onPause, which Tauri's activity calls when the screen goes off. */
    var awake: Boolean = false
}

@InvokeArg
class Item {
    lateinit var url: String
    var title: String = ""
    var artist: String = ""
    var gain: Float = 1f
}

@InvokeArg
class QueueArgs {
    var items: List<Item> = listOf()
}

@TauriPlugin(
    permissions = [
        Permission(strings = [Manifest.permission.READ_MEDIA_AUDIO], alias = "audio"),
        Permission(strings = [Manifest.permission.READ_EXTERNAL_STORAGE], alias = "storage"),
        Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notifications"),
    ]
)
class AuroraPlugin(private val activity: Activity) : Plugin(activity) {
    private var controller: ListenableFuture<MediaController>? = null
    private var web: WebView? = null

    override fun load(webView: WebView) {
        web = webView
    }

    companion object {
        private var current: AuroraPlugin? = null

        /** A button on the lock screen or a headset, or a call: the window decides. */
        fun tell(action: String, position: Double = 0.0) {
            val event = JSObject()
            event.put("action", action)
            event.put("position", position)
            current?.trigger("media", event)
        }
    }

    init {
        current = this
    }

    @Command
    fun musicDir(invoke: Invoke) {
        val ret = JSObject()
        ret.put("path", Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC).absolutePath)
        invoke.resolve(ret)
    }

    @Command
    fun session(invoke: Invoke) {
        val args = invoke.parseArgs(SessionArgs::class.java)
        if (args.awake && args.playing) web?.let { it.post { it.onResume() } }
        val service = KeepAliveService.running
        if (service != null) {
            service.show(args)
        } else if (args.playing) {
            // only ever from a visible window: Android 17 gives a service started there the right to be heard
            KeepAliveService.first = args
            ContextCompat.startForegroundService(activity, Intent(activity, KeepAliveService::class.java))
        }
        invoke.resolve()
    }

    @Command
    fun sessionEnd(invoke: Invoke) {
        activity.stopService(Intent(activity, KeepAliveService::class.java))
        invoke.resolve()
    }

    @Command
    fun media3Play(invoke: Invoke) {
        val items = invoke.parseArgs(QueueArgs::class.java).items.map { item ->
            val extras = android.os.Bundle()
            extras.putFloat("gain", item.gain)
            MediaItem.Builder()
                .setUri(item.url)
                .setMediaMetadata(
                    MediaMetadata.Builder().setTitle(item.title).setArtist(item.artist).setExtras(extras).build()
                )
                .build()
        }
        val token = SessionToken(activity, ComponentName(activity, Media3Service::class.java))
        val future = controller ?: MediaController.Builder(activity, token).buildAsync().also { controller = it }
        future.addListener({
            val player = Media3Service.player
            if (player == null) {
                invoke.reject("no player")
            } else {
                player.setMediaItems(items)
                player.prepare()
                player.play()
                invoke.resolve()
            }
        }, ContextCompat.getMainExecutor(activity))
    }

    @Command
    fun media3State(invoke: Invoke) {
        activity.runOnUiThread {
            val player = Media3Service.player
            val ret = JSObject()
            ret.put("index", player?.currentMediaItemIndex ?: -1)
            ret.put("position", (player?.currentPosition ?: 0) / 1000.0)
            ret.put("playing", player?.isPlaying ?: false)
            ret.put("volume", (player?.volume ?: 0f).toDouble())
            invoke.resolve(ret)
        }
    }

    @Command
    fun media3Stop(invoke: Invoke) {
        activity.runOnUiThread {
            Media3Service.player?.run { stop(); clearMediaItems() }
            controller?.let { MediaController.releaseFuture(it) }
            controller = null
            activity.stopService(Intent(activity, Media3Service::class.java))
            invoke.resolve()
        }
    }
}
