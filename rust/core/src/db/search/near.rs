//! Words that are written nearly as they were typed.

use std::collections::HashMap;

use super::{Entry, fold};
use crate::lyrics::latin::latin_lines;

/// How a word sounds, roughly: the many ways to write an Indian word in Latin letters are one, and so are doubled letters.
/// "Vachinde" and "Vacchindhe", "Priyathama" and "Priyatama".
fn sound(word: &str) -> String {
    let mut out = String::with_capacity(word.len());
    let mut letters = word.chars().peekable();
    while let Some(c) = letters.next() {
        let next = letters.peek().copied();
        let said = match (c, next) {
            ('c', Some('c' | 'h')) => {
                while letters.next_if(|c| matches!(c, 'c' | 'h')).is_some() {}
                'c'
            }
            ('c', Some('e' | 'i' | 'y')) => 's',
            ('c' | 'q', _) => 'k',
            ('p', Some('h')) => {
                letters.next();
                'f'
            }
            ('t' | 'd' | 'b' | 'k' | 'g' | 'j' | 's', Some('h')) => {
                letters.next();
                c
            }
            ('w', _) => 'v',
            ('z', _) => 'j',
            ('e', Some('e')) => 'i',
            ('o', Some('o')) => 'u',
            _ => c,
        };
        if !out.ends_with(said) {
            out.push(said);
        }
        // the second of "ee" and "oo" was heard with the first
        if matches!((c, next), ('e', Some('e')) | ('o', Some('o'))) {
            letters.next();
        }
    }
    out
}

/// How many letters are to be changed, added, left out or swapped so that `word` begins with `typed`.
/// Up to `most`, above which it does not matter.
fn mistakes(typed: &[char], word: &[char], most: usize) -> Option<usize> {
    if word.len() + most < typed.len() {
        return None;
    }
    // more of the word than that cannot be meant
    let word = &word[..word.len().min(typed.len() + most)];
    let mut before_last: Vec<usize> = Vec::new();
    let mut last: Vec<usize> = (0..=word.len()).collect();
    for (i, t) in typed.iter().enumerate() {
        let mut row = vec![i + 1];
        for (j, w) in word.iter().enumerate() {
            let mut cost = (last[j] + usize::from(t != w)).min(last[j + 1] + 1).min(row[j] + 1);
            if i > 0 && j > 0 && *t == word[j - 1] && typed[i - 1] == *w {
                cost = cost.min(before_last[j - 1] + 1);
            }
            row.push(cost);
        }
        if row.iter().all(|cost| *cost > most) {
            return None;
        }
        before_last = std::mem::replace(&mut last, row);
    }
    last.into_iter().min().filter(|cost| *cost <= most)
}

struct Word {
    sound: String,
    letters: Vec<char>,
}

impl Word {
    fn new(word: &str) -> Word {
        Word { sound: sound(word), letters: word.chars().collect() }
    }

    /// How far `other` is from this one, which was typed and may be half a word.
    fn to(&self, other: &Word) -> Option<u32> {
        if other.letters.starts_with(&self.letters) {
            return Some(0);
        }
        if other.sound == self.sound || self.sound.chars().count() > 2 && other.sound.starts_with(&self.sound) {
            return Some(1);
        }
        let most = match self.letters.len() {
            ..4 => return None,
            4..8 => 1,
            _ => 2,
        };
        // the first letter is the one people get right
        if self.sound.chars().next() != other.sound.chars().next() {
            return None;
        }
        // a short word inside a much longer one is another word
        let wrong = mistakes(&self.letters, &other.letters, most)?;
        u32::try_from(wrong).ok().map(|wrong| wrong + 1)
    }
}

/// In Latin letters, as it sounds, where it is written in others.
fn latin(text: &str) -> Option<String> {
    if text.chars().all(|c| c.is_ascii() || c.is_ascii_punctuation() || ('\u{80}'..='\u{24f}').contains(&c)) {
        return None;
    }
    latin_lines(&[text]).pop()?.map(|read| fold(&read))
}

/// The songs nearest to what was typed, the nearest first.
pub(super) fn find(all: &[Entry], typed: &[&str]) -> Vec<i64> {
    let typed: Vec<Word> = typed.iter().map(|word| Word::new(latin(word).as_deref().unwrap_or(word))).collect();
    // how far each word of the library is from each that was typed: most are in many songs
    let mut known: HashMap<String, Vec<Option<u32>>> = HashMap::new();
    let mut found = Vec::new();
    for entry in all {
        // a word of the title counts a little more than one of the artist or the album
        let mut best: Vec<Option<u32>> = vec![None; typed.len()];
        for (text, off) in [(&entry.title, 0), (&entry.artists, 1), (&entry.album, 2)] {
            let read = latin(text);
            for word in read.as_deref().unwrap_or(text).split(' ').filter(|word| !word.is_empty()) {
                let far = match known.get(word) {
                    Some(far) => far,
                    None => {
                        let other = Word::new(word);
                        known.entry(word.to_string()).or_insert_with(|| typed.iter().map(|typed| typed.to(&other)).collect())
                    }
                };
                for (best, far) in best.iter_mut().zip(far) {
                    let far = far.map(|far| far * 10 + off);
                    *best = (*best).into_iter().chain(far).min();
                }
            }
        }
        // "butabomma" is Butta Bomma
        let run_together = sound(&entry.title.replace(' ', ""));
        for (best, typed) in best.iter_mut().zip(&typed) {
            if best.is_none() && typed.sound.chars().count() > 5 && run_together.contains(&typed.sound) {
                *best = Some(10);
            }
        }
        if let Some(far) = best.into_iter().sum::<Option<u32>>() {
            found.push((far, std::cmp::Reverse(entry.plays), entry.title.len(), &entry.title, entry.id));
        }
    }
    found.sort_unstable();
    // with songs one letter away, those two away were not meant
    let most = found.first().map_or(0, |(far, ..)| far / 10 * 10 + 10);
    found.into_iter().take_while(|(far, ..)| *far < most).map(|(.., id)| id).collect()
}

#[cfg(test)]
mod tests {
    use super::{mistakes, sound};

    #[test]
    fn ways_to_write_one_word() {
        for (one, other) in [
            ("samajavaragamana", "saamajavaragamanaa"),
            ("vachinde", "vacchindhe"),
            ("priyathama", "priyatama"),
            ("nuvvu", "nuvu"),
            ("neevalle", "nivale"),
            ("pushpa", "puspa"),
            ("krishna", "krisna"),
            ("waves", "vaves"),
        ] {
            assert_eq!(sound(one), sound(other), "{one} {other}");
        }
        assert_ne!(sound("moon"), sound("man"));
        assert_ne!(sound("cinema"), sound("kinema"));
    }

    #[test]
    fn mistakes_are_counted_up_to_the_end_of_what_was_typed() {
        let count = |typed: &str, word: &str| {
            mistakes(&typed.chars().collect::<Vec<_>>(), &word.chars().collect::<Vec<_>>(), 2)
        };
        assert_eq!(count("arjit", "arijit"), Some(1));
        assert_eq!(count("bohemain", "bohemian"), Some(1));
        assert_eq!(count("bohemain rap", "bohemian rhapsody"), Some(2));
        assert_eq!(count("metalica", "metallica"), Some(1));
        assert_eq!(count("lantern", "harbor"), None);
        assert_eq!(count("lantern", "la"), None);
    }
}
