//! MPRIS: Linux desktops show the player that owns a name of this kind on the session bus, and send it the media keys.

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Duration;

use zbus::blocking::{Connection, connection::Builder};
use zbus::object_server::SignalEmitter;
use zbus::zvariant::{ObjectPath, Value};

use super::playing::{Button, Done, NowPlaying, Picture, Press, Shown, System};

const NAME: &str = "org.mpris.MediaPlayer2.aurora";
const PATH: &str = "/org/mpris/MediaPlayer2";

/// A place this far from where players expect it is a jump they have to hear of.
const JUMP: Duration = Duration::from_secs(1);

pub(crate) struct Controls {
    bus: Connection,
    /// Where the cover lies for the desktop to read, as MPRIS takes only an address.
    covers: PathBuf,
    cover: Option<PathBuf>,
    count: u32,
}

impl Controls {
    /// The name is only taken once a song is shown. `covers` is a directory of this program alone.
    pub(crate) fn new(bus: Builder<'_>, press: Press, covers: PathBuf) -> zbus::Result<Self> {
        let player = Player { press: press.clone(), shown: Shown::new(NowPlaying::default()), cover: None };
        let bus = bus.serve_at(PATH, App { press })?.serve_at(PATH, player)?.build()?;
        let _ = std::fs::remove_dir_all(&covers);
        Ok(Self { bus, covers, cover: None, count: 0 })
    }

    fn drop_cover(&mut self) {
        if let Some(old) = self.cover.take() {
            let _ = std::fs::remove_file(old);
        }
    }

    /// Every cover gets a name of its own: desktops keep a picture by its address.
    fn keep_cover(&mut self, picture: &[u8]) -> std::io::Result<()> {
        self.drop_cover();
        self.count += 1;
        let kind = if picture.starts_with(b"\x89PNG") { "png" } else { "jpg" };
        let file = self.covers.join(format!("{}-{}.{kind}", std::process::id(), self.count));
        std::fs::create_dir_all(&self.covers)?;
        std::fs::write(&file, picture)?;
        self.cover = Some(file);
        Ok(())
    }
}

impl System for Controls {
    fn show(&mut self, shown: &Shown, picture: Picture) -> Done {
        match picture {
            Picture::Same => {}
            Picture::None => self.drop_cover(),
            Picture::New(picture) => self.keep_cover(picture)?,
        }
        let player = self.bus.object_server().interface::<_, Player>(PATH)?;
        let jumped = {
            let mut player = player.get_mut();
            let jumped = player.shown.place().abs_diff(shown.place()) > JUMP;
            player.shown = shown.clone();
            player.cover = self.cover.as_ref().and_then(|c| tauri::Url::from_file_path(c).ok()).map(String::from);
            jumped
        };
        let (now, bus) = (player.get(), player.signal_emitter());
        tauri::async_runtime::block_on(async {
            now.metadata_changed(bus).await?;
            now.playback_status_changed(bus).await?;
            if jumped {
                Player::seeked(bus, micros(shown.place())).await?;
            }
            zbus::Result::Ok(())
        })?;
        self.bus.request_name(NAME)?;
        Ok(())
    }

    fn hide(&mut self) -> Done {
        self.drop_cover();
        self.bus.release_name(NAME)?;
        Ok(())
    }
}

fn micros(time: Duration) -> i64 {
    i64::try_from(time.as_micros()).unwrap_or(i64::MAX)
}

struct App {
    press: Press,
}

#[zbus::interface(name = "org.mpris.MediaPlayer2")]
impl App {
    fn raise(&self) {
        (self.press)(Button::Raise);
    }

    fn quit(&self) {}

    #[zbus(property)]
    fn can_quit(&self) -> bool {
        false
    }

    #[zbus(property)]
    fn can_raise(&self) -> bool {
        true
    }

    #[zbus(property)]
    fn has_track_list(&self) -> bool {
        false
    }

    #[zbus(property)]
    fn identity(&self) -> String {
        "Aurora".into()
    }

    /// `Aurora.desktop`, which the package installs: the icon is taken from it.
    #[zbus(property)]
    fn desktop_entry(&self) -> String {
        "Aurora".into()
    }

    #[zbus(property)]
    fn supported_uri_schemes(&self) -> Vec<String> {
        Vec::new()
    }

    #[zbus(property)]
    fn supported_mime_types(&self) -> Vec<String> {
        Vec::new()
    }
}

struct Player {
    press: Press,
    shown: Shown,
    cover: Option<String>,
}

