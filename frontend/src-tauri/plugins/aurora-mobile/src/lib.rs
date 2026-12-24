//! The Rust half only hands over to the Kotlin class.

use tauri::Runtime;
use tauri::plugin::{Builder, TauriPlugin};

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("aurora-mobile")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            _api.register_android_plugin("app.aurora.mobile", "AuroraPlugin")?;
            Ok(())
        })
        .build()
}
