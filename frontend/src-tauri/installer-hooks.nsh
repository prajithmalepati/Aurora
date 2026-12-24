; ---------- how it looks ----------
; Tauri's installer.nsi reads this file before it makes the pages. The two pictures are the app's own sky and floor
; (installer/*.bmp, set in tauri.conf.json); the colours beside them are the app's ground and writing.
!define MUI_BGCOLOR "0B0D12"
!define MUI_TEXTCOLOR "F2F2F5"

!define MUI_WELCOMEPAGE_TITLE "Your music. Your files. Your night."
!define MUI_WELCOMEPAGE_TEXT "Aurora plays the music you own, offline, without an account.$\r$\n$\r$\nIt goes into your own user folder, needs no administrator and never changes your music files."
!define MUI_FINISHPAGE_TITLE "Aurora is ready"
!define MUI_FINISHPAGE_TEXT "Open it, choose your music folder, and it does the rest."
!define MUI_FINISHPAGE_RUN_TEXT "Open Aurora"

; a dark title bar to go with it; Windows before 10 20H1 leaves it as it is
!macro AURORA_DARK_FRAME
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 20, *i 1, i 4)'
!macroend
!define MUI_CUSTOMFUNCTION_GUIINIT AuroraFrame
Function AuroraFrame
  !insertmacro AURORA_DARK_FRAME
FunctionEnd

; Windows draws the words of a themed checkbox in black whatever it is told
!macro NSIS_HOOK_PREFINISHPAGE
  !insertmacro MUI_FINISHPAGE_INTERFACE
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW AuroraFinish
  Function AuroraFinish
    System::Call 'uxtheme::SetWindowTheme(p $mui.FinishPage.Run, w " ", w " ")'
    System::Call 'uxtheme::SetWindowTheme(p $mui.FinishPage.ShowReadme, w " ", w " ")'
  FunctionEnd
!macroend

; ---------- what it does ----------
; Kill Aurora and its backend sidecar before installing files.
; Without this, the frozen Python backend locks .pyd files and the
; installer hits "Error opening file for writing" on every reinstall.

!macro NSIS_HOOK_PREINSTALL
  ; Kill the main app first — this triggers Rust's on_window_event cleanup
  ; which sends SIGKILL to the sidecar, but we kill both defensively.
  nsExec::Exec 'taskkill /F /IM Aurora.exe'
  nsExec::Exec 'taskkill /F /IM aurora-backend.exe'
  nsExec::Exec 'taskkill /F /IM aurora_server.exe'
  ; Give processes time to release file locks
  Sleep 1500
!macroend

; The uninstaller's box "Delete the application data" removes only the web view's
; folder. The library (database, covers, playlist pictures, caches) is the folder
; the server keeps it in, %LOCALAPPDATA%\Aurora\Aurora (rust/core/src/paths.rs,
; platform_data_dir). It goes only with the box ticked, and never during an
; update. The music files are not in it. Both variables are Tauri's installer.nsi's.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    SetShellVarContext current
    RmDir /r "$LOCALAPPDATA\Aurora\Aurora"
  ${EndIf}
!macroend
