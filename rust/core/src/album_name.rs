//! The album a song stands under, from the name its file or its server gives.

use std::borrow::Cow;

use crate::db::videos::LANGUAGES;

/// A song released from a film stands under its film: `Paper Lanterns (From "Harbor Lights") - Single` is on
/// "Harbor Lights". The bracket at the end begins with From, Music from or Songs from and ends with the one name it has
/// in quotes; one with a language may follow. And "Harbor Lights (Original Motion Picture Soundtrack)" is "Harbor Lights",
/// so that one film is one album. Any other name stays as it is.
pub(crate) fn shown(name: &str) -> Cow<'_, str> {
    of_film(name).map(Cow::Borrowed).or_else(|| of_soundtrack(name)).unwrap_or(Cow::Borrowed(name))
}

/// The film a song was released from, if the album is a single's.
pub(crate) fn of_film(name: &str) -> Option<&str> {
    let name = name.trim_end();
    let name = name.strip_suffix(" - Single").or_else(|| name.strip_suffix(" - EP")).unwrap_or(name);
    quoted(source(last_bracket(without_language(name.trim_end()))?.trim())?.trim_end())
}

/// The name of a soundtrack without the words that say only that it is one. Its language stays: a film has one for each.
fn of_soundtrack(name: &str) -> Option<Cow<'_, str>> {
    let name = name.trim_end();
    let rest = without_language(name);
    let film = match last_bracket(rest) {
        Some(text) if says_soundtrack(text) => &rest[..rest.len() - text.len() - 2],
        Some(_) => return None,
        None => {
            let at = rest.rfind(" - ").max(rest.rfind(": "))?;
            if !says_soundtrack(&rest[at + 2..]) {
                return None;
            }
            &rest[..at]
        }
    }
    .trim_end();
    let language = name[rest.len()..].trim_start();
    match (film.is_empty(), language.is_empty()) {
        (true, _) => None,
        (_, true) => Some(Cow::Borrowed(film)),
        _ => Some(Cow::Owned(format!("{film} {language}"))),
    }
}

fn words(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect()
}

fn says_soundtrack(text: &str) -> bool {
    const ALSO: [&str; 12] = ["original", "official", "motion", "picture", "movie", "film", "the", "television", "tv", "series", "game", "video"];
    let words = words(text);
    let (names, rest): (Vec<_>, Vec<_>) = words.iter().partition(|w| ["soundtrack", "ost"].contains(&w.as_str()));
    !names.is_empty() && rest.iter().all(|w| ALSO.contains(&w.as_str()))
}

/// Without a bracket at the end that says only a language: "[TELUGU]".
fn without_language(name: &str) -> &str {
    let is_language = |text: &str| {
        let words = words(text);
        !words.is_empty() && words.iter().all(|w| LANGUAGES.contains(&w.as_str()))
    };
    match last_bracket(name) {
        Some(text) if is_language(text) => name[..name.len() - text.len() - 2].trim_end(),
        _ => name,
    }
}

/// What stands in the bracket the name ends with. The film's own name may have brackets too.
fn last_bracket(name: &str) -> Option<&str> {
    let close = name.chars().next_back()?;
    let open = match close {
        ')' => '(',
        ']' => '[',
        _ => return None,
    };
    let mut depth = 0;
    for (at, c) in name.char_indices().rev() {
        if c == close {
            depth += 1;
        } else if c == open {
            depth -= 1;
            if depth == 0 {
                return Some(&name[at + 1..name.len() - 1]);
            }
        }
    }
    None
}

/// What follows "From" and its like.
fn source(text: &str) -> Option<&str> {
    ["music from", "songs from", "from"].into_iter().find_map(|word| {
        let begins = text.get(..word.len())?.eq_ignore_ascii_case(word);
        let rest = &text[word.len()..];
        (begins && !rest.starts_with(char::is_alphanumeric)).then_some(rest)
    })
}

/// The name in quotes at the end, if it is the only one.
fn quoted(text: &str) -> Option<&str> {
    let close = text.chars().next_back()?;
    let open = match close {
        '"' | '\'' => close,
        '”' => '“',
        '’' => '‘',
        _ => return None,
    };
    let text = &text[..text.len() - close.len_utf8()];
    let single = matches!(close, '\'' | '’');
    let is_letter = |c: Option<char>| c.is_some_and(char::is_alphanumeric);
    let mut quotes = text.char_indices().filter(|&(at, c)| {
        let after = &text[at + c.len_utf8()..];
        let apostrophe = single && is_letter(text[..at].chars().next_back()) && is_letter(after.chars().next());
        (c == open || c == close) && !apostrophe
    });
    let (Some((at, first)), None) = (quotes.next(), quotes.next()) else { return None };
    if first != open || text[..at].contains(['"', '“', '”', '‘']) {
        return None;
    }
    let name = text[at + open.len_utf8()..].trim();
    (!name.is_empty()).then_some(name)
}

#[cfg(test)]
mod tests {
    use super::shown;

