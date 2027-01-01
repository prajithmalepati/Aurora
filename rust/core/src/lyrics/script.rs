//! Which letters a song's words are in. A film is often sung in several languages to the same tunes, under the same names
//! and of the same length: then only the letters tell one version's words from another's.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Script {
    Devanagari,
    Bengali,
    Gurmukhi,
    Gujarati,
    Odia,
    Tamil,
    Telugu,
    Kannada,
    Malayalam,
    Sinhala,
    Thai,
    Cyrillic,
    Greek,
    Arabic,
    Hebrew,
    Korean,
    Japanese,
    Chinese,
}

use Script::*;

const LANGUAGES: [(&str, Script); 31] = [
    ("hindi", Devanagari), ("marathi", Devanagari), ("nepali", Devanagari), ("bhojpuri", Devanagari), ("bollywood", Devanagari),
    ("bengali", Bengali), ("bangla", Bengali), ("punjabi", Gurmukhi), ("gujarati", Gujarati), ("odia", Odia), ("tamil", Tamil),
    ("kollywood", Tamil), ("telugu", Telugu), ("tollywood", Telugu), ("kannada", Kannada), ("malayalam", Malayalam),
    ("sinhala", Sinhala), ("thai", Thai), ("russian", Cyrillic), ("ukrainian", Cyrillic), ("bulgarian", Cyrillic), ("greek", Greek),
    ("arabic", Arabic), ("persian", Arabic), ("urdu", Arabic), ("hebrew", Hebrew), ("korean", Korean), ("japanese", Japanese),
    ("chinese", Chinese), ("mandarin", Chinese), ("cantonese", Chinese),
];

fn of_letter(c: char) -> Option<Script> {
    Some(match c {
        '\u{900}'..='\u{97f}' => Devanagari,
        '\u{980}'..='\u{9ff}' => Bengali,
        '\u{a00}'..='\u{a7f}' => Gurmukhi,
        '\u{a80}'..='\u{aff}' => Gujarati,
        '\u{b00}'..='\u{b7f}' => Odia,
        '\u{b80}'..='\u{bff}' => Tamil,
        '\u{c00}'..='\u{c7f}' => Telugu,
        '\u{c80}'..='\u{cff}' => Kannada,
        '\u{d00}'..='\u{d7f}' => Malayalam,
        '\u{d80}'..='\u{dff}' => Sinhala,
        '\u{e00}'..='\u{e7f}' => Thai,
        '\u{370}'..='\u{3ff}' => Greek,
        '\u{400}'..='\u{52f}' => Cyrillic,
        '\u{590}'..='\u{5ff}' => Hebrew,
        '\u{600}'..='\u{6ff}' | '\u{750}'..='\u{77f}' => Arabic,
        '\u{3040}'..='\u{30ff}' => Japanese,
        '\u{1100}'..='\u{11ff}' | '\u{ac00}'..='\u{d7af}' => Korean,
        '\u{4e00}'..='\u{9fff}' => Chinese,
        _ => return None,
    })
}

impl Script {
    /// The language most songs in these letters are in, as a listener calls it.
    pub fn language(self) -> &'static str {
        LANGUAGES.iter().find(|(_, script)| *script == self).map_or("", |(name, _)| name)
    }
}

/// How many letters of `text` are in each script, the Latin ones apart.
fn count(text: &str) -> (Vec<(Script, usize)>, usize) {
    let mut counts: Vec<(Script, usize)> = Vec::new();
    let mut latin = 0;
    for c in text.chars().filter(|c| c.is_alphabetic()) {
        match of_letter(c) {
            Some(script) => match counts.iter_mut().find(|(s, _)| *s == script) {
                Some((_, n)) => *n += 1,
                None => counts.push((script, 1)),
            },
            None => latin += 1,
        }
    }
    // Japanese is written with Chinese letters in between
    if let Some(at) = counts.iter().position(|(s, _)| *s == Japanese)
        && let Some(han) = counts.iter().position(|(s, _)| *s == Chinese)
    {
        counts[at].1 += counts[han].1;
    }
    (counts, latin)
}

