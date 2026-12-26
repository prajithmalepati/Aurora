//! What a recording is known by anywhere: its ISRC and MusicBrainz' id, in the one form they are kept in.

/// `us-abc-12-34567` is `USABC1234567`. The first code of several; None for what is none.
pub fn isrc(text: &str) -> Option<String> {
    text.split([';', ',', '/', '\0']).find_map(|part| {
        let code: String = part.chars().filter(|c| *c != '-' && !c.is_whitespace()).collect::<String>().to_ascii_uppercase();
        let code = code.strip_prefix("ISRC").filter(|rest| rest.len() == 12).unwrap_or(&code);
        let b = code.as_bytes();
        let fits = b.len() == 12
            && b[..2].iter().all(u8::is_ascii_uppercase)
            && b[2..5].iter().all(u8::is_ascii_alphanumeric)
            && b[5..].iter().all(u8::is_ascii_digit);
        fits.then(|| code.to_string())
    })
}

/// A recording's id, also from its address.
pub fn mbid(text: &str) -> Option<String> {
    let id = text.trim().trim_end_matches('/').rsplit('/').next()?.to_ascii_lowercase();
    let fits = id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| if matches!(i, 8 | 13 | 18 | 23) { b == b'-' } else { b.is_ascii_hexdigit() });
    fits.then_some(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_isrc_has_one_form() {
        for text in ["USABC1234567", "us-abc-12-34567", " ISRC US ABC 12 34567 ", "bad; USABC1234567"] {
            assert_eq!(isrc(text).as_deref(), Some("USABC1234567"), "{text}");
        }
        for text in ["", "USABC123456", "12ABC1234567", "USABC12345678", "ÜSABC123456"] {
            assert_eq!(isrc(text), None, "{text}");
        }
    }

    #[test]
    fn a_recording_id_has_one_form() {
        let id = "0a1b2c3d-0000-4000-8000-00000000000f";
        assert_eq!(mbid(&id.to_uppercase()).as_deref(), Some(id));
        assert_eq!(mbid(&format!("https://musicbrainz.org/recording/{id}")).as_deref(), Some(id));
        assert_eq!(mbid("0a1b2c3d00004000800000000000000f"), None);
        assert_eq!(mbid(""), None);
    }
}
