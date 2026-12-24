use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use rusqlite::Connection;

use super::*;
use crate::db::open_memory;
use crate::scanner::db::{ScanResult, create_minimal_wav, import_scanned_songs};

const RED: [u8; 3] = [220, 20, 20];
const BLUE: [u8; 3] = [20, 20, 220];

struct Library {
    conn: Connection,
    root: tempfile::TempDir,
}

#[derive(Debug, Clone, PartialEq)]
struct Shown {
    art: Option<String>,
    color: Option<String>,
    thumb: bool,
}

impl Shown {
    fn from_folder(&self) -> bool {
        self.art.as_deref().is_some_and(|a| a.starts_with(MARK)) && self.color.is_some() && self.thumb
    }

    fn nothing(&self) -> bool {
        *self == Shown { art: None, color: None, thumb: false }
    }
}

impl Library {
    fn new(songs: &[&str]) -> Self {
        let lib = Library { conn: open_memory().unwrap(), root: tempfile::tempdir().unwrap() };
        for song in songs {
            lib.song(song);
        }
        lib
    }

    fn path(&self, name: &str) -> PathBuf {
        let path = self.root.path().join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        path
    }

    fn song(&self, name: &str) {
        fs::write(self.path(name), create_minimal_wav()).unwrap();
    }

    /// A picture `age` seconds old.
    fn picture(&self, name: &str, rgb: [u8; 3], age: u64) -> PathBuf {
        let path = self.path(name);
        image::RgbImage::from_pixel(100, 100, image::Rgb(rgb)).save_with_format(&path, image::ImageFormat::Png).unwrap();
        aged(&path, age);
        path
    }

    fn scan(&self) -> ScanResult {
        import_scanned_songs(&self.conn, self.root.path().to_str().unwrap(), None, None, None).unwrap()
    }

    fn look(&self) -> Looked {
        settle(&self.conn, self.root.path().to_str().unwrap(), None).unwrap()
    }

    fn shown(&self, title: &str) -> Shown {
        self.conn
            .query_row(
                "SELECT album_art_path, dominant_color, bleed_thumb IS NOT NULL FROM songs WHERE title = ?1",
                [title],
                |r| Ok(Shown { art: r.get(0)?, color: r.get(1)?, thumb: r.get(2)? }),
            )
            .unwrap()
    }
}

fn aged(path: &Path, secs: u64) {
    File::options().write(true).open(path).unwrap().set_modified(SystemTime::now() - Duration::from_secs(secs)).unwrap();
}

fn kept_file(shown: &Shown) -> PathBuf {
    crate::paths::ALBUM_ART_DIR.join(shown.art.as_deref().unwrap())
}

#[test]
fn a_song_without_a_picture_takes_the_one_in_its_folder() {
    let lib = Library::new(&["Quiet Harbor/one.wav", "Quiet Harbor/two.wav", "Bare/three.wav"]);
    let picture = lib.picture("Quiet Harbor/COVER.Png", RED, 100);
    let result = lib.scan();
    assert_eq!((result.new_songs, result.pictures), (3, 2));
    let one = lib.shown("one");
    assert!(one.from_folder(), "{one:?}");
    assert_eq!(one, lib.shown("two"));
    assert_eq!(fs::read(kept_file(&one)).unwrap(), fs::read(picture).unwrap());
    assert!(kept_file(&one).extension().unwrap() == "png", "the ending follows what it is");
    assert!(lib.shown("three").nothing());
    assert_eq!(fs::read_dir(lib.root.path().join("Quiet Harbor")).unwrap().count(), 3, "nothing is written beside the music");
}

