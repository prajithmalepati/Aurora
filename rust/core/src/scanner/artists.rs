//! Who a song is by. A tag names all of them in one text, or in several.

use regex::Regex;
use std::sync::LazyLock;

/// Who a file's tag names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Credit {
    /// As the file writes it; "Unknown Artist" if it names nobody.
    pub shown: String,
    /// One by one, guests included. "A & B" is one: nothing in a file tells a band from two people.
    pub each: Vec<String>,
    /// Those after "feat."
    pub guests: Option<Vec<String>>,
}

static GUESTS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?:\s+|^)(?:feat\.|ft\.)\s+").expect("a fixed pattern"));

/// Names with a divider of their own, and numbers: "10,000 Maniacs".
static WHOLE: LazyLock<Regex> = LazyLock::new(|| {
    let list = include_str!("../../../../frontend/src/lib/whole-names.json");
    let mut names: Vec<String> = serde_json::from_str(list).expect("a list of names");
    // of two that begin alike the longer one
    names.sort_by_key(|name| std::cmp::Reverse(name.len()));
    let names: Vec<String> = names.iter().map(|name| regex::escape(name)).collect();
    Regex::new(&format!(r"(?i)\b(?:{}|\d+,\d{{3}})\b", names.join("|"))).expect("a pattern of fixed names")
});

const DIVIDERS: [char; 5] = [';', '/', '\\', ',', '\0'];
/// What stands for a divider inside a whole name while the text is cut.
const KEPT: [char; 5] = ['\u{e000}', '\u{e001}', '\u{e002}', '\u{e003}', '\u{e004}'];

fn swap(text: &str, from: [char; 5], to: [char; 5]) -> String {
    text.chars().map(|c| from.iter().position(|f| *f == c).map_or(c, |at| to[at])).collect()
}

fn pieces(text: &str) -> Vec<String> {
    let names = text.split(DIVIDERS).map(|name| swap(name.trim(), KEPT, DIVIDERS));
    names.filter(|name| !name.is_empty()).collect()
}

/// `text`: what the file names as its artist, several of them with "; " between.
pub fn credit(text: &str) -> Credit {
    let text = WHOLE.replace_all(text.trim(), |name: &regex::Captures| swap(&name[0], DIVIDERS, KEPT));
    let guests = GUESTS.find(&text);
    let main = pieces(&text[..guests.map_or(text.len(), |at| at.start())]);
    let word = guests.map_or("", |at| at.as_str().trim());
    let guests = guests.map_or_else(Vec::new, |at| pieces(&text[at.end()..]));
    let shown = match (main.is_empty(), guests.is_empty()) {
        (true, true) => "Unknown Artist".to_string(),
        (false, true) => main.join(", "),
        (true, false) => guests.join(", "),
        (false, false) => format!("{} {word} {}", main.join(", "), guests.join(", ")),
    };
    let each = main.iter().chain(&guests).cloned().collect();
    Credit { shown, each, guests: (!main.is_empty() && !guests.is_empty()).then_some(guests) }
}

/// Every name cut at everything that may divide two: to compare credits that are written in different ways, never to
/// show. "Simon & Garfunkel" and "Simon, Garfunkel" are the same here.
pub fn cut(text: &str) -> Vec<String> {
    let text = GUESTS.replace(text.trim(), ";");
    let names = text.split(|c| c == '&' || DIVIDERS.contains(&c)).map(|name| name.trim().to_string());
    names.filter(|name| !name.is_empty()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_credit_is_shown_as_the_file_writes_it() {
        let cases: [(&str, &str, &[&str]); 15] = [
            ("Radiohead", "Radiohead", &["Radiohead"]),
            ("AC/DC", "AC/DC", &["AC/DC"]),
            ("Simon & Garfunkel", "Simon & Garfunkel", &["Simon & Garfunkel"]),
            ("Derek & The Dominos", "Derek & The Dominos", &["Derek & The Dominos"]),
            ("Earth, Wind & Fire", "Earth, Wind & Fire", &["Earth, Wind & Fire"]),
            ("Crosby, Stills, Nash & Young", "Crosby, Stills, Nash & Young", &["Crosby, Stills, Nash & Young"]),
            ("10,000 Maniacs", "10,000 Maniacs", &["10,000 Maniacs"]),
            ("Ava; tyler, the creator", "Ava, tyler, the creator", &["Ava", "tyler, the creator"]),
            ("Ava; Ben", "Ava, Ben", &["Ava", "Ben"]),
            ("Ava/Ben \\ Cleo", "Ava, Ben, Cleo", &["Ava", "Ben", "Cleo"]),
            ("Ava\0Ben", "Ava, Ben", &["Ava", "Ben"]),
            ("  Ava  ;;  Ben  ", "Ava, Ben", &["Ava", "Ben"]),
            ("feat. Ava", "Ava", &["Ava"]),
            ("   ", "Unknown Artist", &[]),
            (";;", "Unknown Artist", &[]),
        ];
        for (text, shown, each) in cases {
            let found = credit(text);
            assert_eq!((found.shown.as_str(), found.each, found.guests), (shown, each.iter().map(|n| n.to_string()).collect(), None), "{text:?}");
        }
    }

    #[test]
    fn guests_are_named_apart() {
        for (text, shown, guests) in [
            ("Ava feat. Ben", "Ava feat. Ben", vec!["Ben"]),
            ("Ava FT. Ben; AC/DC", "Ava FT. Ben, AC/DC", vec!["Ben", "AC/DC"]),
        ] {
            let found = credit(text);
            assert_eq!(found.shown, shown);
            assert_eq!(found.each[1..], guests);
            assert_eq!(found.guests.unwrap(), guests);
        }
    }

    #[test]
    fn names_are_compared_in_pieces() {
        for text in ["Ava & Ben", "Ava, Ben", "Ava feat. Ben", "Ava;Ben", " Ava / Ben"] {
            assert_eq!(cut(text), ["Ava", "Ben"], "{text:?}");
        }
        assert_eq!(cut("AC/DC"), cut("AC, DC"));
        assert!(cut(" ; ").is_empty());
    }
}
