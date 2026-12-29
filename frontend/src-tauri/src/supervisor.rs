//! Pure sidecar-supervision policy and diagnostic text. No I/O, so it is unit-testable.

use std::time::Duration;

/// Exit code `aurora_server` uses when it cannot open or migrate its database
/// (EX_CONFIG). Retrying cannot help, so the shell treats it as fatal.
pub(crate) const EXIT_FATAL_STARTUP: i32 = 78;

/// Failed health-gated starts tolerated before the shell gives up.
pub(crate) const MAX_ATTEMPTS: u32 = 3;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Action {
    /// Try again (after `backoff`).
    Retry,
    /// Stop retrying; the server reported a startup error that a retry cannot fix.
    Fatal,
    /// Retries exhausted.
    GiveUp,
}

/// Decide what to do after the `failed`-th failed start (1-based) that ended
/// with `exit_code` (None: killed by a signal, or alive but never healthy).
pub(crate) fn next_action(failed: u32, exit_code: Option<i32>) -> Action {
    if exit_code == Some(EXIT_FATAL_STARTUP) {
        Action::Fatal
    } else if failed >= MAX_ATTEMPTS {
        Action::GiveUp
    } else {
        Action::Retry
    }
}

/// Delay before the `attempt`-th (1-based) restart: 1 s, 2 s, 3 s.
pub(crate) fn backoff(attempt: u32) -> Duration {
    Duration::from_secs(u64::from(attempt.max(1)))
}

/// Replace the home directory (and any other `/home/<user>`, `/Users/<user>`,
/// `C:\Users\<user>` prefix) with `~`.
pub(crate) fn strip_home(text: &str, home: Option<&str>) -> String {
    let mut out = text.to_string();
    if let Some(h) = home.filter(|h| h.len() > 1) {
        out = out.replace(h.trim_end_matches(['/', '\\']), "~");
    }
    for prefix in ["/home/", "/Users/", "C:\\Users\\", "C:/Users/"] {
        while let Some(i) = out.find(prefix) {
            let rest = &out[i + prefix.len()..];
            let end = rest.find(['/', '\\']).unwrap_or(rest.len());
            out.replace_range(i..i + prefix.len() + end, "~");
        }
    }
    out
}

/// Last `Error:` line of a server log (anyhow prints `Error: <message>` to stderr).
pub(crate) fn last_error_line(log: &str) -> Option<String> {
    log.lines()
        .rev()
        .find_map(|l| l.trim().strip_prefix("Error:").map(|m| m.trim().to_string()))
        .filter(|m| !m.is_empty())
}

/// Dialog text for a fatal startup error. Never contains the token or the port.
pub(crate) fn format_fatal_diagnostic(
    error_line: Option<&str>,
    log_dir: &str,
    log_file: &str,
    home: Option<&str>,
    token: &str,
) -> String {
    let reason = error_line.unwrap_or("Its server reported an error when it started.");
    let text = format!(
        "Aurora could not open your library.\n\n{reason}\n\nDetails are in the log:\n  {log_dir}/{log_file}",
    );
    scrub(&text, home, token)
}

/// Dialog text after repeated failed restarts.
pub(crate) fn format_giveup_diagnostic(log_dir: &str, log_file: &str, home: Option<&str>, token: &str) -> String {
    let text = format!(
        "Aurora's server stopped and could not be started again after {MAX_ATTEMPTS} attempts.\n\n\
         Please restart Aurora. Details are in the log:\n  {log_dir}/{log_file}",
    );
    scrub(&text, home, token)
}

fn scrub(text: &str, home: Option<&str>, token: &str) -> String {
    let mut out = strip_home(text, home);
    if !token.is_empty() {
        out = out.replace(token, "[redacted]");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn code_78_is_fatal_on_any_attempt() {
        for n in 1..=5 {
            assert_eq!(next_action(n, Some(78)), Action::Fatal);
        }
    }

    #[test]
    fn other_exits_retry_until_the_third_failure() {
        assert_eq!(next_action(1, Some(1)), Action::Retry);
        assert_eq!(next_action(2, None), Action::Retry);
        assert_eq!(next_action(3, Some(1)), Action::GiveUp);
        assert_eq!(next_action(4, None), Action::GiveUp);
    }

    #[test]
    fn backoff_grows_one_second_per_attempt() {
        assert_eq!(backoff(1), Duration::from_secs(1));
        assert_eq!(backoff(2), Duration::from_secs(2));
        assert_eq!(backoff(3), Duration::from_secs(3));
        assert_eq!(backoff(0), Duration::from_secs(1));
    }

    #[test]
    fn strip_home_handles_known_and_unknown_homes() {
        assert_eq!(strip_home("x /home/bob/a/b y", Some("/home/bob")), "x ~/a/b y");
        assert_eq!(strip_home("/home/alice/.local/x", None), "~/.local/x");
        assert_eq!(strip_home("C:\\Users\\Me\\AppData\\x", None), "~\\AppData\\x");
        assert_eq!(strip_home("/Users/z/Library", None), "~/Library");
        assert_eq!(strip_home("/var/log/x", Some("/")), "/var/log/x");
    }

    #[test]
    fn last_error_line_picks_the_last_one() {
        let log = "starting\nError: first\nmore\nError: could not write the pre-upgrade backup /home/u/a.bak (copy failed) — the database was not upgraded\ntrailing";
        let l = last_error_line(log).unwrap();
        assert!(l.starts_with("could not write the pre-upgrade backup"));
        assert_eq!(last_error_line("nothing here"), None);
    }

    #[test]
    fn fatal_diagnostic_has_error_line_but_no_secrets_or_home() {
        let token = "deadbeef".repeat(8);
        let err = format!("could not write /home/bob/.local/share/Aurora/x.bak token={token}");
        let msg = format_fatal_diagnostic(
            Some(&err),
            "/home/bob/.local/share/app/logs",
            "backend.log",
            Some("/home/bob"),
            &token,
        );
        assert!(msg.contains("could not write ~/.local/share/Aurora/x.bak"));
        assert!(msg.contains("~/.local/share/app/logs/backend.log"));
        assert!(!msg.contains(&token));
        assert!(!msg.contains("/home/bob"));
        assert!(!msg.to_lowercase().contains("port"));
        assert!(!msg.contains("AURORA_TOKEN"));
    }

    #[test]
    fn giveup_diagnostic_has_log_path_only() {
        let msg = format_giveup_diagnostic("/home/bob/logs", "backend.log", Some("/home/bob"), "tok123");
        assert!(msg.contains("~/logs/backend.log"));
        assert!(!msg.contains("/home/bob"));
        assert!(!msg.contains("tok123"));
        assert!(!msg.to_lowercase().contains("port"));
    }
}