    #[test]
    fn a_song_from_a_film_stands_under_the_film() {
        for (name, film) in [
            (r#"Paper Lanterns (From "Harbor Lights")"#, "Harbor Lights"),
            (r#"Paper Lanterns [From "Harbor Lights"]"#, "Harbor Lights"),
            (r#"Paper Lanterns (from "Harbor Lights") - Single"#, "Harbor Lights"),
            (r#"Paper Lanterns (FROM "Harbor Lights") - EP"#, "Harbor Lights"),
            (r#"Paper Lanterns (Music from "Harbor Lights")"#, "Harbor Lights"),
            (r#"Paper Lanterns (Songs From "Harbor Lights")"#, "Harbor Lights"),
            (r#"Paper Lanterns (From the series "Harbor Lights")"#, "Harbor Lights"),
            ("Paper Lanterns (From “Harbor Lights”)", "Harbor Lights"),
            ("Paper Lanterns (From ‘Harbor Lights’)", "Harbor Lights"),
            ("Paper Lanterns (From 'Harbor Lights')", "Harbor Lights"),
            ("Paper Lanterns (From 'Harbor's Lights')", "Harbor's Lights"),
            ("Paper Lanterns (From ‘Harbor’s Lights’)", "Harbor’s Lights"),
            (r#"Paper Lanterns (Remix) (From "Harbor Lights")"#, "Harbor Lights"),
            (r#"Paper Lanterns (From "Harbor Lights (Part 2)")"#, "Harbor Lights (Part 2)"),
            (r#"Paper Lanterns [From "Harbor Lights (Part 2)"]"#, "Harbor Lights (Part 2)"),
            (r#"Paper Lanterns ( From " Harbor Lights " ) "#, "Harbor Lights"),
            (r#"(From "Harbor Lights")"#, "Harbor Lights"),
            (r#"紙灯籠 (From "港の灯")"#, "港の灯"),
            (r#"Paper Lanterns (From "Harbor Lights") [TELUGU]"#, "Harbor Lights"),
            (r#"Paper Lanterns (From "Harbor Lights")(Tamil) - Single"#, "Harbor Lights"),
        ] {
            assert_eq!(shown(name), film, "{name}");
        }
    }

    #[test]
    fn a_soundtrack_has_the_name_of_its_film() {
        for (name, film) in [
            ("Harbor Lights (Original Motion Picture Soundtrack)", "Harbor Lights"),
            ("Harbor Lights [Original Soundtrack] ", "Harbor Lights"),
            ("Harbor Lights (OST)", "Harbor Lights"),
            ("Harbor Lights - Original Motion Picture Soundtrack", "Harbor Lights"),
            ("Harbor Lights: The Original Motion Picture Soundtrack", "Harbor Lights"),
            ("Harbor - Lights (Original Soundtrack)", "Harbor - Lights"),
            ("Harbor Lights (Part 2) (Original Motion Picture Soundtrack)", "Harbor Lights (Part 2)"),
            ("Harbor Lights (Original Motion Picture Soundtrack) [TELUGU]", "Harbor Lights [TELUGU]"),
            ("Harbor Lights (Telugu) [Original Motion Picture Soundtrack]", "Harbor Lights (Telugu)"),
        ] {
            assert_eq!(shown(name), film, "{name}");
        }
    }

    #[test]
    fn any_other_name_stays_as_it_is() {
        for name in [
            "",
            ")",
            "Harbor Lights",
            "Harbor Lights (Deluxe Edition)",
            "Harbor Lights - Single",
            "Harbor Lights [TELUGU]",
            "Harbor Lights (Original Motion Picture Score)",
            "Harbor Lights (Original Motion Picture Soundtrack, Vol. 2)",
            "Harbor Lights (Original Motion Picture Soundtrack) (Deluxe)",
            "(Original Motion Picture Soundtrack)",
            "Original Soundtrack",
            "Ost",
            r#"From "Harbor Lights""#,
            "Paper Lanterns (From Harbor Lights)",
            "Paper Lanterns (灯 from HARBOR LIGHTS)",
            r#"Paper Lanterns (灯 from "Harbor Lights")"#,
            r#"Paper Lanterns (From "")"#,
            r#"Paper Lanterns (From " ")"#,
            r#"Paper Lanterns (From ")"#,
            "Paper Lanterns (From “”)",
            r#"Paper Lanterns (From "Harbor Lights"]"#,
            r#"Paper Lanterns From "Harbor Lights")"#,
            r#"Paper Lanterns (From “Harbor Lights")"#,
            "Paper Lanterns (From 'Harbor Lights\")",
            r#"Paper Lanterns (Fromage "Harbor Lights")"#,
            r#"Paper Lanterns (Inspired by "Harbor Lights")"#,
            r#"Paper Lanterns (From "Harbor Lights") (Remix)"#,
            r#"Paper Lanterns (From "Harbor Lights") [Live] - Single"#,
            r#"Paper Lanterns (From "Harbor Lights" and "Low Tide")"#,
            r#"Paper Lanterns (From "Harbor Lights" and 'Low Tide')"#,
            "Paper Lanterns (From 'Harbor Lights' and 'Low Tide')",
            r#"Paper Lanterns (From "Harbor Lights", Vol. 2)"#,
            r#"Paper Lanterns (From "Harbor Lights") - Remixes"#,
        ] {
            assert_eq!(shown(name), name);
        }
        // the last bracket alone counts
        assert_eq!(shown(r#"A (From "Harbor Lights") (From "Low Tide")"#), "Low Tide");
    }
}
