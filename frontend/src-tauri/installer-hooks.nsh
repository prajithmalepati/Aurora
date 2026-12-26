; Kill Aurora and its backend sidecar before installing files.
; Without this, the frozen Python backend locks .pyd files and the
; installer hits "Error opening file for writing" on every reinstall.
; aurora-backend.exe is 1.0.0's backend: an update straight from 1.0.0 still needs it.

; An assistant that uses Aurora runs the server program too, and may start it again the moment it is ended. Under
; another name it cannot. A program that runs can be renamed, but neither written nor deleted.
!macro A_END_SERVER
  Delete "$INSTDIR\backend\aurora_server.old"
  Rename "$INSTDIR\backend\aurora_server.exe" "$INSTDIR\backend\aurora_server.old"
  nsExec::Exec 'taskkill /F /IM aurora_server.exe'
  nsExec::Exec 'taskkill /F /IM aurora_server.old'
  ; Give processes time to release file locks
  Sleep 1500
  Delete "$INSTDIR\backend\aurora_server.old"
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; Kill the main app first — this triggers Rust's on_window_event cleanup
  ; which sends SIGKILL to the sidecar, but we kill both defensively.
  nsExec::Exec 'taskkill /F /IM Aurora.exe'
  nsExec::Exec 'taskkill /F /IM aurora-backend.exe'
  !insertmacro A_END_SERVER
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  nsExec::Exec 'taskkill /F /IM Aurora.exe'
  !insertmacro A_END_SERVER
!macroend

; The box on the uninstaller's page reaches, in Tauri's own code, only the web view's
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
