use crate::AudioError;
use std::path::{Path, PathBuf};

/// Extensions the engine is willing to open, lowercase.
pub const ALLOWED_EXTENSIONS: &[&str] = &[
    "flac", "mp3", "ogg", "oga", "opus", "wav", "m4a", "mp4", "aac", "alac", "aif", "aiff", "wv",
];

/// Canonicalise `p` and make sure it is a regular file with an allowed audio
/// extension. A symlink is accepted when its target is a regular file.
pub fn validate_audio_path(p: &Path) -> Result<PathBuf, AudioError> {
    let canon = std::fs::canonicalize(p)
        .map_err(|e| AudioError::InvalidPath(format!("{}: {e}", p.display())))?;
    let meta = std::fs::metadata(&canon)
        .map_err(|e| AudioError::InvalidPath(format!("{}: {e}", canon.display())))?;
    if !meta.is_file() {
        return Err(AudioError::InvalidPath(format!(
            "{} is not a regular file",
            canon.display()
        )));
    }
    let ext = canon
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if !ALLOWED_EXTENSIONS.contains(&ext.as_str()) {
        return Err(AudioError::InvalidPath(format!(
            "extension '{ext}' is not an allowed audio type"
        )));
    }
    Ok(canon)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn touch(dir: &Path, name: &str) -> PathBuf {
        let p = dir.join(name);
        fs::write(&p, b"x").unwrap();
        p
    }

    #[test]
    fn accepts_regular_file() {
        let d = tempfile::tempdir().unwrap();
        let p = touch(d.path(), "a.flac");
        assert_eq!(
            validate_audio_path(&p).unwrap(),
            fs::canonicalize(&p).unwrap()
        );
    }

    #[test]
    fn rejects_missing_file() {
        let d = tempfile::tempdir().unwrap();
        assert!(matches!(
            validate_audio_path(&d.path().join("nope.flac")),
            Err(AudioError::InvalidPath(_))
        ));
    }

    #[test]
    fn rejects_directory_even_with_audio_extension() {
        let d = tempfile::tempdir().unwrap();
        let sub = d.path().join("dir.flac");
        fs::create_dir(&sub).unwrap();
        assert!(matches!(
            validate_audio_path(&sub),
            Err(AudioError::InvalidPath(_))
        ));
    }

    #[test]
    fn rejects_wrong_or_missing_extension() {
        let d = tempfile::tempdir().unwrap();
        for name in ["a.txt", "a", "a.flac.exe", "a.db"] {
            let p = touch(d.path(), name);
            assert!(
                matches!(validate_audio_path(&p), Err(AudioError::InvalidPath(_))),
                "{name}"
            );
        }
    }

    #[test]
    fn extension_is_case_insensitive() {
        let d = tempfile::tempdir().unwrap();
        let p = touch(d.path(), "LOUD.FLAC");
        assert!(validate_audio_path(&p).is_ok());
        let p = touch(d.path(), "Mixed.Mp3");
        assert!(validate_audio_path(&p).is_ok());
    }

    #[test]
    fn every_allowed_extension_passes() {
        let d = tempfile::tempdir().unwrap();
        for ext in ALLOWED_EXTENSIONS {
            let p = touch(d.path(), &format!("t.{ext}"));
            assert!(validate_audio_path(&p).is_ok(), "{ext}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn symlink_to_file_is_fine_and_resolves() {
        let d = tempfile::tempdir().unwrap();
        let target = touch(d.path(), "real.flac");
        let link = d.path().join("link.mp3");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        // extension is checked on the resolved target
        assert_eq!(
            validate_audio_path(&link).unwrap(),
            fs::canonicalize(&target).unwrap()
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlink_to_directory_is_rejected() {
        let d = tempfile::tempdir().unwrap();
        let sub = d.path().join("sub");
        fs::create_dir(&sub).unwrap();
        let link = d.path().join("link.flac");
        std::os::unix::fs::symlink(&sub, &link).unwrap();
        assert!(validate_audio_path(&link).is_err());
    }
}
