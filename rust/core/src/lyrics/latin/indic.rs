//! The scripts of India from Devanagari to Malayalam. Unicode lays them out
//! alike, so one table by the place within a script's block reads all nine.

const DEVANAGARI: u32 = 0x900;
const BENGALI: u32 = 0x980;
const GURMUKHI: u32 = 0xa00;
const GUJARATI: u32 = 0xa80;
const TAMIL: u32 = 0xb80;
const TELUGU: u32 = 0xc00;

pub(crate) fn is_indic(c: char) -> bool {
    // the two full stops (danda) stand in Devanagari and serve them all
    matches!(c, '\u{900}'..='\u{d7f}')
}

const VOWELS: &str = "a aa i ee u oo ri li e e e ai o o o au"; // from 0x05
const CONSONANTS: &str = "k kh g gh ng ch chh j jh ny t th d dh n t th d dh n n p ph b bh m y r r l l zh v sh sh s h"; // from 0x15
const SIGNS: &str = "aa i ee u oo ri ri e e e ai o o o au"; // from 0x3e
const DOTTED: &str = "q kh gh z d dh f y"; // from 0x58

fn pick(table: &'static str, at: u32, from: u32) -> Option<&'static str> {
    table.split(' ').nth(at.checked_sub(from)? as usize)
}

/// A consonant with its vowel, or a vowel alone.
struct Unit {
    onset: &'static str,
    /// Where the consonant stands in the block, 0 for a vowel alone.
    at: u32,
    /// None when nothing is said after the consonant.
    vowel: Option<&'static str>,
    /// The vowel is not written: every consonant has an "a" of its own.
    unwritten: bool,
    nasal: bool,
    doubled: bool,
    tail: &'static str,
}

fn unit(onset: &'static str, at: u32, vowel: &'static str) -> Unit {
    Unit { onset, at, vowel: Some(vowel), unwritten: at != 0, nasal: false, doubled: false, tail: "" }
}

fn units(word: &[char], block: u32) -> Vec<Unit> {
    let mut units: Vec<Unit> = Vec::new();
    let mut double = false;
    for &c in word {
        let at = c as u32 - block;
        if let Some(consonant) = pick(CONSONANTS, at, 0x15).filter(|_| at <= 0x39) {
            let consonant = if block == BENGALI && at == 0x2f { "j" } else { consonant };
            units.push(Unit { doubled: std::mem::take(&mut double), ..unit(consonant, at, "a") });
        } else if let Some(vowel) = pick(VOWELS, at, 0x05).filter(|_| at <= 0x14) {
            units.push(unit("", 0, vowel));
        } else if let Some(dotted) = pick(DOTTED, at, 0x58).filter(|_| at <= 0x5f) {
            units.push(unit(dotted, at, "a"));
        } else if block == GURMUKHI && at == 0x71 {
            double = true;
        } else if block == BENGALI && at == 0x4e {
            units.push(Unit { vowel: None, ..unit("t", at, "a") });
        } else if block == BENGALI && (at == 0x70 || at == 0x71) {
            units.push(unit(if at == 0x70 { "r" } else { "w" }, at, "a"));
        } else if at >= 0x7a && block == 0xd00 {
            // Malayalam's consonants without a vowel
            if let Some(end) = pick("n n r l l k", at, 0x7a) {
                units.push(Unit { vowel: None, ..unit(end, at, "a") });
            }
        } else if let Some(last) = units.last_mut() {
            if let Some(vowel) = pick(SIGNS, at, 0x3e).filter(|_| at <= 0x4c) {
                (last.vowel, last.unwritten) = (Some(vowel), false);
            } else if at == 0x4d {
                (last.vowel, last.unwritten) = (None, false);
            } else if at == 0x57 {
                (last.vowel, last.unwritten) = (Some("au"), false);
            } else if at == 0x3c {
                last.onset = match last.onset {
                    "k" => "q",
                    "j" => "z",
                    "ph" => "f",
                    other => other,
                };
            } else if at == 0x02 || at == 0x01 || (block == GURMUKHI && at == 0x70) {
                last.nasal = true;
            } else if at == 0x03 {
                last.tail = "h";
            }
        }
    }
    units
}

/// Hindi and its neighbours leave out many of the unwritten vowels: करना is "karna".
fn drop_unsaid(units: &mut [Unit], block: u32) {
    let count = units.len();
    if count < 2 || !matches!(block, DEVANAGARI | BENGALI | GURMUKHI | GUJARATI) {
        return;
    }
    let silent = |u: &Unit| u.unwritten && !u.nasal && u.tail.is_empty();
    let end = &units[count - 1];
    // मित्र is "mitra": some clusters cannot end a word bare
    if silent(end) && !(units[count - 2].vowel.is_none() && matches!(end.onset, "y" | "r" | "v")) {
        units[count - 1].vowel = None;
    }
    if block == BENGALI {
        return;
    }
    for i in (1..count - 1).rev() {
        if silent(&units[i]) && units[i - 1].vowel.is_some() && !units[i + 1].onset.is_empty() && units[i + 1].vowel.is_some() {
            units[i].vowel = None;
        }
    }
}

/// Tamil writes one letter for a hard and a soft sound: which one is said
/// follows from what stands around it.
fn tamil(units: &[Unit], i: usize) -> Option<&'static str> {
    let unit = &units[i];
    let before = i.checked_sub(1).map(|j| &units[j]);
    let same = |other: Option<&Unit>| other.is_some_and(|o| o.at == unit.at);
    let doubled = before.is_some_and(|b| b.vowel.is_none() && b.at == unit.at);
    let doubles = unit.vowel.is_none() && same(units.get(i + 1));
    let nasal = before.is_some_and(|b| b.vowel.is_none() && matches!(b.onset, "ng" | "ny" | "n" | "m"));
    let soft = !doubled && !doubles && before.is_some_and(|b| b.vowel.is_some() || nasal || matches!(b.onset, "r" | "l" | "zh"));
    Some(match unit.at {
        0x15 if soft => "g",
        0x1a if doubles => "c",
        0x1a if doubled => "ch",
        0x1a if nasal => "j",
        0x1a => "s",
        0x1f if soft => "d",
        0x24 if soft => "dh",
        0x2a if soft => "b",
        // ற்ற "tr", ன்ற "ndr"
        0x31 if doubles => "t",
        0x31 if before.is_some_and(|b| b.vowel.is_none() && b.at == 0x29) => "dr",
        _ => return None,
    })
}

