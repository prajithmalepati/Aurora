package app.aurora.mobile

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.core.net.toUri
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.datasource.DataSourceBitmapLoader
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

/** Android's own player holds the window's queue and needs no window while it plays. All on the main thread. */
class Media3Service : MediaSessionService() {
    private var session: MediaSession? = null

    companion object {
        var player: ExoPlayer? = null

        /** Carries the key to the app's own server as a header: no address has it, so no log or other app sees it. */
        val server = DefaultHttpDataSource.Factory()

        /** The volume the user set; each song's loudness factor goes on top. */
        var volume = 1f
        var slept = false
        var failed = 0L
        private var failures = 0
        private val clock = Handler(Looper.getMainLooper())
        private val sleep = Runnable {
            slept = true
            player?.pause()
        }
        private var sleepAt = 0L

        fun level() {
            val p = player ?: return
            val gain = p.currentMediaItem?.mediaMetadata?.extras?.getFloat("gain", 1f) ?: 1f
            p.volume = (volume * gain).coerceIn(0f, 1f)
        }

        fun sleepTimer(at: Long) {
            if (at == sleepAt) return
            sleepAt = at
            clock.removeCallbacks(sleep)
            if (at > 0) clock.postDelayed(sleep, (at - System.currentTimeMillis()).coerceAtLeast(0))
        }

        fun media(item: Item): MediaItem {
            require(item.url.startsWith("http://127.0.0.1:")) { "not the app's own server" }
            val extras = Bundle()
            extras.putFloat("gain", item.gain)
            extras.putLong("songId", item.songId)
            extras.putDouble("spanS", item.spanS)
            extras.putLong("startMs", item.startMs)
            val about = MediaMetadata.Builder()
                .setTitle(item.title).setArtist(item.artist).setAlbumTitle(item.album).setExtras(extras)
            if (item.art.isNotEmpty()) about.setArtworkUri(item.art.toUri())
            val built = MediaItem.Builder().setMediaId(item.key).setUri(item.url).setMediaMetadata(about.build())
            if (item.startMs > 0 || item.endMs > 0) {
                val cut = MediaItem.ClippingConfiguration.Builder().setStartPositionMs(item.startMs)
                if (item.endMs > 0) cut.setEndPositionMs(item.endMs)
                built.setClippingConfiguration(cut.build())
            }
            return built.build()
        }
    }

    override fun onCreate() {
        super.onCreate()
        val music = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build()
        val data = DefaultDataSource.Factory(this, server)
        val exo = ExoPlayer.Builder(this)
            .setMediaSourceFactory(DefaultMediaSourceFactory(this).setDataSourceFactory(data))
            .setAudioAttributes(music, true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_LOCAL)
            .build()
        Listens.of(this).watch(exo)
        exo.addListener(object : Player.Listener {
            override fun onMediaItemTransition(item: MediaItem?, reason: Int) = level()

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (isPlaying) failures = 0
            }

            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM) slept = true
                if (playWhenReady) slept = false
            }

            // a file that cannot be played is passed over, also with the window asleep; two in a row stop
            override fun onPlayerError(error: PlaybackException) {
                failed = exo.currentMediaItem?.mediaMetadata?.extras?.getLong("songId") ?: 0
                if (++failures < 2 && exo.hasNextMediaItem()) {
                    exo.seekToNextMediaItem()
                    exo.prepare()
                } else {
                    exo.pause()
                }
            }

            // not for loading, which starts and ends all through a song and would wake the page each time
            override fun onEvents(player: Player, events: Player.Events) {
                if (events.containsAny(
                        Player.EVENT_MEDIA_ITEM_TRANSITION, Player.EVENT_PLAYBACK_STATE_CHANGED,
                        Player.EVENT_PLAY_WHEN_READY_CHANGED, Player.EVENT_IS_PLAYING_CHANGED,
                        Player.EVENT_PLAYBACK_SUPPRESSION_REASON_CHANGED, Player.EVENT_POSITION_DISCONTINUITY,
                        Player.EVENT_TIMELINE_CHANGED, Player.EVENT_REPEAT_MODE_CHANGED, Player.EVENT_PLAYER_ERROR,
                    )
                ) AuroraPlugin.tell()
            }
        })
        player = exo
        session = MediaSession.Builder(this, exo)
            .setBitmapLoader(DataSourceBitmapLoader.Builder(this).setDataSourceFactory(data).build())
            .build()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    override fun onDestroy() {
        Listens.of(this).finish()
        sleepTimer(0)
        session?.run {
            player.release()
            release()
        }
        session = null
        player = null
        super.onDestroy()
    }
}
