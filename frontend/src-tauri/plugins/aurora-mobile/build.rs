const COMMANDS: &[&str] = &[
    "check_permissions",
    "request_permissions",
    "register_listener",
    "remove_listener",
    "music_dir",
    "player_set",
    "player_state",
    "player_ack",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).android_path("android").build();
}
