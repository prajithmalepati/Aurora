package app.aurora.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

/**
 * For the two ways where Aurora makes the sound itself (the web view, the Rust engine): keeps the app running with the
 * screen off and gives the lock screen and headsets something to press. The window says what plays.
 */
class KeepAliveService : Service() {
    private lateinit var session: MediaSession
    private lateinit var wake: PowerManager.WakeLock
    private var focus: AudioFocusRequest? = null

    companion object {
        var running: KeepAliveService? = null
        var first: SessionArgs? = null
        private const val CHANNEL = "playing"
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = this
        session = MediaSession(this, "Aurora")
        session.setCallback(object : MediaSession.Callback() {
            override fun onPlay() = AuroraPlugin.tell("play")
            override fun onPause() = AuroraPlugin.tell("pause")
            override fun onSkipToNext() = AuroraPlugin.tell("next")
            override fun onSkipToPrevious() = AuroraPlugin.tell("previous")
            override fun onSeekTo(pos: Long) = AuroraPlugin.tell("seek", pos / 1000.0)
        })
        session.isActive = true
        wake = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "aurora:playing")
        if (Build.VERSION.SDK_INT >= 26) {
            getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL, "Now playing", NotificationManager.IMPORTANCE_LOW)
            )
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        show(first ?: SessionArgs())
        return START_NOT_STICKY
    }

    fun show(args: SessionArgs) {
        session.setMetadata(
            MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, args.title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, args.artist)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, (args.duration * 1000).toLong())
                .build()
        )
        val state = if (args.playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED
        session.setPlaybackState(
            PlaybackState.Builder()
                .setActions(
                    PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
                        PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS or
                        PlaybackState.ACTION_SEEK_TO
                )
                .setState(state, (args.position * 1000).toLong(), if (args.playing) 1f else 0f)
                .build()
        )
        val notification = notification(args)
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(1, notification)
        }
        if (args.playing && !wake.isHeld) wake.acquire(6 * 60 * 60 * 1000L)
        if (!args.playing && wake.isHeld) wake.release()
        if (args.playing && args.focus) takeFocus()
    }

    private fun takeFocus() {
        if (Build.VERSION.SDK_INT < 26 || focus != null) return
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build()
            )
            .setWillPauseWhenDucked(false)
            .setOnAudioFocusChangeListener { change ->
                when (change) {
                    AudioManager.AUDIOFOCUS_LOSS, AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> AuroraPlugin.tell("pause")
                    AudioManager.AUDIOFOCUS_GAIN -> AuroraPlugin.tell("play")
                }
            }
            .build()
        val answer = getSystemService(AudioManager::class.java).requestAudioFocus(request)
        android.util.Log.i("Aurora", "audio focus asked: $answer")
        focus = request
    }

    private fun notification(args: SessionArgs): Notification {
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(this, CHANNEL)
        } else {
            @Suppress("DEPRECATION") Notification.Builder(this)
        }
        packageManager.getLaunchIntentForPackage(packageName)?.let {
            builder.setContentIntent(PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE))
        }
        return builder
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle(args.title)
            .setContentText(args.artist)
            .setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken))
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .build()
    }

    override fun onDestroy() {
        if (Build.VERSION.SDK_INT >= 26) {
            focus?.let { getSystemService(AudioManager::class.java).abandonAudioFocusRequest(it) }
        }
        if (wake.isHeld) wake.release()
        session.release()
        running = null
        super.onDestroy()
    }
}
