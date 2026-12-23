//! Parser/compiler hardening: nesting depth, atom cap, reversed ranges,
//! per-connection function registration.

use super::*;

fn syntax(q: &str) -> String {
    match parse(q).unwrap_err() {
        FilterError::SyntaxError(m) => m,
        other => panic!("expected syntax error, got {other:?}"),
    }
}

const TOO_DEEP: &str = "Query nested too deeply";
const TOO_MANY: &str = "Query too complex: too many terms";

#[test]
fn deep_not_chain_is_rejected_not_a_stack_overflow() {
    let q = format!("{}a", "~".repeat(10_000));
    assert_eq!(parse(&q).unwrap_err().to_string(), format!("Invalid query syntax: {TOO_DEEP}"));
}

#[test]
fn deep_paren_chain_is_rejected_not_a_stack_overflow() {
    let q = format!("{}a{}", "(".repeat(10_000), ")".repeat(10_000));
    assert_eq!(syntax(&q), TOO_DEEP);
    // Unbalanced and huge: still the depth error, not a crash.
    assert_eq!(syntax(&format!("{}a", "(".repeat(500_000))), TOO_DEEP);
}

#[test]
fn depth_64_parses_and_65_does_not() {
    let ok = format!("{}a{}", "(".repeat(64), ")".repeat(64));
    assert!(parse(&ok).is_ok());
    let bad = format!("{}a{}", "(".repeat(65), ")".repeat(65));
    assert_eq!(syntax(&bad), TOO_DEEP);
    assert!(parse(&format!("{}a", "~".repeat(64))).is_ok());
    assert_eq!(syntax(&format!("{}a", "~".repeat(65))), TOO_DEEP);
}

fn quoted_or(n: usize) -> String {
    vec!["\"1\""; n].join("|")
}

#[test]
fn letterless_atom_flood_is_capped_at_200() {
    assert!(parse(&quoted_or(200)).is_ok());
    assert_eq!(syntax(&quoted_or(201)), TOO_MANY);
    assert_eq!(syntax(&quoted_or(20_000)), TOO_MANY);
}

#[test]
fn atom_cap_counts_field_atoms_too() {
    // Field atoms always carry letters, so the 50-identifier cap bounds them
    // alone; the total cap still has to count them next to letterless atoms.
    let mixed = |quoted: usize| {
        let mut parts = vec!["\"1\"".to_string(); quoted];
        parts.extend(vec!["year:2000".to_string(); 11]);
        parts.join("|")
    };
    assert!(parse(&mixed(189)).is_ok()); // 200 atoms
    assert_eq!(syntax(&mixed(190)), TOO_MANY); // 201 atoms
}

#[test]
fn identifier_cap_still_wins_for_letter_queries() {
    let q = (0..51).map(|i| format!("tag{i}")).collect::<Vec<_>>().join("|");
    assert_eq!(parse(&q).unwrap_err(), FilterError::TooComplex);
}

#[test]
fn reversed_range_is_a_syntax_error() {
    assert_eq!(
        syntax("year:2010..2000"),
        "Invalid range for field 'year': start is after end"
    );
    assert!(parse("year:2000..2000").is_ok());
    assert!(parse("year:2000..2010").is_ok());
}

#[test]
fn every_opener_registers_the_filter_functions() {
    let check = |c: &rusqlite::Connection| {
        let v: String = c.query_row("SELECT aurora_lower('ÀB')", [], |r| r.get(0)).unwrap();
        assert_eq!(v, "àb");
        assert!(crate::db::queries::filter_songs(c, "rock OR year:2000").unwrap().is_empty());
    };
    check(&crate::db::open_memory().unwrap());
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("t.db");
    check(&crate::db::open_and_migrate(&path).unwrap());
    check(&crate::db::open_readonly(&path).unwrap());
}
