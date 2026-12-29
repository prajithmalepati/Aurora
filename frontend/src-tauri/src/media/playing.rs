//! What the system is told about the song that plays, and when. Nothing here knows which system it is.

use std::error::Error;
use std::sync::Arc;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

pub(crate) type Fault = Box<dyn Error>;
pub(crate) type Done = Result<(), Fault>;

/// A song as the page tells it (`NowPlaying` in `frontend/src/lib/shellMedia.ts`).
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub(crate) struct NowPlaying {
    pub id: u64,
    pub title: String,
    pub artist: String,
    pub album: String,
    /// Its cover's path on the sidecar.
    pub cover: Option<String>,
    pub playing: bool,
    pub position: f64,
    pub duration: f64,
}

#[derive(Clone, Debug)]
pub(crate) struct Shown {
    pub song: NowPlaying,
    since: Instant,
}

impl Shown {
    pub(crate) fn new(song: NowPlaying) -> Self {
        Self { song, since: Instant::now() }
    }

    /// Zero when it is not known.
    pub(crate) fn length(&self) -> Duration {
        seconds(self.song.duration)
    }

    /// Where the song is by now.
    pub(crate) fn place(&self) -> Duration {
        self.place_at(Instant::now())
    }

    fn place_at(&self, time: Instant) -> Duration {
        let mut place = seconds(self.song.position);
        if self.song.playing {
            place += time.saturating_duration_since(self.since);
        }
        if self.length().is_zero() { place } else { place.min(self.length()) }
    }
}

fn seconds(s: f64) -> Duration {
    Duration::try_from_secs_f64(s).unwrap_or_default()
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code, reason = "only Linux has them all"))]
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub(crate) enum Button {
    Play,
    Pause,
    Toggle,
    Next,
    Previous,
    Seek { to: f64 },
    /// Aurora's window, please. The only one that is not for the page.
    Raise,
}

pub(crate) type Press = Arc<dyn Fn(Button) + Send + Sync>;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Picture<'a> {
    /// The one that is there, or none if none is.
    Same,
    None,
    New(&'a [u8]),
}

/// The system's side: it shows a song until it is told otherwise.
pub(crate) trait System {
    fn show(&mut self, shown: &Shown, picture: Picture) -> Done;
    /// Every few seconds while a song plays, for a system that does not count along.
    fn place(&mut self, _shown: &Shown) -> Done {
        Ok(())
    }
    fn hide(&mut self) -> Done;
}

fn note(done: Done) {
    if let Err(e) = done {
        log::info!("media controls: {e}");
    }
}

