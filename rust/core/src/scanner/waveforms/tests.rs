use super::*;
use crate::db::open_memory;
use crate::scanner::db::{create_minimal_wav, import_scanned_songs};

fn library(dir: &Path, names: &[&str]) -> Connection {
    for name in names {
        std::fs::write(dir.join(name), create_minimal_wav()).unwrap();
    }
    let conn = open_memory().unwrap();
    import_scanned_songs(&conn, dir.to_str().unwrap(), None, None, None).unwrap();
    conn
}

fn waveforms(conn: &Connection) -> Vec<Option<String>> {
    let mut rows = conn.prepare("SELECT waveform_peaks FROM songs ORDER BY title").unwrap();
    rows.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect()
}

/// A file with a tone, so that its waveform is not flat; `loud` from 0 to 1.
fn tone(loud: f64) -> Vec<u8> {
    let mut wav = create_minimal_wav();
    for (i, sample) in wav[44..].as_chunks_mut::<2>().0.iter_mut().enumerate() {
        let v = (i as f64 / 10.0).sin() * loud * f64::from(i16::MAX);
        *sample = (v as i16).to_le_bytes();
    }
    wav
}

#[test]
fn a_scan_leaves_them_open_and_they_are_made_after_it() {
    let dir = tempfile::tempdir().unwrap();
    let conn = library(dir.path(), &["a.wav", "b.wav"]);
    assert_eq!(waveforms(&conn), [None, None]);

    assert_eq!(make_all(&conn).unwrap(), 2);
    for stored in waveforms(&conn) {
        let bars: Vec<f64> = serde_json::from_str(&stored.unwrap()).unwrap();
        assert_eq!(bars.len(), BINS);
    }
    assert_eq!(make_all(&conn).unwrap(), 0, "each is made once");
}

#[test]
fn a_file_without_sound_is_looked_at_once_and_an_absent_one_again() {
    let dir = tempfile::tempdir().unwrap();
    let conn = library(dir.path(), &["a.wav", "b.wav"]);
    // the words were read, the sound cannot be
    std::fs::write(dir.path().join("a.wav"), b"RIFF").unwrap();
    let away = dir.path().join("b.elsewhere");
    std::fs::rename(dir.path().join("b.wav"), &away).unwrap();

    assert_eq!(make_all(&conn).unwrap(), 1);
    assert_eq!(waveforms(&conn), [Some("[]".into()), None]);

    std::fs::rename(&away, dir.path().join("b.wav")).unwrap();
    assert_eq!(make_all(&conn).unwrap(), 1);
    assert!(waveforms(&conn)[1].as_ref().unwrap().len() > BINS);
}

#[test]
fn a_changed_file_gets_a_new_one_and_never_that_of_the_old() {
    let dir = tempfile::tempdir().unwrap();
    let conn = library(dir.path(), &["a.wav"]);
    let file = dir.path().join("a.wav");
    let id: i64 = conn.query_row("SELECT id FROM songs", [], |r| r.get(0)).unwrap();
    let before = waiting(&conn, id).unwrap().unwrap();
    let old = make(&file).unwrap();

    std::fs::write(&file, tone(0.5)).unwrap();
    let later = std::time::SystemTime::now() + Duration::from_secs(60);
    std::fs::File::options().write(true).open(&file).unwrap().set_modified(later).unwrap();
    import_scanned_songs(&conn, dir.path().to_str().unwrap(), None, None, None).unwrap();
    store(&conn, &before, &old).unwrap();
    assert_eq!(waveforms(&conn), [None], "made from the file of before");

    make_all(&conn).unwrap();
    let stored = waveforms(&conn).remove(0).unwrap();
    let bars: Vec<f64> = serde_json::from_str(&stored).unwrap();
    assert!((bars[500] - 0.5).abs() < 0.01, "{}", bars[500]);

    // and once more: the scan empties what is stored
    std::fs::File::options().write(true).open(&file).unwrap().set_modified(later + Duration::from_secs(60)).unwrap();
    import_scanned_songs(&conn, dir.path().to_str().unwrap(), None, None, None).unwrap();
    assert_eq!(waveforms(&conn), [None]);
}

#[test]
fn songs_of_a_server_are_left_alone() {
    let dir = tempfile::tempdir().unwrap();
    let conn = library(dir.path(), &["a.wav", "b.wav"]);
    conn.execute("UPDATE songs SET source = 'server:1' WHERE title = 'a'", []).unwrap();
    conn.execute("UPDATE songs SET missing_since = 'now' WHERE title = 'b'", []).unwrap();
    assert_eq!(make_all(&conn).unwrap(), 0);
}

#[test]
fn the_thread_waits_for_a_scan_and_begins_when_it_ends() {
    let dir = tempfile::tempdir().unwrap();
    let music = dir.path().join("music");
    std::fs::create_dir(&music).unwrap();
    std::fs::write(music.join("a.wav"), create_minimal_wav()).unwrap();
    let db = dir.path().join("aurora.db");
    let conn = crate::db::open_and_migrate(&db).unwrap();
    let made = || conn.query_row("SELECT COUNT(waveform_peaks) FROM songs", [], |r| r.get::<_, i64>(0)).unwrap();

    let other_scan = Scanning::begin();
    start(db);
    import_scanned_songs(&conn, music.to_str().unwrap(), None, None, None).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(made(), 0, "a scan is still running");
    drop(other_scan);

    let begun = std::time::Instant::now();
    while made() == 0 {
        // well before AFTER_START; other tests' scans hold it up as well
        assert!(begun.elapsed() < Duration::from_secs(15), "nothing was made");
        std::thread::sleep(Duration::from_millis(20));
    }
}
