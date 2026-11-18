use super::*;

fn tag(s: &str) -> Expr {
    Expr::Tag(s.to_string())
}

fn and(a: Expr, b: Expr) -> Expr {
    Expr::And(Box::new(a), Box::new(b))
}

fn or(a: Expr, b: Expr) -> Expr {
    Expr::Or(Box::new(a), Box::new(b))
}

fn not(a: Expr) -> Expr {
    Expr::Not(Box::new(a))
}

#[test]
fn unquoted_accented_ident() {
    assert_eq!(parse("café").unwrap().0, tag("café"));
}

#[test]
fn unquoted_cjk_ident() {
    assert_eq!(parse("日本語").unwrap().0, tag("日本語"));
}

#[test]
fn quoted_accented_with_and() {
    let (expr, qt) = parse("\"déjà vu\" AND rock").unwrap();
    assert_eq!(expr, and(tag("QTAG0"), tag("rock")));
    assert_eq!(qt["QTAG0"], "déjà vu");
}

#[test]
fn quoted_emoji_tag() {
    let (expr, qt) = parse("\"🎵 chill\"").unwrap();
    assert_eq!(expr, tag("QTAG0"));
    assert_eq!(qt["QTAG0"], "🎵 chill");
}

#[test]
fn sharp_s_ident() {
    assert_eq!(parse("straße").unwrap().0, tag("straße"));
}

#[test]
fn or_of_unicode_idents() {
    assert_eq!(
        parse("café OR naïve").unwrap().0,
        or(tag("café"), tag("naïve"))
    );
}

#[test]
fn not_unicode_ident() {
    assert_eq!(parse("NOT über").unwrap().0, not(tag("über")));
}

#[test]
fn parenthesised_uppercase_unicode() {
    assert_eq!(
        parse("(ÉLAN AND jazz)").unwrap().0,
        and(tag("ÉLAN"), tag("jazz"))
    );
}

#[test]
fn unicode_letter_next_to_operator_is_identifier() {
    assert_eq!(parse("ANDré").unwrap().0, tag("ANDré"));
    assert_eq!(parse("éAND").unwrap().0, tag("éAND"));
    assert_eq!(parse("NOTé").unwrap().0, tag("NOTé"));
}

#[test]
fn unquoted_emoji_is_syntax_error() {
    assert_eq!(
        parse("🎵").unwrap_err(),
        FilterError::SyntaxError("Unexpected character: '🎵'".to_string())
    );
    assert_eq!(
        parse("rock AND ★").unwrap_err(),
        FilterError::SyntaxError("Unexpected character: '★'".to_string())
    );
}

#[test]
fn unterminated_quote_with_unicode() {
    assert_eq!(
        parse("\"café").unwrap_err(),
        FilterError::SyntaxError("Unterminated quote: expected closing '\"'".to_string())
    );
}

#[test]
fn fuzz_never_panics() {
    const PIECES: &[&str] = &[
        "a", "b", "z", "Q", "_", "0", "7", " ", " ", "\t", "(", ")", "&", "|", "~", ":", "\"",
        "'", "AND", "OR", "NOT", "and", "or", "not", "é", "ß", "日", "🎵", "\u{0301}", "ï",
        "\u{200d}", "İ",
        // field syntax
        "played:", "artist:", "last_played:", "year:", "ARTIST:", "tagcount:", "foo:", ">", "<",
        "=", "..", ">=", "<=", "5", "2000..2010", "30d", "1y", "never", "\"aphex twin\"",
    ];
    let mut state: u64 = 0x2545_F491_4F6C_DD1D;
    let mut next = move || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state
    };
    for _ in 0..2000 {
        let len = (next() % 24) as usize;
        let mut s = String::new();
        for _ in 0..len {
            s.push_str(PIECES[(next() % PIECES.len() as u64) as usize]);
        }
        let input = s.clone();
        let outcome = std::panic::catch_unwind(move || parse(&input));
        match outcome {
            Err(_) => panic!("parse panicked on {:?}", s),
            Ok(Ok((expr, qt))) => {
                // Whatever parses must also compile without panicking.
                let compiled = std::panic::catch_unwind(|| crate::filter::sql::compile(&expr, &qt));
                assert!(compiled.is_ok(), "compile panicked on {:?}", s);
            }
            Ok(Err(
                FilterError::EmptyQuery | FilterError::TooComplex | FilterError::SyntaxError(_),
            )) => {}
        }
    }
}

#[test]
fn unicode_identifiers_are_counted() {
    assert_eq!(count_raw_identifiers("日本語"), 1);
    assert_eq!(count_raw_identifiers("café"), 1);
    assert_eq!(count_raw_identifiers("é1 | é2"), 2);
}

#[test]
fn unicode_terms_hit_the_cap() {
    let terms = |n: usize| {
        (1..=n)
            .map(|i| format!("é{}", i))
            .collect::<Vec<_>>()
            .join(" | ")
    };
    assert!(parse(&terms(50)).is_ok());
    assert_eq!(parse(&terms(51)).unwrap_err(), FilterError::TooComplex);
}
