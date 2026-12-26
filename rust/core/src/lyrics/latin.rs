//! A song's words in Latin letters, as they sound. Not a translation: all of it
//! happens here, from tables and a Japanese dictionary inside the program.
//!
//! Arabic, Hebrew, Persian and Urdu get nothing: their vowels are not written.

use pinyin::ToPinyin;

mod indic;
mod japanese;
mod korean;

fn is_kana(c: char) -> bool {
    matches!(c, 'ぁ'..='ゖ' | 'ァ'..='ヺ' | 'ｦ'..='ﾝ')
}

fn is_han(c: char) -> bool {
    matches!(c, '々' | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{20000}'..='\u{3ffff}')
}

fn is_hangul(c: char) -> bool {
    matches!(c, '가'..='힣')
}

/// Cyrillic, Greek, Armenian and Georgian: letter for letter is close to how they sound.
fn is_spelled(c: char) -> bool {
    matches!(c, '\u{370}'..='\u{3ff}' | '\u{400}'..='\u{52f}' | '\u{531}'..='\u{587}' | '\u{10a0}'..='\u{10ff}' | '\u{1c90}'..='\u{1cbf}' | '\u{1f00}'..='\u{1fff}')
}

fn is_readable(c: char) -> bool {
    is_kana(c) || is_han(c) || is_hangul(c) || is_spelled(c) || indic::is_indic(c)
}

/// A letter of a script nothing here can read.
fn is_unread(c: char) -> bool {
    c.is_alphabetic()
        && !is_readable(c)
        && !matches!(c, '\0'..='\u{24f}' | '\u{1e00}'..='\u{1eff}' | 'Ａ'..='ｚ' | 'ー')
}

/// The marks of Chinese and Japanese text as Latin text has them.
fn mark(c: char) -> char {
    match c {
        '。' => '.',
        '、' => ',',
        '「' | '『' => '“',
        '」' | '』' => '”',
        '　' | '・' => ' ',
        '！'..='～' => char::from_u32(c as u32 - 0xfee0).unwrap_or(c),
        _ => c,
    }
}

fn chinese(line: &str) -> String {
    let mut out = String::new();
    let mut after_han = false;
    for c in line.chars() {
        let syllable = c.to_pinyin();
        if (syllable.is_some() || (after_han && c.is_alphanumeric())) && !out.is_empty() && !out.ends_with([' ', '“', '(']) {
            out.push(' ');
        }
        after_han = syllable.is_some();
        match syllable {
            Some(s) => out.push_str(s.with_tone()),
            None => out.push(mark(c)),
        }
    }
    out
}

fn latin_line(line: &str, japanese: bool) -> Option<String> {
    if !line.chars().any(is_readable) || line.chars().any(is_unread) {
        return None;
    }
    let mut out = line.to_string();
    if line.chars().any(|c| is_kana(c) || is_han(c)) {
        out = if japanese { japanese::read(&out)? } else { chinese(&out) };
    }
    let out = indic::read(&korean::read(&out));
    let out = spelled(&out);
    // a word the dictionaries do not know would be left as it was
    (!out.chars().any(is_readable)).then(|| out.trim().to_string())
}

fn spelled(line: &str) -> String {
    let mut out = String::new();
    let mut before = ' ';
    for c in line.chars() {
        match c {
            'ъ' | 'ь' | 'Ъ' | 'Ь' => {}
            'ё' => out.push_str("yo"),
            'Ё' => out.push_str("Yo"),
            'е' | 'Е' if !before.is_alphabetic() || "аеёиоуыэюяъьАЕЁИОУЫЭЮЯ".contains(before) => {
                out.push_str(if c == 'е' { "ye" } else { "Ye" })
            }
            c if is_spelled(c) => out.push_str(any_ascii::any_ascii_char(c)),
            c => out.push(c),
        }
        before = c;
    }
    out
}

/// One answer per line of a song, or none. The whole song says which language
/// its characters are: kana anywhere makes it Japanese, else they are Chinese.
pub fn latin_lines<S: AsRef<str>>(lines: &[S]) -> Vec<Option<String>> {
    let japanese = lines.iter().any(|l| l.as_ref().chars().any(is_kana));
    lines.iter().map(|l| latin_line(l.as_ref(), japanese)).collect()
}

#[cfg(test)]
mod tests {
    use super::latin_lines;

    fn read(lines: &[&str]) -> Vec<String> {
        latin_lines(lines).into_iter().map(Option::unwrap_or_default).collect()
    }

    #[test]
    fn japanese_is_read_as_it_is_sung() {
        assert_eq!(
            read(&["私は駅へ行きます。", "本を読んでいる", "今日は一人で歩いていた", "東京でコーヒーを飲んだ"]),
            ["watashi wa eki e ikimasu.", "hon o yonde iru", "kyou wa hitori de aruite ita", "toukyou de koohii o nonda"],
        );
    }

    #[test]
    fn people_are_counted_as_they_are_said() {
        assert_eq!(read(&["二人で一人の夜", "十二人の"]), ["futari de hitori no yoru", "juu ni nin no"]);
    }

    #[test]
    fn kana_anywhere_makes_the_whole_song_japanese() {
        assert_eq!(read(&["東京", "ひとり"]), ["toukyou", "hitori"]);
    }

    #[test]
    fn chinese_is_pinyin_with_spaces() {
        assert_eq!(read(&["今天天气很好，我们走吧"]), ["jīn tiān tiān qì hěn hǎo, wǒ men zǒu ba"]);
    }

    #[test]
    fn korean_follows_how_it_is_said() {
        assert_eq!(
            read(&["반갑습니다", "한국어를 읽어요", "같이 좋아", "설날 종로", "옷 한 벌"]),
            ["bangapseumnida", "hangugeoreul ilgeoyo", "gachi joa", "seollal jongno", "ot han beol"],
        );
    }

    #[test]
    fn indian_scripts() {
        assert_eq!(read(&["నమస్కారం మీరు ఎలా ఉన్నారు"]), ["namaskaaram meeru ela unnaaru"]);
        assert_eq!(read(&["வணக்கம் நன்றி நீங்கள் எப்படி"]), ["vanakkam nandri neengal eppadi"]);
        assert_eq!(read(&["नमस्ते आप कैसे हैं", "लड़की कमल समझना करना"]), ["namaste aap kaise hain", "ladki kamal samajhna karna"]);
        assert_eq!(read(&["ನಮಸ್ಕಾರ", "നമസ്കാരം", "ਸਤ ਸ੍ਰੀ", "નમસ્તે", "আমার নাম"]), ["namaskaara", "namaskaaram", "sat sri", "namaste", "aamaar naam"]);
    }

    #[test]
    fn southern_dentals_are_th_and_dh() {
        assert_eq!(read(&["ఇది కొత్త పుస్తకం", "వచ్చి పెద్ద సంగీతం"]), ["idhi kottha pusthakam", "vacchi peddha sangeetham"]);
        assert_eq!(read(&["வந்தான் முத்து தமிழ்"]), ["vandhaan mutthu thamizh"]);
        assert_eq!(read(&["ಇದು ಹೊಸ ಪುಸ್ತಕ ಸಂತೋಷ"]), ["idhu hosa pusthaka santhosha"]);
        assert_eq!(read(&["ഇത് പുതിയ പുസ്തകം അച്ഛൻ"]), ["ith puthiya pusthakam acchan"]);
    }

    #[test]
    fn a_doubled_sound_repeats_its_first_letter() {
        assert_eq!(read(&["तुम अच्छा दिल बुद्ध मक्खन"]), ["tum accha dil buddh makkhan"]);
    }

    #[test]
    fn other_alphabets() {
        assert_eq!(read(&["Добрый вечер, объясни мне"]), ["Dobryy vecher, obyasni mne"]);
        assert_eq!(read(&["Ёлка поёт"]), ["Yolka poyot"]);
        assert_eq!(read(&["Καλημέρα"]), ["Kalimera"]);
    }

    #[test]
    fn a_line_in_latin_letters_or_without_vowels_gets_none() {
        assert_eq!(
            latin_lines(&["Hello there, café", "", "♪", "مرحبا", "שלום", "ไทย", "Привет"]),
            [None, None, None, None, None, None, Some("Privet".into())],
        );
    }

    #[test]
    fn latin_words_inside_a_line_stay() {
        assert_eq!(read(&["Привет, my friend", "これは Aurora です"]), ["Privet, my friend", "kore wa Aurora desu"]);
    }
}
