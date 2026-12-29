//! Korean in the Revised Romanization, with the changes of sound between syllables.

/// Initial consonants, in the order of the syllable block.
const ONSETS: [&str; 19] = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"];
const VOWELS: [&str; 21] = [
    "a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i",
];
/// For each final: how it sounds at an end, and what stays and what moves on before a vowel.
const FINALS: [(&str, &str, &str); 28] = [
    ("", "", ""), ("k", "", "g"), ("k", "", "kk"), ("k", "k", "s"), ("n", "", "n"), ("n", "n", "j"), ("n", "", "n"),
    ("t", "", "d"), ("l", "", "r"), ("k", "l", "g"), ("m", "l", "m"), ("l", "l", "b"), ("l", "l", "s"), ("l", "l", "t"),
    ("p", "l", "p"), ("l", "", "r"), ("m", "", "m"), ("p", "", "b"), ("p", "p", "s"), ("t", "", "s"), ("t", "", "ss"),
    ("ng", "ng", ""), ("t", "", "j"), ("t", "", "ch"), ("k", "", "k"), ("t", "", "t"), ("p", "", "p"), ("t", "", ""),
];

/// What is heard where one syllable's final meets the next one's initial.
fn meet(last: usize, onset: usize, vowel: usize) -> (&'static str, &'static str) {
    let (coda, stays, moves) = FINALS[last];
    let next = ONSETS[onset];
    // ㅎ in the final: ㅎ, ㄶ, ㅀ
    let breathed = matches!(last, 6 | 15 | 27);
    match next {
        "" if moves == "d" && vowel == 20 => (stays, "j"),
        "" if last == 25 && vowel == 20 => (stays, "ch"),
        "" => (stays, moves),
        "g" | "d" | "j" if breathed => (if last == 27 { "" } else { coda }, match next { "g" => "k", "d" => "t", _ => "ch" }),
        "h" => match moves {
            "g" => (stays, "k"),
            "d" => (stays, "t"),
            "b" => (stays, "p"),
            "j" => (stays, "ch"),
            _ => (coda, next),
        },
        "n" | "m" => match coda {
            "k" => ("ng", next),
            "t" => ("n", next),
            "p" => ("m", next),
            "l" if next == "n" => ("l", "l"),
            _ => (coda, next),
        },
        "r" => match coda {
            "n" | "l" => ("l", "l"),
            "m" | "ng" => (coda, "n"),
            "k" => ("ng", "n"),
            "p" => ("m", "n"),
            _ => (coda, next),
        },
        _ => (coda, next),
    }
}

pub(crate) fn read(line: &str) -> String {
    let mut out = String::new();
    // the final of the syllable before, not yet written
    let mut last: Option<usize> = None;
    for c in line.chars() {
        if !super::is_hangul(c) {
            if let Some(last) = last.take() {
                out.push_str(FINALS[last].0);
            }
            out.push(c);
            continue;
        }
        let at = c as usize - 0xac00;
        let (onset, vowel) = (at / 588, at % 588 / 28);
        match last {
            Some(last) => {
                let (coda, onset) = meet(last, onset, vowel);
                out.push_str(coda);
                out.push_str(onset);
            }
            None => out.push_str(ONSETS[onset]),
        }
        out.push_str(VOWELS[vowel]);
        last = Some(at % 28);
    }
    if let Some(last) = last {
        out.push_str(FINALS[last].0);
    }
    out
}
