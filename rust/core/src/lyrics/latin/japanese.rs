//! Japanese: a dictionary (IPADIC) splits the line and says how each word is read.

use std::sync::OnceLock;

use lindera::dictionary::load_dictionary;
use lindera::mode::Mode;
use lindera::segmenter::Segmenter;

use super::mark;

/// Unpacked the first time a Japanese song asks.
fn segmenter() -> Option<&'static Segmenter> {
    static SEGMENTER: OnceLock<Option<Segmenter>> = OnceLock::new();
    SEGMENTER
        .get_or_init(|| {
            let dictionary = load_dictionary("embedded://ipadic").ok()?;
            Some(Segmenter::new(Mode::Normal, dictionary, None))
        })
        .as_ref()
}

/// IPADIC reads "one person" and "two persons" as number and counter.
fn persons(line: &str) -> String {
    let mut out = String::new();
    let mut rest = line;
    while let Some(at) = rest.find("人") {
        let (before, after) = rest.split_at(at);
        let after = &after['人'.len_utf8()..];
        let mut back = before.chars().rev();
        let word = match back.next() {
            Some('一') => Some("ひとり"),
            Some('二') => Some("ふたり"),
            _ => None,
        };
        // in 十二人 the 人 counts, and 一人前 is a word of its own
        let number = back.next().is_some_and(|c| c.is_ascii_digit() || "一二三四五六七八九十百千万".contains(c));
        match word.filter(|_| !after.starts_with('前')) {
            Some(_) if number => {
                out.push_str(before);
                out.push_str("ニン");
            }
            Some(word) => {
                out.push_str(&before[..before.len() - '一'.len_utf8()]);
                out.push_str(word);
            }
            None => {
                out.push_str(before);
                out.push('人');
            }
        }
        rest = after;
    }
    out + rest
}

pub(crate) fn read(line: &str) -> Option<String> {
    let mut words: Vec<String> = Vec::new();
    // the last word is a verb or adjective: what is added to it is written onto it
    let mut verbal = false;
    let mut open = false;
    for mut token in segmenter()?.segment(persons(line).into()).ok()? {
        let surface = token.surface.to_string();
        if surface.trim().is_empty() {
            (verbal, open) = (false, false);
            continue;
        }
        let details = token.details();
        let get = |i: usize| details.get(i).copied().unwrap_or("*");
        let (class, kind, form) = (get(0), get(1), get(4));
        // "desu" and "da" are words of their own, the other endings are not
        let copula = matches!(form, "特殊・デス" | "特殊・ダ");
        let (reading, sound) = (get(7), get(8));
        // particles are said unlike they are written
        let kana = match surface.as_str() {
            "は" | "へ" if class == "助詞" => sound.to_string(),
            "を" => "オ".into(),
            _ if reading == "*" => katakana(&surface),
            _ if reading.ends_with('ハ') && sound.ends_with('ワ') => sound.to_string(),
            _ => reading.to_string(),
        };
        let opens = kind == "括弧開";
        let glue = open
            || (!opens && (class == "記号" || surface.chars().all(|c| c.is_ascii_punctuation())))
            || kind == "接尾"
            || (kind == "接続助詞" && verbal)
            || (class == "助動詞" && verbal && !copula)
            || words.last().is_some_and(|w| w.ends_with('ッ'));
        verbal = matches!(class, "動詞" | "形容詞" | "助動詞");
        open = opens;
        match words.last_mut() {
            Some(last) if glue => last.push_str(&kana),
            _ => words.push(kana),
        }
    }
    Some(words.iter().map(|w| romaji(w)).collect::<Vec<_>>().join(" "))
}

fn katakana(s: &str) -> String {
    s.chars()
        .map(|c| if ('ぁ'..='ゖ').contains(&c) { char::from_u32(c as u32 + 0x60).unwrap_or(c) } else { c })
        .collect()
}

const KANA: &str = "アa イi ウu エe オo カka キki クku ケke コko ガga ギgi グgu ゲge ゴgo サsa シshi スsu セse ソso ザza ジji ズzu ゼze ゾzo タta チchi ツtsu テte トto ダda ヂji ヅzu デde ドdo ナna ニni ヌnu ネne ノno ハha ヒhi フfu ヘhe ホho バba ビbi ブbu ベbe ボbo パpa ピpi プpu ペpe ポpo マma ミmi ムmu メme モmo ヤya ユyu ヨyo ラra リri ルru レre ロro ワwa ヰi ヱe ヲo ンn ヴvu ァa ィi ゥu ェe ォo ャya ュyu ョyo ヮwa ヵka ヶke";

/// Kana as it is typed: long vowels as written ("toukyou"), a bar repeats the vowel.
fn romaji(kana: &str) -> String {
    let mut out = String::new();
    let mut double = false;
    for c in kana.chars() {
        if c == 'ッ' {
            double = true;
            continue;
        }
        if c == 'ー' {
            if let Some(vowel) = out.chars().last().filter(|v| "aiueo".contains(*v)) {
                out.push(vowel);
            }
            continue;
        }
        let Some(sound) = KANA.split(' ').find_map(|pair| pair.strip_prefix(c)) else {
            out.push(mark(c));
            continue;
        };
        // a small kana changes the sound before it: キャ kya, シャ sha, ファ fa, ティ ti
        let glide = matches!(c, 'ャ' | 'ュ' | 'ョ');
        let small = glide || matches!(c, 'ァ' | 'ィ' | 'ェ' | 'ォ');
        let ends = |ends: &[&str]| small && ends.iter().any(|e| out.ends_with(e));
        if ends(&["shi", "chi", "ji"]) {
            out.pop();
            out.push_str(if glide { &sound[1..] } else { sound });
        } else if ends(&["fu", "vu", "te", "de", "tsu"]) || (glide && out.ends_with('i')) {
            out.pop();
            out.push_str(sound);
        } else if small && !glide && out.ends_with('u') {
            out.pop();
            out.push('w');
            out.push_str(sound);
        } else {
            if std::mem::take(&mut double) {
                out.push_str(if sound.starts_with("ch") { "t" } else { &sound[..1] });
            }
            out.push_str(sound);
        }
    }
    out
}