impl Player {
    fn track(&self) -> String {
        format!("/app/aurora/song/{}", self.shown.song.id)
    }
}

#[zbus::interface(name = "org.mpris.MediaPlayer2.Player")]
impl Player {
    fn next(&self) {
        (self.press)(Button::Next);
    }

    fn previous(&self) {
        (self.press)(Button::Previous);
    }

    fn play(&self) {
        (self.press)(Button::Play);
    }

    fn pause(&self) {
        (self.press)(Button::Pause);
    }

    fn play_pause(&self) {
        (self.press)(Button::Toggle);
    }

    /// Aurora has no Stop: the song waits where it is.
    fn stop(&self) {
        (self.press)(Button::Pause);
    }

    /// From where the song is; past its end is the next song.
    fn seek(&self, offset: i64) {
        let to = micros(self.shown.place()).saturating_add(offset).max(0);
        let length = micros(self.shown.length());
        (self.press)(if length > 0 && to > length { Button::Next } else { Button::Seek { to: to as f64 / 1e6 } });
    }

    /// Of no effect when the song has changed meanwhile, or the place is not in it.
    fn set_position(&self, track: ObjectPath<'_>, position: i64) {
        if track.as_str() == self.track() && (0..=micros(self.shown.length())).contains(&position) {
            (self.press)(Button::Seek { to: position as f64 / 1e6 });
        }
    }

    #[zbus(signal)]
    async fn seeked(bus: &SignalEmitter<'_>, position: i64) -> zbus::Result<()>;

    #[zbus(property)]
    fn playback_status(&self) -> String {
        if self.shown.song.playing { "Playing".into() } else { "Paused".into() }
    }

    #[zbus(property)]
    fn metadata(&self) -> HashMap<String, Value<'static>> {
        let song = &self.shown.song;
        let mut all = HashMap::from([
            ("mpris:trackid".to_string(), Value::from(ObjectPath::from_string_unchecked(self.track()))),
            ("mpris:length".to_string(), Value::from(micros(self.shown.length()))),
            ("xesam:title".to_string(), Value::from(song.title.clone())),
            ("xesam:artist".to_string(), Value::from(vec![song.artist.clone()])),
            ("xesam:album".to_string(), Value::from(song.album.clone())),
        ]);
        if let Some(cover) = &self.cover {
            all.insert("mpris:artUrl".to_string(), Value::from(cover.clone()));
        }
        all
    }

    /// Asked for when it is wanted; players count along by themselves.
    #[zbus(property(emits_changed_signal = "false"))]
    fn position(&self) -> i64 {
        micros(self.shown.place())
    }

    #[zbus(property)]
    fn rate(&self) -> f64 {
        1.0
    }

    #[zbus(property)]
    fn minimum_rate(&self) -> f64 {
        1.0
    }

    #[zbus(property)]
    fn maximum_rate(&self) -> f64 {
        1.0
    }

    #[zbus(property)]
    fn volume(&self) -> f64 {
        1.0
    }

    #[zbus(property)]
    fn can_go_next(&self) -> bool {
        true
    }

    #[zbus(property)]
    fn can_go_previous(&self) -> bool {
        true
    }

    #[zbus(property)]
    fn can_play(&self) -> bool {
        true
    }

    #[zbus(property)]
    fn can_pause(&self) -> bool {
        true
    }

    #[zbus(property)]
    fn can_seek(&self) -> bool {
        true
    }

    #[zbus(property)]
    fn can_control(&self) -> bool {
        true
    }
}

