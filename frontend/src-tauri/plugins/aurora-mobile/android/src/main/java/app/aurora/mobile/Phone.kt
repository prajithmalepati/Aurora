package app.aurora.mobile

import android.app.Activity
import android.graphics.Color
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

    /** The sky goes under the bars; the page is told what to leave free. The keyboard makes the page lower. A tablet
     *  keeps the computer's layout, which knows of no bars: there the whole page stays clear of them. */
    private fun keepClear(activity: Activity, view: WebView) {
        @Suppress("DEPRECATION")
        activity.window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        val content = activity.findViewById<View>(android.R.id.content)
        val density = activity.resources.displayMetrics.density
        // what shows beside a tablet's page, under the bars
        content.setBackgroundColor(Color.rgb(5, 6, 9))
        // the sizes are not known before the first layout, and change when the phone is turned
        content.addOnLayoutChangeListener { v, l, t, r, b, wasL, wasT, wasR, wasB ->
            if (r - l != wasR - wasL || b - t != wasB - wasT) v.post { v.requestApplyInsets() }
        }
        ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets ->
            val system = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            // the same sizes as PHONE_QUERY in lib/phone.ts, of the room left between the bars
            val tablet = (v.width - system.left - system.right) / density >= 960 &&
                (v.height - system.top - system.bottom) / density > 500
            if (tablet) v.setPadding(system.left, system.top, system.right, maxOf(system.bottom, keyboard))
            else v.setPadding(0, 0, 0, keyboard)
            val free = if (tablet) Insets.NONE else system
            bars = JSObject().apply {
                put("top", free.top / density)
                put("right", free.right / density)
                put("bottom", if (keyboard > 0) 0f else free.bottom / density)
                put("left", free.left / density)
                put("keyboard", keyboard > 0)
            }
            AuroraPlugin.tell("bars", bars)
            val rest = WindowInsetsCompat.Builder(insets).setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
            if (tablet) rest.setInsets(WindowInsetsCompat.Type.systemBars(), Insets.NONE)
                .setInsets(WindowInsetsCompat.Type.displayCutout(), Insets.NONE)
            rest.build()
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
