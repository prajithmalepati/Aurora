const COMMANDS: &[&str] = &[
    "check_permissions",
    "request_permissions",
    "register_listener",
    "remove_listener",
    "bars",
    "leave",
    "music_access",
    "app_settings",
    "music_folders",
    "player_set",
    "player_state",
    "player_ack",
    "save_file",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).android_path("android").build();
}