/// On a session bus of their own (`dbus-daemon`), never on the one of whoever runs them.
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::process::{Child, Command, Stdio};
    use std::sync::{Arc, mpsc};
    use zbus::zvariant::OwnedValue;

    const PLAYER: &str = "org.mpris.MediaPlayer2.Player";

    struct Bus {
        daemon: Child,
        address: String,
    }

    impl Bus {
        fn new() -> Self {
            let mut daemon = Command::new("dbus-daemon")
                .args(["--session", "--nofork", "--print-address"])
                .stdout(Stdio::piped())
                .spawn()
                .expect("dbus-daemon");
            let mut address = String::new();
            BufReader::new(daemon.stdout.take().unwrap()).read_line(&mut address).unwrap();
            Self { daemon, address: address.trim().to_string() }
        }

        fn connect(&self) -> Builder<'_> {
            Builder::address(self.address.as_str()).unwrap()
        }
    }

    impl Drop for Bus {
        fn drop(&mut self) {
            let _ = self.daemon.kill();
            let _ = self.daemon.wait();
        }
    }

    /// What a desktop sees of the player, or nothing when it is not there.
    fn seen(desktop: &Connection) -> Option<HashMap<String, OwnedValue>> {
        let all = desktop.call_method(Some(NAME), PATH, Some("org.freedesktop.DBus.Properties"), "GetAll", &(PLAYER,));
        Some(all.ok()?.body().deserialize().unwrap())
    }

    fn text(all: &HashMap<String, OwnedValue>, key: &str) -> String {
        all[key].try_clone().unwrap().try_into().unwrap()
    }

    fn metadata(all: &HashMap<String, OwnedValue>) -> HashMap<String, OwnedValue> {
        all["Metadata"].try_clone().unwrap().try_into().unwrap()
    }

    #[test]
    fn a_desktop_sees_the_song_only_while_it_is_shown_and_its_buttons_arrive() {
        let bus = Bus::new();
        let desktop = bus.connect().build().unwrap();
        let covers = std::env::temp_dir().join(format!("aurora-now-playing-{}", std::process::id()));
        let (pressed, presses) = mpsc::channel();
        let press: Press = Arc::new(move |button| pressed.send(button).unwrap());
        let mut controls = Controls::new(bus.connect(), press, covers.clone()).unwrap();
        assert!(seen(&desktop).is_none(), "nothing before a song");

        let song = NowPlaying {
            id: 7,
            title: "Title".into(),
            artist: "Artist".into(),
            album: "Album".into(),
            playing: true,
            position: 10.0,
            duration: 200.0,
            ..Default::default()
        };
        controls.show(&Shown::new(song.clone()), Picture::New(b"\x89PNG one")).unwrap();
        let all = seen(&desktop).unwrap();
        assert_eq!(text(&all, "PlaybackStatus"), "Playing");
        let place = i64::try_from(&all["Position"]).unwrap();
        assert!((10_000_000..20_000_000).contains(&place), "{place}");
        let first = metadata(&all);
        assert_eq!(text(&first, "xesam:title"), "Title");
        assert_eq!(i64::try_from(&first["mpris:length"]).unwrap(), 200_000_000);
        let file = |all: &HashMap<String, OwnedValue>| {
            tauri::Url::parse(&text(all, "mpris:artUrl")).unwrap().to_file_path().unwrap()
        };
        assert_eq!(std::fs::read(file(&first)).unwrap(), b"\x89PNG one");

        let press = |name: &str| desktop.call_method(Some(NAME), PATH, Some(PLAYER), name, &()).unwrap();
        for name in ["Play", "Pause", "PlayPause", "Next", "Previous", "Stop"] {
            press(name);
        }
        let track = ObjectPath::try_from("/app/aurora/song/7").unwrap();
        let other = ObjectPath::try_from("/app/aurora/song/8").unwrap();
        for (track, place) in [(&other, 1_i64), (&track, 201_000_000), (&track, 90_000_000)] {
            desktop.call_method(Some(NAME), PATH, Some(PLAYER), "SetPosition", &(track, place)).unwrap();
        }
        desktop.call_method(Some(NAME), PATH, Some(PLAYER), "Seek", &(-60_000_000_i64,)).unwrap();
        desktop.call_method(Some(NAME), PATH, Some(PLAYER), "Seek", &(300_000_000_i64,)).unwrap();
        assert_eq!(
            presses.try_iter().collect::<Vec<_>>(),
            [
                Button::Play,
                Button::Pause,
                Button::Toggle,
                Button::Next,
                Button::Previous,
                Button::Pause,
                Button::Seek { to: 90.0 },
                Button::Seek { to: 0.0 },
                Button::Next,
            ]
        );

        controls.show(&Shown::new(NowPlaying { playing: false, ..song }), Picture::New(b"two")).unwrap();
        let all = seen(&desktop).unwrap();
        assert_eq!(text(&all, "PlaybackStatus"), "Paused");
        assert_eq!(i64::try_from(&all["Position"]).unwrap(), 10_000_000);
        let second = metadata(&all);
        assert_ne!(file(&first), file(&second), "a new cover has a new address");
        assert!(!file(&first).exists());

        controls.hide().unwrap();
        assert!(seen(&desktop).is_none(), "nothing after it");
        assert!(!file(&second).exists());
        controls.show(&Shown::new(NowPlaying::default()), Picture::None).unwrap();
        assert!(!metadata(&seen(&desktop).unwrap()).contains_key("mpris:artUrl"));
        let _ = std::fs::remove_dir_all(covers);
    }
}