#[test]
fn cover_goes_before_folder_and_front_and_a_broken_one_is_passed_by() {
    let lib = Library::new(&["A/one.wav"]);
    let front = lib.picture("A/front.png", BLUE, 100);
    lib.scan();
    assert_eq!(fs::read(kept_file(&lib.shown("one"))).unwrap(), fs::read(front).unwrap());
    let folder = lib.picture("A/Folder.png", RED, 100);
    fs::write(lib.path("A/cover.jpg"), b"not a picture").unwrap();
    lib.picture("A/back.png", BLUE, 100);
    lib.scan();
    let one = lib.shown("one");
    assert!(one.from_folder());
    assert_eq!(fs::read(kept_file(&one)).unwrap(), fs::read(folder).unwrap());
    assert_eq!(lib.look().songs, 0, "and it stays");
}

#[test]
fn a_disc_takes_the_picture_above_it_and_other_folders_do_not() {
    let lib = Library::new(&["Album/CD1/one.wav", "Album/Disc 2/two.wav", "Album/Bonus/three.wav", "Album/CD3/four.wav"]);
    lib.picture("Album/cover.png", RED, 100);
    lib.picture("Album/CD3/cover.png", BLUE, 100);
    lib.scan();
    assert!(lib.shown("one").from_folder());
    assert_eq!(lib.shown("one"), lib.shown("two"));
    assert!(lib.shown("three").nothing());
    assert!(lib.shown("four").from_folder());
    assert_ne!(lib.shown("four").art, lib.shown("one").art, "its own folder comes first");
}

#[test]
fn folders_named_like_a_disc() {
    for name in ["CD1", "cd 01", "Disc 2", "DISK_3", "disc-10", "Disc 1 - Early Songs", "CD 2 (Live)"] {
        assert!(DISC.is_match(name), "{name}");
    }
    for name in ["CD", "Disco 2", "Discovery", "CD1984", "My CD1", "Bonus", "2"] {
        assert!(!DISC.is_match(name), "{name}");
    }
}

#[test]
fn a_song_keeps_the_picture_it_has() {
    let lib = Library::new(&["A/one.wav", "A/two.wav"]);
    lib.scan();
    lib.conn.execute_batch("UPDATE songs SET album_art_path = 'own.jpg', dominant_color = 'c' WHERE title = 'one'").unwrap();
    let cover = lib.picture("A/cover.png", RED, 100);
    lib.scan();
    assert_eq!(lib.shown("one"), Shown { art: Some("own.jpg".into()), color: Some("c".into()), thumb: false });
    assert!(lib.shown("two").from_folder());
    fs::remove_file(cover).unwrap();
    lib.scan();
    assert_eq!(lib.shown("one").art.as_deref(), Some("own.jpg"));
}

#[test]
fn the_picture_inside_the_file_wins() {
    if !crate::scanner::tests::ffmpeg_available() {
        eprintln!("skipping: ffmpeg not on PATH");
        return;
    }
    let lib = Library::new(&[]);
    let inside = lib.picture("other/inside.png", BLUE, 100);
    lib.picture("A/cover.png", RED, 100);
    let ok = std::process::Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=duration=1", "-i"])
        .arg(&inside)
        .args(["-map", "0:a", "-map", "1:v", "-c:v", "copy", "-disposition:v", "attached_pic", "-metadata", "title=one"])
        .arg(lib.path("A/one.flac"))
        .status()
        .unwrap()
        .success();
    assert!(ok);
    assert_eq!(lib.scan().pictures, 0);
    let one = lib.shown("one");
    assert!(one.color.is_some() && !one.art.as_deref().unwrap().starts_with(MARK), "{one:?}");
}

#[test]
fn songs_in_the_library_already_get_theirs_with_the_next_scan() {
    let lib = Library::new(&["A/one.wav", "A/two.wav"]);
    lib.scan();
    assert!(lib.shown("one").nothing());
    lib.picture("A/cover.png", RED, 100);
    let again = lib.scan();
    assert_eq!((again.skipped_exact, again.imported, again.pictures), (2, 0, 2));
    assert!(lib.shown("one").from_folder());
    assert_eq!(lib.scan().pictures, 0);
}

