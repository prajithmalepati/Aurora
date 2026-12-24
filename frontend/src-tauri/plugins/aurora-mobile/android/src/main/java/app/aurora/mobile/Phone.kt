package app.aurora.mobile

import android.app.Activity
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import app.tauri.plugin.JSObject

/** What the phone asks of the window around the page. Called from the classes wry writes (frontend/.cargo/config.toml). */
object Phone {
    /** The activity on screen; a recreated one takes its place. */
    var activity: Activity? = null
        private set

    /** The page has asked for the bars, so it also hears Back. */
    var listening = false

    /** What the system's bars take, in the page's pixels, and whether the keyboard is open. */
    var bars = JSObject()
        private set

    fun page(view: WebView) {
        val activity = view.context as? ComponentActivity ?: return
        this.activity = activity
        listening = false
        lightIcons(activity)
        keepClear(activity, view)
        // wry's own callback comes after this one and hands on what it cannot go back from
        activity.onBackPressedDispatcher.addCallback(activity, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (listening) AuroraPlugin.tell("back", JSObject()) else activity.moveTaskToBack(true)
            }
        })
    }

    /** The sky is dark whatever the phone's theme is. */
    private fun lightIcons(activity: Activity) {
        val window = activity.window
        WindowCompat.getInsetsController(window, window.decorView).run {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }
        if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
    }

    /** The sky goes under the bars; the page is told what to leave free. The keyboard makes the page lower. */
    private fun keepClear(activity: Activity, view: WebView) {
        @Suppress("DEPRECATION")
        activity.window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        val content = activity.findViewById<View>(android.R.id.content)
        val density = activity.resources.displayMetrics.density
        ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets ->
            val system = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            v.setPadding(0, 0, 0, keyboard)
            bars = JSObject().apply {
                put("top", system.top / density)
                put("right", system.right / density)
                put("bottom", if (keyboard > 0) 0f else system.bottom / density)
                put("left", system.left / density)
                put("keyboard", keyboard > 0)
            }
            AuroraPlugin.tell("bars", bars)
            WindowInsetsCompat.Builder(insets).setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE).build()
        }
        content.requestApplyInsets()
    }

    /** Android ended the page's process. Its view is of no more use: a new activity brings a new page, once it is seen. */
    fun gone(view: WebView) {
        val activity = view.context as? ComponentActivity ?: return
        listening = false
        (view.parent as? ViewGroup)?.removeView(view)
        view.destroy()
        // on screen this runs at once, asleep when the app is opened
        activity.lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onResume(owner: LifecycleOwner) {
                owner.lifecycle.removeObserver(this)
                activity.recreate()
            }
        })
    }
}
