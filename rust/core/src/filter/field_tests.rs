//! Parser tests for reserved-field predicates.

use super::*;

fn field(f: Field, v: FieldValue) -> Expr {
    Expr::Field(FieldTerm { field: f, value: v })
}

fn p(q: &str) -> Expr {
    parse(q).unwrap().0
}

fn err(q: &str) -> String {
    match parse(q).unwrap_err() {
        FilterError::SyntaxError(m) => m,
        other => panic!("expected syntax error, got {other:?}"),
    }
}

#[test]
fn numeric_operator_forms() {
    assert_eq!(p("played:>5"), field(Field::Played, FieldValue::Num(Cmp::Gt, 5)));
    assert_eq!(p("played:>=5"), field(Field::Played, FieldValue::Num(Cmp::Ge, 5)));
    assert_eq!(p("played:<5"), field(Field::Played, FieldValue::Num(Cmp::Lt, 5)));
    assert_eq!(p("played:<=5"), field(Field::Played, FieldValue::Num(Cmp::Le, 5)));
    assert_eq!(p("played:5"), field(Field::Played, FieldValue::Num(Cmp::Eq, 5)));
    assert_eq!(p("played:=5"), field(Field::Played, FieldValue::Num(Cmp::Eq, 5)));
    assert_eq!(p("year:2000..2010"), field(Field::Year, FieldValue::Range(2000, 2010)));
}

#[test]
fn every_field_parses() {
    for f in Field::ALL {
        let q = match f.kind() {
            FieldKind::Numeric => format!("{}:>1", f.name()),
            FieldKind::Date => format!("{}:<1d", f.name()),
            FieldKind::Text => format!("{}:x", f.name()),
        };
        assert!(matches!(p(&q), Expr::Field(t) if t.field == f), "{q}");
    }
}

#[test]
fn date_forms() {
    assert_eq!(
        p("last_played:<30d"),
        field(Field::LastPlayed, FieldValue::Ago(Cmp::Lt, 30, AgoUnit::Days))
    );
    assert_eq!(
        p("added:>1y"),
        field(Field::Added, FieldValue::Ago(Cmp::Gt, 1, AgoUnit::Years))
    );
    assert_eq!(
        p("added:>=2w"),
        field(Field::Added, FieldValue::Ago(Cmp::Ge, 2, AgoUnit::Weeks))
    );
    assert_eq!(
        p("added:<=3M"),
        field(Field::Added, FieldValue::Ago(Cmp::Le, 3, AgoUnit::Months))
    );
    assert_eq!(p("last_played:never"), field(Field::LastPlayed, FieldValue::Never));
    assert_eq!(p("LAST_PLAYED:NEVER"), field(Field::LastPlayed, FieldValue::Never));
}

#[test]
fn string_forms() {
    assert_eq!(p("artist:drake"), field(Field::Artist, FieldValue::Text("drake".into())));
    assert_eq!(
        p("artist:\"aphex twin\""),
        field(Field::Artist, FieldValue::Text("aphex twin".into()))
    );
    assert_eq!(
        p("album:'selected ambient'"),
        field(Field::Album, FieldValue::Text("selected ambient".into()))
    );
    assert_eq!(p("Genre:Électro"), field(Field::Genre, FieldValue::Text("Électro".into())));
    assert_eq!(p("artist:o'brien"), field(Field::Artist, FieldValue::Text("o'brien".into())));
}

#[test]
fn fields_combine_with_tags_and_operators() {
    let (e, qt) = parse("played:>5 AND NOT \"gym\"").unwrap();
    assert_eq!(
        e,
        Expr::And(
            Box::new(field(Field::Played, FieldValue::Num(Cmp::Gt, 5))),
            Box::new(Expr::Not(Box::new(Expr::Tag("QTAG0".into()))))
        )
    );
    assert_eq!(qt.get("QTAG0").map(String::as_str), Some("gym"));
    assert!(matches!(p("(duration:>360 & format:flac) | rock"), Expr::Or(..)));
    assert!(matches!(p("artist:\"a b\"|album:x"), Expr::Or(..)));
}

#[test]
fn non_reserved_colon_stays_a_tag() {
    assert_eq!(p("foo:bar"), Expr::Tag("foo:bar".into()));
    assert_eq!(p("id:1"), Expr::Tag("id:1".into()));
    assert_eq!(p("xartist:drake"), Expr::Tag("xartist:drake".into()));
    assert_eq!(p("artists:drake"), Expr::Tag("artists:drake".into()));
    assert_eq!(p("foo:artist:drake"), Expr::Tag("foo:artist:drake".into()));
    // A reserved word without a colon is an ordinary tag.
    assert_eq!(p("played"), Expr::Tag("played".into()));
    // Inside quotes it is a tag name, not a field.
    assert_eq!(p("\"artist:drake\""), Expr::Tag("QTAG0".into()));
}

#[test]
fn malformed_values_are_stable_syntax_errors() {
    assert_eq!(err("played:>abc"), "Invalid value '>abc' for field 'played'");
    assert_eq!(err("year:.."), "Invalid value '..' for field 'year'");
    assert_eq!(err("year:2000.."), "Invalid value '2000..' for field 'year'");
    assert_eq!(err("played:>"), "Invalid value '>' for field 'played'");
    assert_eq!(err("played:-3"), "Invalid value '-3' for field 'played'");
    assert_eq!(err("last_played:30d"), "Invalid value '30d' for field 'last_played'");
    assert_eq!(err("last_played:<30"), "Invalid value '<30' for field 'last_played'");
    assert_eq!(err("last_played:<30x"), "Invalid value '<30x' for field 'last_played'");
    assert_eq!(err("added:<99999y"), "Invalid value '<99999y' for field 'added'");
    assert_eq!(err("played:never"), "Invalid value 'never' for field 'played'");
    assert_eq!(err("artist:"), "Missing value for field 'artist'");
    assert_eq!(err("artist: x"), "Missing value for field 'artist'");
    assert_eq!(err("artist:(x)"), "Missing value for field 'artist'");
    assert_eq!(err("artist:\"\""), "Empty quoted string");
    assert_eq!(err("artist:\"  \""), "Missing value for field 'artist'");
    assert_eq!(err("artist:\"abc"), "Unterminated quote: expected closing '\"'");
    // Multibyte tail must not panic the date parser.
    assert_eq!(err("added:<5é"), "Invalid value '<5é' for field 'added'");
}

#[test]
fn field_terms_count_toward_the_cap_like_identifiers() {
    // `played:>1` is one raw identifier; 50 pass, 51 are too complex.
    let q = |n: usize| (0..n).map(|_| "played:>1").collect::<Vec<_>>().join(" | ");
    assert!(parse(&q(50)).is_ok());
    assert_eq!(parse(&q(51)).unwrap_err(), FilterError::TooComplex);
    // A date suffix is an extra raw identifier, exactly as the counter has
    // always counted letters: `added:<1d` is two.
    assert_eq!(count_raw_identifiers("added:<1d"), 2);
}

#[test]
fn evaluate_never_matches_a_field_term() {
    let (e, qt) = parse("played:>5").unwrap();
    assert!(!evaluate(&e, &qt, &HashSet::new()));
}