#[test]
fn another_picture_is_taken_and_a_removed_one_goes() {
    let lib = Library::new(&["A/one.wav"]);
    let cover = lib.picture("A/cover.png", RED, 100);
    lib.scan();
    let red = lib.shown("one");
    lib.picture("A/cover.png", BLUE, 50);
    lib.scan();
    let blue = lib.shown("one");
    assert!(blue.from_folder());
    assert!(blue.art != red.art && blue.color != red.color);

    fs::write(&cover, b"half a pic").unwrap();
    lib.scan();
    assert_eq!(lib.shown("one"), blue, "one that cannot be read changes nothing");

    fs::remove_file(&cover).unwrap();
    assert_eq!(lib.scan().pictures, 1);
    assert!(lib.shown("one").nothing());
}

#[test]
fn a_folder_that_cannot_be_looked_at_changes_nothing() {
    let lib = Library::new(&["A/one.wav"]);
    lib.picture("A/cover.png", RED, 100);
    lib.scan();
    let before = lib.shown("one");
    fs::rename(lib.root.path().join("A"), lib.root.path().join("elsewhere")).unwrap();
    assert_eq!(lib.look(), Looked { folders: 1, pictures: 0, songs: 0 });
    assert_eq!(lib.shown("one"), before);
}

#[test]
fn a_file_read_again_keeps_its_cover_and_colors() {
    let lib = Library::new(&["A/one.wav", "A/two.wav"]);
    lib.picture("A/cover.png", RED, 100);
    lib.scan();
    let before = lib.shown("one");
    aged(&lib.path("A/one.wav"), 5000);
    assert_eq!(lib.scan().imported, 1);
    assert_eq!(lib.shown("one"), before);
}

#[test]
fn only_a_normal_file_of_a_sensible_size_counts() {
    let lib = Library::new(&["Folder/one.wav", "Large/two.wav", "Link/three.wav"]);
    fs::create_dir(lib.root.path().join("Folder/cover.jpg")).unwrap();
    let large = lib.picture("Large/cover.png", RED, 100);
    File::options().write(true).open(large).unwrap().set_len(MAX_BYTES + 1).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(lib.picture("elsewhere/x.png", RED, 100), lib.path("Link/cover.png")).unwrap();
    lib.scan();
    for title in ["one", "two", "three"] {
        assert!(lib.shown(title).nothing(), "{title}");
    }
}

#[test]
fn a_large_library_costs_one_look_a_folder() {
    let lib = Library::new(&[]);
    let root = crate::scanner::stored_path(lib.root.path());
    for folder in 0..500 {
        fs::create_dir(lib.root.path().join(format!("a{folder}"))).unwrap();
    }
    lib.conn
        .execute(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 49999) \
             INSERT INTO songs (title, artist, file_path, file_format, source, created_at, updated_at) \
             SELECT 's' || i, 'a', ?1 || ?2 || 'a' || (i % 500) || ?2 || i || '.mp3', 'mp3', 'local_scan', '', '' FROM n",
            [root.as_str(), std::path::MAIN_SEPARATOR_STR],
        )
        .unwrap();
    assert_eq!(lib.look(), Looked { folders: 500, pictures: 0, songs: 0 });
    lib.picture("a7/cover.png", RED, 100);
    lib.picture("a8/folder.png", BLUE, 100);
    assert_eq!(lib.look(), Looked { folders: 500, pictures: 2, songs: 200 });
    assert_eq!(lib.look(), Looked { folders: 500, pictures: 0, songs: 0 });

    lib.conn.execute_batch("UPDATE songs SET album_art_path = NULL WHERE title = 's7'").unwrap();
    assert_eq!(lib.look(), Looked { folders: 500, pictures: 0, songs: 1 }, "a new song shares what the album has");
    assert_eq!(lib.shown("s7"), lib.shown("s507"));
}
