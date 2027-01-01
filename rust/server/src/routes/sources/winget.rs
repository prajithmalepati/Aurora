//! Has Windows install yt-dlp, when the listener presses the button for it. winget, which belongs to Windows, gets it from
//! its makers and checks it; Aurora neither contains nor fetches it.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use aurora_core::proxy::{self, Way};
use axum::http::StatusCode;
use tokio::process::Command;
use tokio::sync::Mutex;

use super::Refusal;
use super::yt_dlp::no;

/// For one of them, over a slow line.
const PATIENCE: Duration = Duration::from_secs(10 * 60);

/// What yt-dlp plays YouTube with, and the program it runs in.
const DENO: &str = "DenoLand.Deno";
const YT_DLP: &str = "yt-dlp.yt-dlp";

/// Where winget puts a program it may not make a link to. The PATH names it only for programs started later.
pub(super) fn folders() -> Vec<PathBuf> {
    let Some(data) = std::env::var_os("LOCALAPPDATA") else { return vec![] };
    let packages = Path::new(&data).join("Microsoft\\WinGet\\Packages");
    [YT_DLP, DENO].map(|id| packages.join(format!("{id}_Microsoft.Winget.Source_8wekyb3d8bbwe"))).into()
}

#[derive(Default)]
pub(super) struct Winget {
    /// In its place, for tests.
    given: Option<PathBuf>,
    at_work: Arc<Mutex<()>>,
}

impl Winget {
    pub(super) fn given(program: PathBuf) -> Self {
        Self { given: Some(program), at_work: Arc::default() }
    }

    /// `None` where there is none, and with a proxy: winget would go past it.
    pub(super) fn program(&self) -> Option<PathBuf> {
        if !matches!(proxy::way(), Way::Direct) {
            return None;
        }
        if let Some(given) = &self.given {
            return Some(given.clone());
        }
        if !cfg!(windows) {
            return None;
        }
        let program = Path::new(&std::env::var_os("LOCALAPPDATA")?).join("Microsoft\\WindowsApps\\winget.exe");
        // a link of its own kind, which cannot be followed to a file
        std::fs::symlink_metadata(&program).is_ok().then_some(program)
    }

    /// Installs what is missing: `here` says whether yt-dlp and Deno are. It goes on when nobody waits for it any more, and
    /// whoever asks meanwhile waits for the same.
    pub(super) async fn install(&self, here: impl Fn() -> (bool, bool) + Send + 'static) -> Result<(), Refusal> {
        let program = self.program().ok_or_else(|| no(StatusCode::NOT_IMPLEMENTED, "Windows cannot install it on this computer."))?;
        let at_work = self.at_work.clone().lock_owned().await;
        let work = tokio::spawn(async move {
            let _at_work = at_work;
            let (had_yt_dlp, had_deno) = here();
            if !had_deno {
                install(&program, DENO).await;
            }
            if !had_yt_dlp {
                install(&program, YT_DLP).await;
            }
            // most songs play without Deno: that it did not come matters to whoever asked for it alone
            let (yt_dlp, deno) = here();
            yt_dlp && (deno || !had_yt_dlp)
        });
        if work.await.unwrap_or(false) {
            Ok(())
        } else {
            Err(no(StatusCode::BAD_GATEWAY, "Windows could not install it. Is this computer online?"))
        }
    }
}

async fn install(winget: &Path, id: &str) {
    let mut command = Command::new(winget);
    command.args(["install", "--id", id, "--exact", "--source", "winget", "--silent", "--disable-interactivity"]);
    command.args(["--accept-package-agreements", "--accept-source-agreements"]);
    // yt-dlp's package would bring FFmpeg, 200 MB that Aurora has no use for
    command.arg("--skip-dependencies");
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    command.kill_on_drop(true);
    for (name, _) in std::env::vars_os().filter(|(name, _)| name.to_string_lossy().starts_with("AURORA_")) {
        command.env_remove(name);
    }
    #[cfg(windows)]
    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    match tokio::time::timeout(PATIENCE, command.status()).await {
        Ok(Ok(end)) if end.success() => {}
        end => eprintln!("  winget, {id}: {end:?}"),
    }
}