/// Tells the system what the page tells, until the page's end of `told` is gone. A system without such a service is
/// asked once and then left alone.
pub(crate) fn run(
    told: &Receiver<Option<Shown>>,
    every: Duration,
    start: impl FnOnce() -> Result<Box<dyn System>, Fault>,
    fetch: impl Fn(&str) -> Option<Vec<u8>>,
) {
    let mut news = loop {
        match told.recv() {
            Ok(None) => {}
            Ok(first) => break first,
            Err(_) => return,
        }
    };
    let mut system = match start() {
        Ok(system) => system,
        Err(e) => return note(Err(e)),
    };
    let mut shown: Option<Shown> = None;
    loop {
        match &news {
            Some(now) if shown.as_ref().is_some_and(|s| s.song.cover == now.song.cover) => {
                note(system.show(now, Picture::Same));
            }
            Some(now) => {
                note(system.show(now, Picture::None));
                if let Some(cover) = now.song.cover.as_deref().and_then(&fetch) {
                    note(system.show(now, Picture::New(&cover)));
                }
            }
            None if shown.is_some() => note(system.hide()),
            None => {}
        }
        shown = news;
        news = loop {
            match told.recv_timeout(every) {
                // several at once, as after a cover that was slow: only the last still counts
                Ok(next) => break told.try_iter().last().unwrap_or(next),
                Err(RecvTimeoutError::Timeout) => {
                    if let Some(now) = shown.as_ref().filter(|s| s.song.playing) {
                        note(system.place(now));
                    }
                }
                Err(RecvTimeoutError::Disconnected) => return,
            }
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use std::sync::mpsc::channel;

    fn song(id: u64, cover: &str) -> NowPlaying {
        NowPlaying {
            id,
            title: format!("Song {id}"),
            cover: Some(cover.into()),
            playing: true,
            position: 10.0,
            duration: 60.0,
            ..Default::default()
        }
    }

    type Log = Arc<Mutex<Vec<String>>>;

    struct Paper(Log);
    impl System for Paper {
        fn show(&mut self, shown: &Shown, picture: Picture) -> Done {
            self.0.lock().unwrap().push(format!("{} {picture:?}", shown.song.title));
            Ok(())
        }
        fn place(&mut self, shown: &Shown) -> Done {
            self.0.lock().unwrap().push(format!("{} goes on", shown.song.title));
            Ok(())
        }
        fn hide(&mut self) -> Done {
            self.0.lock().unwrap().push("hidden".into());
            Err("a fault is no reason to stop".into())
        }
    }

    /// Runs until `tell` is done telling; a cover "none" is not to be had.
    fn log_of(every: Duration, tell: impl FnOnce(&dyn Fn(Option<NowPlaying>), &Log)) -> Vec<String> {
        let (page, told) = channel();
        let log = Log::default();
        let paper = Paper(log.clone());
        let runner = std::thread::spawn(move || {
            run(&told, every, || Ok(Box::new(paper)), |path| (path != "none").then(|| path.as_bytes().to_vec()));
        });
        tell(&|now| page.send(now.map(Shown::new)).unwrap(), &log);
        drop(page);
        runner.join().unwrap();
        log.lock().unwrap().clone()
    }

    /// Waits until `count` things were told.
    fn until(log: &Log, count: usize) {
        let start = Instant::now();
        while log.lock().unwrap().len() < count {
            assert!(start.elapsed() < Duration::from_secs(10), "only {:?}", log.lock().unwrap());
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    const LONG: Duration = Duration::from_secs(3600);

    #[test]
    fn a_song_comes_at_once_and_its_cover_after_it() {
        let log = log_of(LONG, |tell, log| {
            tell(Some(song(1, "a")));
            until(log, 2);
            tell(Some(NowPlaying { playing: false, ..song(1, "a") }));
            until(log, 3);
            tell(Some(song(2, "a")));
            until(log, 4);
            tell(Some(song(3, "none")));
            until(log, 5);
            tell(None);
            until(log, 6);
            tell(None);
            tell(Some(song(3, "none")));
            until(log, 7);
        });
        assert_eq!(
            log,
            ["Song 1 None", "Song 1 New([97])", "Song 1 Same", "Song 2 Same", "Song 3 None", "hidden", "Song 3 None"]
        );
    }

    #[test]
    fn only_a_playing_song_has_its_place_told_again() {
        let log = log_of(Duration::from_millis(5), |tell, log| {
            tell(Some(song(1, "none")));
            until(log, 3);
            tell(Some(NowPlaying { playing: false, ..song(1, "none") }));
            std::thread::sleep(Duration::from_millis(50));
        });
        assert_eq!(log[..3], ["Song 1 None", "Song 1 goes on", "Song 1 goes on"]);
        assert_eq!(log.last().unwrap(), "Song 1 Same", "nothing after the pause");
    }

    #[test]
    fn a_system_without_the_service_is_asked_once_and_not_before_a_song() {
        let (page, told) = channel();
        let mut asked = false;
        page.send(None).unwrap();
        page.send(Some(Shown::new(song(1, "a")))).unwrap();
        page.send(Some(Shown::new(song(2, "b")))).unwrap();
        run(
            &told,
            LONG,
            || {
                asked = true;
                Err("no session bus".into())
            },
            |_| panic!("no cover is needed"),
        );
        assert!(asked);

        let (page, told) = channel::<Option<Shown>>();
        page.send(None).unwrap();
        drop(page);
        run(&told, LONG, || panic!("nothing plays"), |_| None);
    }

    #[test]
    fn a_playing_song_goes_on_to_its_end_and_a_paused_one_stays() {
        let shown = Shown::new(song(1, "a"));
        let later = |s: u64| shown.since + Duration::from_secs(s);
        assert_eq!(shown.place_at(later(0)), Duration::from_secs(10));
        assert_eq!(shown.place_at(later(5)), Duration::from_secs(15));
        assert_eq!(shown.place_at(later(500)), Duration::from_secs(60));
        let endless = Shown { song: NowPlaying { duration: 0.0, ..shown.song.clone() }, ..shown.clone() };
        assert_eq!(endless.place_at(later(500)), Duration::from_secs(510));
        let paused = Shown { song: NowPlaying { playing: false, ..shown.song.clone() }, ..shown.clone() };
        assert_eq!(paused.place_at(later(500)), Duration::from_secs(10));
        let odd = Shown { song: NowPlaying { position: -1.0, ..paused.song.clone() }, ..paused };
        assert_eq!(odd.place_at(later(0)), Duration::ZERO);
    }

    #[test]
    fn the_page_and_the_shell_use_the_same_words() {
        let now: NowPlaying = serde_json::from_str(
            r#"{"id":7,"title":"T","artist":"A","album":"","cover":null,"playing":true,"position":1.5,"duration":200}"#,
        )
        .unwrap();
        assert_eq!((now.id, now.cover, now.position), (7, None, 1.5));
        let said = |button| serde_json::to_string(&button).unwrap();
        assert_eq!(said(Button::Toggle), r#"{"action":"toggle"}"#);
        assert_eq!(said(Button::Seek { to: 42.5 }), r#"{"action":"seek","to":42.5}"#);
    }
}