/// The consonant as it is typed by those who sing along.
fn sound(units: &[Unit], i: usize, block: u32) -> &'static str {
    let unit = &units[i];
    // the four southern languages write their dentals "th" and "dh", which keeps them apart from "t" and "d"
    let written = match unit.at {
        0x24 if block >= TAMIL => "th",
        0x26 if block >= TAMIL => "dh",
        _ => unit.onset,
    };
    if block == TAMIL {
        tamil(units, i).unwrap_or(written)
    } else {
        written
    }
}

/// "cch", "tth", "ddh": a doubled sound of two letters repeats only its first.
fn doubles(first: &str, second: &str) -> bool {
    first.len() > 1 && second.starts_with(first)
}

fn word(chars: &[char]) -> String {
    let block = chars[0] as u32 & !0x7f;
    let mut units = units(chars, block);
    drop_unsaid(&mut units, block);
    let mut out = String::new();
    for i in 0..units.len() {
        let unit = &units[i];
        let next = units.get(i + 1);
        let mut onset = sound(&units, i, block);
        let held = i.checked_sub(1).filter(|&j| units[j].vowel.is_none()).map(|j| sound(&units, j, block));
        // च्छ is "cch"
        if onset == "chh" && (unit.doubled || held == Some("ch")) {
            onset = "ch";
        }
        // ங்க and ஞ்ச are one nasal: "nga" is not said "ngga"
        if unit.vowel.is_none() && next.is_some_and(|n| matches!((onset, n.at), ("ng", 0x15..=0x18) | ("ny", 0x1a..=0x1d))) {
            onset = "n";
        }
        if unit.vowel.is_none() && next.is_some_and(|_| doubles(onset, sound(&units, i + 1, block))) {
            onset = &onset[..1];
        }
        if unit.doubled {
            out.push_str(&onset[..onset.len().min(1)]);
        }
        out.push_str(onset);
        if let Some(vowel) = unit.vowel {
            // a long vowel at the end of a word is typed short
            out.push_str(match vowel {
                "aa" if next.is_none() && !unit.nasal => "a",
                "ee" if next.is_none() && !unit.nasal => "i",
                "oo" if next.is_none() && !unit.nasal => "u",
                _ => vowel,
            });
        }
        if unit.nasal {
            let lips = next.is_some_and(|n| n.onset.starts_with(['p', 'b', 'm']));
            // Telugu, Kannada and Malayalam end on "m": నమస్కారం
            out.push(if lips || (next.is_none() && block >= TELUGU) { 'm' } else { 'n' });
        }
        out.push_str(unit.tail);
    }
    out
}

pub(crate) fn read(line: &str) -> String {
    let mut out = String::new();
    let mut held: Vec<char> = Vec::new();
    // a space ends the last word
    for c in line.chars().chain([' ']) {
        let at = c as u32 & 0x7f;
        let stop = matches!(c, '\u{964}' | '\u{965}');
        let digit = is_indic(c) && (0x66..=0x6f).contains(&at);
        if is_indic(c) && !stop && !digit {
            held.push(c);
            continue;
        }
        if !held.is_empty() {
            out.push_str(&word(&held));
            held.clear();
        }
        out.push(match c {
            _ if stop => '.',
            _ if digit => char::from_digit(at - 0x66, 10).unwrap_or(c),
            _ => c,
        });
    }
    out.pop();
    out
}
