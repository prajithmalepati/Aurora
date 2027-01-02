//! What the shell tells Windows about a song is read back the way the volume flyout reads it. The two files are taken in
//! by themselves: a test program that holds all of Tauri does not start on Windows without the app's manifest.
#![cfg(windows)]
#![allow(dead_code, reason = "the two files are taken in whole")]

#[path = "../src/media/playing.rs"]
mod playing;
#[path = "../src/media/smtc.rs"]
mod smtc;

use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

use playing::{Button, NowPlaying, Picture, Shown, System};
use windows::Foundation::TimeSpan;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session, GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
};
use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, WINDOW_EX_STYLE, WS_OVERLAPPEDWINDOW};
use windows::core::{Result, w};

const TITLE: &str = "Aurora's own test song";
/// The name and the icon come from the Start menu entry with this id.
const PROGRAM: &str = "app.aurora.music";

fn ours(manager: &Manager) -> Result<Option<Session>> {
    for session in manager.GetSessions()? {
        if session.TryGetMediaPropertiesAsync()?.join()?.Title()? == TITLE {
            return Ok(Some(session));
        }
    }
    Ok(None)
}

/// Windows passes everything on in its own time.
fn eventually(what: &str, mut is: impl FnMut() -> Result<bool>) {
    let start = Instant::now();
    let mut last = is();
    while !matches!(last, Ok(true)) {
        assert!(start.elapsed() < Duration::from_secs(20), "{what}: {last:?}");
        std::thread::sleep(Duration::from_millis(100));
        last = is();
    }
}

#[test]
fn windows_shows_the_song_while_it_is_shown_and_hands_on_the_buttons() {
    smtc::name_program(PROGRAM);
    // SAFETY: the class and the name are fixed strings, and nothing else is pointed to.
    let window = unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("STATIC"),
            w!("Aurora"),
            WS_OVERLAPPEDWINDOW,
            0,
            0,
            200,
            100,
            None,
            None,
            None,
            None,
        )
    }
    .unwrap();
    let manager = Manager::RequestAsync().unwrap().join().unwrap();
    let (pressed, presses) = mpsc::channel();
    let mut controls = smtc::Controls::new(window, Arc::new(move |button| pressed.send(button).unwrap())).unwrap();
    assert!(ours(&manager).unwrap().is_none(), "nothing before a song");

    let song = NowPlaying {
        id: 7,
        title: TITLE.into(),
        artist: "Artist".into(),
        album: "Album".into(),
        playing: true,
        position: 10.0,
        duration: 200.0,
        ..Default::default()
    };
    controls.show(&Shown::new(song.clone()), Picture::New(include_bytes!("../icons/32x32.png"))).unwrap();
    eventually("the song is there", || Ok(ours(&manager)?.is_some()));
    let session = ours(&manager).unwrap().unwrap();
    assert_eq!(session.SourceAppUserModelId().unwrap(), PROGRAM);
    let shown = session.TryGetMediaPropertiesAsync().unwrap().join().unwrap();
    assert_eq!(shown.Artist().unwrap(), "Artist");
    assert_eq!(shown.AlbumTitle().unwrap(), "Album");
    eventually("its cover is there", || Ok(session.TryGetMediaPropertiesAsync()?.join()?.Thumbnail().is_ok()));
    eventually("it plays", || Ok(session.GetPlaybackInfo()?.PlaybackStatus()? == Status::Playing));
    eventually("its length and place are known", || {
        let line = session.GetTimelineProperties()?;
        let (place, length) = (Duration::from(line.Position()?).as_secs(), Duration::from(line.EndTime()?).as_secs());
        Ok(length == 200 && (10..60).contains(&place))
    });

    let arrives = |button: Button, handed_on: bool| {
        assert!(handed_on, "{button:?}");
        assert_eq!(presses.recv_timeout(Duration::from_secs(10)), Ok(button));
    };
    arrives(Button::Pause, session.TryPauseAsync().unwrap().join().unwrap());
    arrives(Button::Next, session.TrySkipNextAsync().unwrap().join().unwrap());
    arrives(Button::Previous, session.TrySkipPreviousAsync().unwrap().join().unwrap());
    let at_90 = TimeSpan::from(Duration::from_secs(90)).Duration;
    arrives(Button::Seek { to: 90.0 }, session.TryChangePlaybackPositionAsync(at_90).unwrap().join().unwrap());

    controls.show(&Shown::new(NowPlaying { playing: false, ..song.clone() }), Picture::Same).unwrap();
    eventually("it pauses", || Ok(session.GetPlaybackInfo()?.PlaybackStatus()? == Status::Paused));
    controls.hide().unwrap();
    eventually("nothing after it", || Ok(ours(&manager)?.is_none()));
    controls.show(&Shown::new(song), Picture::None).unwrap();
    eventually("it comes back", || Ok(ours(&manager)?.is_some()));
}
