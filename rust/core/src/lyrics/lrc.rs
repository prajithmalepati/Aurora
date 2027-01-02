//! LRC parsing: a pure function from text to synced lines or plain text.

use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncedLine {
    pub t_ms: i64,
    pub line: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ParsedLrc {
    /// Timed lines sorted by time. Empty when the text had no timestamps.
    pub synced: Vec<SyncedLine>,
    /// Untimed text, only set when there are no timed lines.
    pub plain: Option<String>,
}

fn stamp_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\[(\d+):(\d{1,2})(?:[.:](\d{1,3}))?\]").expect("a fixed pattern"))
}

fn offset_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$").expect("a fixed pattern"))
}

fn meta_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\s*\[[A-Za-z#]+:[^\]]*\]\s*$").expect("a fixed pattern"))
}

fn word_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"<\d+:\d{1,2}(?:[.:]\d{1,3})?>").expect("a fixed pattern"))
}

fn fraction_ms(frac: &str) -> i64 {
    // "5" = tenths, "50" = hundredths, "500" = milliseconds.
    let n: i64 = frac.parse().unwrap_or(0);
    match frac.len() {
        1 => n * 100,
        2 => n * 10,
        _ => n,
    }
}

/// Parse LRC text. A positive `[offset:N]` makes lyrics appear N ms earlier
/// (the common convention), so it is subtracted from every timestamp.
pub fn parse_lrc(text: &str) -> ParsedLrc {
    let text = text.trim_start_matches('\u{feff}');
    let mut offset: i64 = 0;
    let mut synced: Vec<SyncedLine> = Vec::new();
    let mut untimed: Vec<&str> = Vec::new();

    for raw in text.lines() {
        let line = raw.trim_end();
        if let Some(c) = offset_re().captures(line) {
            offset = c[1].parse().unwrap_or(0);
            continue;
        }
        if meta_re().is_match(line) {
            continue;
        }
        let stamps: Vec<i64> = stamp_re()
            .captures_iter(line)
            .filter_map(|c| {
                let min: i64 = c[1].parse().ok()?;
                let sec: i64 = c[2].parse().ok()?;
                if sec >= 60 {
                    return None;
                }
                let ms = c.get(3).map_or(0, |m| fraction_ms(m.as_str()));
                Some(min * 60_000 + sec * 1000 + ms)
            })
            .collect();
        if stamps.is_empty() {
            untimed.push(line);
            continue;
        }
        let body = stamp_re().replace_all(line, "");
        let body = word_tag_re().replace_all(&body, "");
        let body = body.trim().to_string();
        for t in stamps {
            synced.push(SyncedLine { t_ms: t, line: body.clone() });
        }
    }

    if synced.is_empty() {
        let plain = untimed.join("\n").trim().to_string();
        return ParsedLrc {
            synced,
            plain: if plain.is_empty() { None } else { Some(plain) },
        };
    }
    synced.sort_by_key(|l| l.t_ms); // stable: equal times keep file order
    for l in &mut synced {
        l.t_ms = (l.t_ms - offset).max(0);
    }
    synced.sort_by_key(|l| l.t_ms);
    ParsedLrc { synced, plain: None }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn l(t: i64, s: &str) -> SyncedLine {
        SyncedLine { t_ms: t, line: s.into() }
    }

    #[test]
    fn basic_formats() {
        let p = parse_lrc("[00:01]a\n[00:02.5]b\n[00:03.25]c\n[00:04.125]d\n");
        assert_eq!(
            p.synced,
            vec![l(1000, "a"), l(2500, "b"), l(3250, "c"), l(4125, "d")]
        );
        assert_eq!(p.plain, None);
    }

    #[test]
    fn multiple_timestamps_per_line_and_sorted() {
        let p = parse_lrc("[00:45.50]chorus\n[00:12.00][00:45.50]hook\n[00:20.00]mid");
        assert_eq!(
            p.synced,
            vec![l(12000, "hook"), l(20000, "mid"), l(45500, "chorus"), l(45500, "hook")]
        );
    }

    #[test]
    fn offset_applied_both_signs() {
        let p = parse_lrc("[offset:+500]\n[00:01.00]a");
        assert_eq!(p.synced, vec![l(500, "a")]);
        let p = parse_lrc("[offset:-500]\n[00:01.00]a");
        assert_eq!(p.synced, vec![l(1500, "a")]);
        let p = parse_lrc("[offset:+5000]\n[00:01.00]a");
        assert_eq!(p.synced, vec![l(0, "a")]);
    }

    #[test]
    fn metadata_and_malformed_ignored() {
        let p = parse_lrc("[ar:Artist]\n[ti:Title]\n[al:Album]\n[00:05.00]real\nstray text\n[00:99.00]bad seconds\n[xx:yy]z");
        assert_eq!(p.synced, vec![l(5000, "real")]);
    }

    #[test]
    fn no_timestamps_is_plain() {
        let p = parse_lrc("[ti:Song]\nline one\nline two\n");
        assert!(p.synced.is_empty());
        assert_eq!(p.plain.as_deref(), Some("line one\nline two"));
    }

    #[test]
    fn empty_input() {
        assert_eq!(parse_lrc(""), ParsedLrc::default());
        assert_eq!(parse_lrc("[ar:x]\n"), ParsedLrc::default());
    }

    #[test]
    fn bom_crlf_and_word_tags() {
        let p = parse_lrc("\u{feff}[00:01.00]<00:01.00>he<00:01.50>llo\r\n[00:02.00]\r\n");
        assert_eq!(p.synced, vec![l(1000, "hello"), l(2000, "")]);
    }
}