/// The letters most of `text` is in; `None` for Latin ones, in which every language is written somewhere.
pub fn of(text: &str) -> Option<Script> {
    let (counts, latin) = count(text);
    counts.into_iter().max_by_key(|(_, n)| *n).filter(|(_, n)| *n > latin).map(|(script, _)| script)
}

/// What one name says: the letters it is in, or the one language it speaks of.
fn said_by(name: &str) -> Option<Script> {
    let lower = name.to_lowercase();
    let mut spoken = lower.split(|c: char| !c.is_alphanumeric()).filter_map(|word| LANGUAGES.iter().find(|(l, _)| *l == word));
    of(name).or_else(|| {
        let (_, script) = spoken.next()?;
        spoken.all(|(_, other)| other == script).then_some(*script)
    })
}

/// The letters a song's words should be in: what its own names say, else the playlists it is in, if they agree.
pub fn expected<'a>(names: impl IntoIterator<Item = &'a str>, playlists: impl IntoIterator<Item = &'a str>) -> Option<Script> {
    if let Some(script) = names.into_iter().find_map(said_by) {
        return Some(script);
    }
    let mut said = playlists.into_iter().filter_map(said_by);
    let first = said.next()?;
    said.all(|other| other == first).then_some(first)
}

/// Whether words in `text` can be those of a song whose words should be in `wanted`. Songs mix languages, so any line in the
/// wanted letters is enough, and so is a text mostly in Latin ones.
pub fn fits(text: &str, wanted: Option<Script>) -> bool {
    let (Some(found), Some(wanted)) = (of(text), wanted) else { return true };
    match (found, wanted) {
        (Chinese, Japanese) => true,
        // a list of songs from Bollywood has Punjabi and Urdu ones too, and each is written in the others' letters
        (Devanagari | Gurmukhi | Arabic, Devanagari | Gurmukhi | Arabic) => true,
        _ => count(text).0.iter().any(|(script, n)| *script == wanted && *n >= SOME),
    }
}

/// As many letters as a short line has.
const SOME: usize = 8;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_letters_most_of_a_text_is_in() {
        assert_eq!(of("చూశా చూశా (yeah)"), Some(Telugu));
        assert_eq!(of("लटका दिखा दिया हमने"), Some(Devanagari));
        assert_eq!(of("Choosa choosa oka hrudayanne"), None);
        assert_eq!(of("夜に駆ける 沈むように溶けてゆくように"), Some(Japanese));
        assert_eq!(of("告白氣球"), Some(Chinese));
        assert_eq!(of("… 123"), None);
    }

    #[test]
    fn names_say_the_language_before_playlists_do() {
        assert_eq!(expected(["Adireti", "Bharateeyudu"], ["telugu"]), Some(Telugu));
        assert_eq!(expected(["Latka (Hindi)", "Hindustani"], ["telugu"]), Some(Devanagari));
        assert_eq!(expected(["నీలి మేఘం"], ["Road"]), Some(Telugu));
        assert_eq!(expected(["Adireti"], ["Telugu", "Tamil hits"]), None);
        assert_eq!(expected(["Adireti"], ["Telugu and Tamil"]), None);
        assert_eq!(expected(["Undertow"], ["Rock", "Anime"]), None);
    }

    #[test]
    fn latin_letters_fit_every_song() {
        assert!(fits("adireti dress", Some(Telugu)));
        assert!(!fits("लटका दिखा दिया हमने", Some(Telugu)));
        // a Telugu song with a verse in Hindi
        assert!(fits("लटका दिखा दिया हमने झटका लगा दिया तुमने\nచూశా చూశా చూశా ఒక హృదయాన్నే", Some(Telugu)));
        assert!(fits("लटका दिखा दिया हमने", None));
        assert!(fits("告白氣球", Some(Japanese)));
        assert!(fits("ਦਿਲ ਨੂੰ", Some(Devanagari)));
    }
}
