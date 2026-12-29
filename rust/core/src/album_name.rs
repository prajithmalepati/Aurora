//! The album a song stands under, from the name its file or its server gives.

/// A song released from a film stands under its film: `Paper Lanterns (From "Harbor Lights") - Single` is on
/// "Harbor Lights". The bracket at the end begins with From, Music from or Songs from and ends with the one name it has
/// in quotes. Any other name stays as it is.
pub(crate) fn shown(name: &str) -> &str {
    of_film(name).unwrap_or(name)
}

fn of_film(name: &str) -> Option<&str> {
    let name = name.trim_end();
    let name = name.strip_suffix(" - Single").or_else(|| name.strip_suffix(" - EP")).unwrap_or(name);
    quoted(source(last_bracket(name.trim_end())?.trim())?.trim_end())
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
