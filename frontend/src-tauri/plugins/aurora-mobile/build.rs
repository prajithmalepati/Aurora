const COMMANDS: &[&str] = &[
    "check_permissions",
    "request_permissions",
    "register_listener",
    "remove_listener",
    "music_dir",
    "session",
    "session_end",
    "media3_play",
    "media3_state",
    "media3_stop",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).android_path("android").build();
}
