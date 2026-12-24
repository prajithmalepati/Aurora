; Aurora's pages for installer.nsi: one window of 720x450 (at 100 %), the app's sky and floor over the top 300,
; the app's ground under it, and the window's own buttons in the strip at the bottom. Sizes below are at 96 DPI.
; With Windows' high contrast on, the same pages come in the system's plain colors, without the picture.
; The words over the picture are drawn into it, so that they stay readable; a tiny label repeats them for readers.

!include nsDialogs.nsh
!include LogicLib.nsh

!define A_GROUND 050609
!define A_TEXT F5F5F7
!define A_SOFT CFCFDA
; GDI takes colors as BGR
!define A_GROUND_BGR 0x00090605
!define A_TEXT_BGR 0x00F7F5F5
!define A_SOFT_BGR 0x00DACFCF
!define A_LIT_BGR 0x00C4E89A

Var A_Dpi
Var A_HighContrast
Var A_Dialog
Var A_Picture
Var A_Scene
Var A_Title
Var A_Sub
Var A_TitleFont
Var A_Font
Var A_ButtonFont
Var A_BigFont
Var A_MidFont
Var A_SubFont
Var A_Installed
Var A_OnDone
Var A_Waited
Var A_Check
Var A_FolderLink
Var A_PathEdit
Var A_Browse
Var A_Space

; a length at 96 DPI in the window's pixels
!macro A_Px VALUE OUT
  IntOp ${OUT} ${VALUE} * $A_Dpi
  IntOp ${OUT} ${OUT} / 96
!macroend

!macro A_Place HWND X Y W H
  !insertmacro A_Px ${X} $R1
  !insertmacro A_Px ${Y} $R2
  !insertmacro A_Px ${W} $R3
  !insertmacro A_Px ${H} $R4
  System::Call 'user32::SetWindowPos(p ${HWND}, p 0, i $R1, i $R2, i $R3, i $R4, i 0x14)'
!macroend

; quality 5, ClearType: smooth where Windows' own smoothing setting is off, too
!macro A_Font OUT SIZE WEIGHT
  !insertmacro A_Px ${SIZE} $R1
  IntOp $R1 0 - $R1
  System::Call 'gdi32::CreateFontW(i $R1, i 0, i 0, i 0, i ${WEIGHT}, i 0, i 0, i 0, i 1, i 0, i 0, i 5, i 0, w "Segoe UI") p.s'
  Pop ${OUT}
!macroend

; a plain control on the current page, placed and in the page's font
!macro A_Control OUT CLASS STYLE EXSTYLE TEXT X Y W H
  System::Call 'user32::CreateWindowExW(i ${EXSTYLE}, w "${CLASS}", w "${TEXT}", i ${STYLE}, i 0, i 0, i 0, i 0, p $A_Dialog, p 0, p 0, p 0) p.s'
  Pop ${OUT}
  !insertmacro A_Place ${OUT} ${X} ${Y} ${W} ${H}
  SendMessage ${OUT} ${WM_SETFONT} $A_Font 1
!macroend

; words drawn into the picture that is being made (its device context is $2)
!macro A_Draw TEXT FONT COLOR X Y W H
  !insertmacro A_Px ${X} $R1
  !insertmacro A_Px ${Y} $R2
  !insertmacro A_Px ${W} $R3
  !insertmacro A_Px ${H} $R4
  IntOp $R3 $R1 + $R3
  IntOp $R4 $R2 + $R4
  System::Call '*(i $R1, i $R2, i $R3, i $R4) p.r6'
  System::Call 'gdi32::SelectObject(p r2, p ${FONT}) p.r7'
  System::Call 'gdi32::SetTextColor(p r2, i ${COLOR})'
  System::Call 'user32::DrawTextW(p r2, w "${TEXT}", i -1, p r6, i 0x810)'
  System::Call 'gdi32::SelectObject(p r2, p r7)'
  System::Free $6
!macroend

; checkbox with our words' color: Windows draws a themed one's words in black
!macro A_Colors HWND
  ${If} $A_HighContrast = 0
    System::Call 'uxtheme::SetWindowTheme(p ${HWND}, w " ", w " ")'
    SetCtlColors ${HWND} ${A_TEXT} ${A_GROUND}
  ${EndIf}
!macroend

!macro A_SetText HWND TEXT
  SendMessage ${HWND} ${WM_SETTEXT} 0 "STR:${TEXT}"
!macroend

; what installer and uninstaller both need
!macro A_COMMON UN
Function ${UN}AuroraGuiInit
  StrCpy $A_OnDone 0

  ; HIGHCONTRASTW, flag HCF_HIGHCONTRASTON
  System::Call '*(i 12, i 0, p 0) p.r1'
  System::Call 'user32::SystemParametersInfoW(i 0x42, i 12, p r1, i 0)'
  System::Call '*$1(i, i .r2)'
  System::Free $1
  IntOp $A_HighContrast $2 & 1

  System::Call 'user32::GetDpiForWindow(p $HWNDPARENT) i .s'
  Pop $A_Dpi
  ${If} $A_Dpi < 96
    StrCpy $A_Dpi 96
  ${EndIf}
  !insertmacro A_Font $A_Font 13 400
  !insertmacro A_Font $A_ButtonFont 14 600
  !insertmacro A_Font $A_BigFont 48 600
  !insertmacro A_Font $A_MidFont 28 600
  !insertmacro A_Font $A_SubFont 17 400

  ; the window: 720x450 inside its frame, in the middle of the work area
  System::Call '*(i, i, i, i) p.r1'
  System::Call 'user32::GetWindowRect(p $HWNDPARENT, p r1)'
  System::Call '*$1(i .r2, i .r3, i .r4, i .r5)'
  System::Call 'user32::GetClientRect(p $HWNDPARENT, p r1)'
  System::Call '*$1(i, i, i .r6, i .r7)'
  IntOp $4 $4 - $2
  IntOp $4 $4 - $6
  IntOp $5 $5 - $3
  IntOp $5 $5 - $7
  !insertmacro A_Px 720 $R1
  !insertmacro A_Px 450 $R2
  IntOp $4 $4 + $R1
  IntOp $5 $5 + $R2
  System::Call 'user32::SystemParametersInfoW(i 0x30, i 0, p r1, i 0)'
  System::Call '*$1(i .r2, i .r3, i .r6, i .r7)'
  System::Free $1
  IntOp $6 $6 - $2
  IntOp $6 $6 - $4
  IntOp $6 $6 / 2
  IntOp $2 $2 + $6
  IntOp $7 $7 - $3
  IntOp $7 $7 - $5
  IntOp $7 $7 / 2
  IntOp $3 $3 + $7
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i r2, i r3, i r4, i r5, i 0x14)'

  StrCpy $A_Scene 0
  ${If} $A_HighContrast = 0
    ; a dark title bar; Windows before 10 20H1 leaves it as it is
    System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 20, *i 1, i 4)'
    SetCtlColors $HWNDPARENT ${A_TEXT} ${A_GROUND}
    InitPluginsDir
    File "/oname=$PLUGINSDIR\scene.jpg" "${TAURIDIR}\installer\scene.jpg"
    System::Call '*(i 1, p 0, i 0, i 0) p.r1'
    System::Call 'gdiplus::GdiplusStartup(*p .r2, p r1, p 0)'
    System::Free $1
    System::Call 'gdiplus::GdipLoadImageFromFile(w "$PLUGINSDIR\scene.jpg", *p .r3)'
    ; as a plain Windows bitmap, so that pages draw it, and their words on it, with GDI alone
    System::Call 'gdiplus::GdipCreateHBITMAPFromBitmap(p r3, *p .r4, i 0xFF050609)'
    System::Call 'gdiplus::GdipDisposeImage(p r3)'
    StrCpy $A_Scene $4
  ${EndIf}
FunctionEnd

; The window's own buttons, on every page: hides MUI's header, lines, branding and "Back", and puts the
; main button (1) at the right with the quiet one (2) beside it. $A_Dialog is the page, made as wide as the window.
Function ${UN}AuroraChrome
  ${ForEach} $1 1034 1039 + 1
    GetDlgItem $0 $HWNDPARENT $1
    ShowWindow $0 0
  ${Next}
  GetDlgItem $0 $HWNDPARENT 3
  ShowWindow $0 0
  GetDlgItem $0 $HWNDPARENT 1028
  ShowWindow $0 0
  GetDlgItem $0 $HWNDPARENT 1045
  ShowWindow $0 0
  GetDlgItem $0 $HWNDPARENT 1046
  ShowWindow $0 0
  GetDlgItem $0 $HWNDPARENT 1256
  ShowWindow $0 0

  GetDlgItem $0 $HWNDPARENT 1
  !insertmacro A_Place $0 546 394 150 36
  SendMessage $0 ${WM_SETFONT} $A_Font 1
  ShowWindow $0 5
  GetDlgItem $1 $HWNDPARENT 2
  !insertmacro A_Place $1 424 394 110 36
  SendMessage $1 ${WM_SETFONT} $A_Font 1
  ShowWindow $1 5

  !insertmacro A_Place $A_Dialog 0 0 720 378
  ${If} $A_HighContrast = 0
    System::Call 'uxtheme::SetWindowTheme(p r0, w "DarkMode_Explorer", p 0)'
    System::Call 'uxtheme::SetWindowTheme(p r1, w "DarkMode_Explorer", p 0)'
    ; the ground behind their rounded corners
    SetCtlColors $0 ${A_TEXT} ${A_GROUND}
    SetCtlColors $1 ${A_TEXT} ${A_GROUND}
    SetCtlColors $A_Dialog ${A_TEXT} ${A_GROUND}
  ${EndIf}
FunctionEnd

; The top of a page: the picture (1440x600) with $A_Title (in $A_TitleFont) and $A_Sub on it.
Function ${UN}AuroraHeading
  ${If} $A_HighContrast = 1
    !insertmacro A_Control $A_Picture STATIC 0x50000000 0 "$A_Title" 40 48 640 76
    SendMessage $A_Picture ${WM_SETFONT} $A_TitleFont 1
    !insertmacro A_Control $0 STATIC 0x50000000 0 "$A_Sub" 40 132 640 60
    Return
  ${EndIf}

  !insertmacro A_Px 720 $R5
  !insertmacro A_Px 300 $R6
  System::Call 'user32::GetDC(p 0) p.r1'
  System::Call 'gdi32::CreateCompatibleDC(p r1) p.r2'
  System::Call 'gdi32::CreateCompatibleBitmap(p r1, i $R5, i $R6) p.r3'
  System::Call 'user32::ReleaseDC(p 0, p r1)'
  System::Call 'gdi32::SelectObject(p r2, p r3) p.r4'
  ; the 1440x600 picture, scaled down smoothly (HALFTONE, which wants the brush origin set)
  System::Call 'gdi32::CreateCompatibleDC(p r2) p.r5'
  System::Call 'gdi32::SelectObject(p r5, p $A_Scene) p.r8'
  System::Call 'gdi32::SetStretchBltMode(p r2, i 4)'
  System::Call 'gdi32::SetBrushOrgEx(p r2, i 0, i 0, p 0)'
  System::Call 'gdi32::StretchBlt(p r2, i 0, i 0, i $R5, i $R6, p r5, i 0, i 0, i 1440, i 600, i 0x00CC0020)'
  System::Call 'gdi32::SelectObject(p r5, p r8)'
  System::Call 'gdi32::DeleteDC(p r5)'
  System::Call 'gdi32::SetBkMode(p r2, i 1)'
  !insertmacro A_Draw "$A_Title" $A_TitleFont ${A_TEXT_BGR} 40 48 640 76
  !insertmacro A_Draw "$A_Sub" $A_SubFont ${A_SOFT_BGR} 40 130 440 60
  System::Call 'gdi32::SelectObject(p r2, p r4)'
  System::Call 'gdi32::DeleteDC(p r2)'

  ; SS_BITMAP
  !insertmacro A_Control $A_Picture STATIC 0x5000000E 0 "" 0 0 720 300
  SendMessage $A_Picture 0x172 0 $3
  ; Readers do not hear a picture's name: the words once more, in a label one pixel large, in the ground's color
  !insertmacro A_Control $0 STATIC 0x50000000 0 "$A_Title. $A_Sub" 0 377 1 1
  SetCtlColors $0 ${A_GROUND} ${A_GROUND}
FunctionEnd

; The working page, installing and removing: the picture, the bar and NSIS's status line under it, which also
; says why when something fails. A successful run goes on to the last page by itself.
Function ${UN}AuroraWorking
  SetAutoClose true
  FindWindow $A_Dialog "#32770" "" $HWNDPARENT
  Call ${UN}AuroraChrome
  GetDlgItem $0 $HWNDPARENT 1
  ShowWindow $0 0
  StrCpy $A_TitleFont $A_MidFont
  Call ${UN}AuroraHeading
  GetDlgItem $0 $A_Dialog 1006
  !insertmacro A_Place $0 40 342 640 22
  SendMessage $0 ${WM_SETFONT} $A_Font 1
  ${If} $A_HighContrast = 0
    SetCtlColors $0 ${A_SOFT} ${A_GROUND}
  ${EndIf}
  GetDlgItem $0 $A_Dialog 1027
  ShowWindow $0 0
  GetDlgItem $0 $A_Dialog 1016
  ShowWindow $0 0
  GetDlgItem $0 $A_Dialog 1004
  !insertmacro A_Place $0 40 322 640 8
  ${If} $A_HighContrast = 0
    System::Call 'uxtheme::SetWindowTheme(p r0, w " ", w " ")'
    SendMessage $0 0x409 0 ${A_LIT_BGR}
    SendMessage $0 0x2001 0 0x00302A2A
  ${EndIf}
FunctionEnd

; The main button, filled with the light the app marks things with: its words are drawn into a picture
; the button shows inside its own frame. It keeps its text, for Enter, the focus ring and readers.
Function ${UN}AuroraMainLook
  ${IfThen} $A_HighContrast = 1 ${|} Return ${|}
  GetDlgItem $0 $HWNDPARENT 1
  System::Call 'user32::GetWindowTextW(p r0, w .r9, i 80)'
  !insertmacro A_Px 142 $R3
  !insertmacro A_Px 28 $R4
  System::Call 'user32::GetDC(p 0) p.r1'
  System::Call 'gdi32::CreateCompatibleDC(p r1) p.r2'
  System::Call 'gdi32::CreateCompatibleBitmap(p r1, i $R3, i $R4) p.r3'
  System::Call 'user32::ReleaseDC(p 0, p r1)'
  System::Call 'gdi32::SelectObject(p r2, p r3) p.r4'
  System::Call '*(i 0, i 0, i $R3, i $R4) p.r6'
  System::Call 'gdi32::CreateSolidBrush(i ${A_LIT_BGR}) p.r5'
  System::Call 'user32::FillRect(p r2, p r6, p r5)'
  System::Call 'gdi32::DeleteObject(p r5)'
  System::Call 'gdi32::SetBkMode(p r2, i 1)'
  System::Call 'gdi32::SetTextColor(p r2, i ${A_GROUND_BGR})'
  System::Call 'gdi32::SelectObject(p r2, p $A_ButtonFont) p.r7'
  ; centered both ways, one line
  System::Call 'user32::DrawTextW(p r2, w r9, i -1, p r6, i 0x825)'
  System::Call 'gdi32::SelectObject(p r2, p r7)'
  System::Call 'gdi32::SelectObject(p r2, p r4)'
  System::Call 'gdi32::DeleteDC(p r2)'
  System::Free $6
  ; GWL_STYLE, BS_BITMAP, BM_SETIMAGE
  System::Call 'user32::GetWindowLongW(p r0, i -16) i.r8'
  IntOp $8 $8 | 0x80
  System::Call 'user32::SetWindowLongW(p r0, i -16, i r8)'
  SendMessage $0 0xF7 0 $3
FunctionEnd

Function ${UN}AuroraFocusMain
  Call ${UN}AuroraMainLook
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $HWNDPARENT ${WM_NEXTDLGCTL} $0 1
FunctionEnd
!macroend

!insertmacro A_COMMON ""
!insertmacro A_COMMON "un."

; ---------- installer ----------

; What is installed already, found the way PageReinstall (pages\reinstall.nsh) finds it
Function AuroraDetect
  StrCpy $A_Installed 0
  Call FindWixInstall
  ${If} $WixSearchResult != ""
    StrCpy $WixUninstallKey "$WixSearchResult"
    ReadRegStr $ExistingVersion HKLM "$WixUninstallKey" "DisplayVersion"
  ${Else}
    ReadRegStr $0 SHCTX "${UNINSTKEY}" ""
    ReadRegStr $1 SHCTX "${UNINSTKEY}" "UninstallString"
    ${IfThen} "$0$1" == "" ${|} Return ${|}
    ReadRegStr $ExistingVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${EndIf}
  StrCpy $A_Installed 1
  nsis_tauri_utils::SemverCompare "${VERSION}" $ExistingVersion
  Pop $VersionCompareResult
FunctionEnd

Function AuroraStart
  ; passive: Tauri's page runs as it always did (it shows no window then)
  ${If} $PassiveMode = 1
    Call PageReinstall
    Abort
  ${EndIf}
  Call AuroraDetect

  nsDialogs::Create 1018
  Pop $A_Dialog
  ${IfThen} $A_Dialog == error ${|} Abort ${|}
  Call AuroraChrome

  StrCpy $A_FolderLink 0
  StrCpy $A_PathEdit 0
  GetDlgItem $0 $HWNDPARENT 1
  ${If} $A_Installed = 0
    StrCpy $A_TitleFont $A_BigFont
    StrCpy $A_Title "${PRODUCTNAME}"
    StrCpy $A_Sub "Every album has its own northern lights."
    !insertmacro A_SetText $0 "Install"
  ${Else}
    StrCpy $A_TitleFont $A_MidFont
    StrCpy $A_Title "${PRODUCTNAME} $ExistingVersion is on this computer"
    StrCpy $A_Sub "Your library and your music files stay."
    ${If} $VersionCompareResult = 0
      !insertmacro A_SetText $0 "Install again"
    ${ElseIf} $VersionCompareResult = -1
      ${WordFind} "${VERSION}" "." "+1" $1
      ${WordFind} "${VERSION}" "." "+2" $2
      !insertmacro A_SetText $0 "Go back to $1.$2"
    ${Else}
      !insertmacro A_SetText $0 "Update"
    ${EndIf}
  ${EndIf}
  Call AuroraHeading

  ${If} $A_Installed = 0
    ${NSD_CreateLink} 0 0 0 0 "Choose the folder"
    Pop $A_FolderLink
    !insertmacro A_Place $A_FolderLink 40 324 130 22
    SendMessage $A_FolderLink ${WM_SETFONT} $A_Font 1
    ${If} $A_HighContrast = 0
      SetCtlColors $A_FolderLink 9AE8C4 ${A_GROUND}
    ${EndIf}
    ${NSD_OnClick} $A_FolderLink AuroraChooseFolder

    ; hidden until asked for: the path, "Browse" and the space
    ${NSD_CreateText} 0 0 0 0 "$INSTDIR"
    Pop $A_PathEdit
    !insertmacro A_Place $A_PathEdit 40 316 510 26
    SendMessage $A_PathEdit ${WM_SETFONT} $A_Font 1
    ${NSD_CreateButton} 0 0 0 0 "Browse"
    Pop $A_Browse
    !insertmacro A_Place $A_Browse 564 314 116 30
    SendMessage $A_Browse ${WM_SETFONT} $A_Font 1
    ${NSD_OnClick} $A_Browse AuroraBrowse
    ${NSD_CreateLabel} 0 0 0 0 ""
    Pop $A_Space
    !insertmacro A_Place $A_Space 40 350 640 20
    SendMessage $A_Space ${WM_SETFONT} $A_Font 1
    ${If} $A_HighContrast = 0
      System::Call 'uxtheme::SetWindowTheme(p $A_Browse, w "DarkMode_Explorer", p 0)'
      SetCtlColors $A_Browse ${A_TEXT} ${A_GROUND}
      SetCtlColors $A_PathEdit ${A_TEXT} 14161B
      SetCtlColors $A_Space ${A_TEXT} ${A_GROUND}
    ${EndIf}
    ShowWindow $A_PathEdit 0
    ShowWindow $A_Browse 0
    ShowWindow $A_Space 0
    ${NSD_OnChange} $A_PathEdit AuroraPathChanged
  ${Else}
    ; PageLeaveReinstall asks this box what to do: ticked is "add/reinstall" for the same version, and for
    ; another one "do not uninstall", which is unticked. Where downgrading over is not allowed, it uninstalls.
    ${NSD_CreateCheckbox} 0 0 0 0 ""
    Pop $ReinstallFirstOption
    ShowWindow $ReinstallFirstOption 0
    EnableWindow $ReinstallFirstOption 0
    ${If} $VersionCompareResult = 0
      ${NSD_Check} $ReinstallFirstOption
    ${EndIf}
    !if "${ALLOWDOWNGRADES}" == "false"
      ${If} $VersionCompareResult = -1
        ${NSD_Check} $ReinstallFirstOption
      ${EndIf}
    !endif
  ${EndIf}

  Call AuroraFocusMain
  nsDialogs::Show
FunctionEnd

Function AuroraChooseFolder
  Pop $0
  ShowWindow $A_FolderLink 0
  ShowWindow $A_PathEdit 5
  ShowWindow $A_Browse 5
  ShowWindow $A_Space 5
  Call AuroraShowSpace
  SendMessage $HWNDPARENT ${WM_NEXTDLGCTL} $A_PathEdit 1
FunctionEnd

Function AuroraShowSpace
  ; ESTIMATEDSIZE is in KB
  IntOp $1 ${ESTIMATEDSIZE} + 1023
  IntOp $1 $1 / 1024
  ${NSD_GetText} $A_PathEdit $0
  ${GetRoot} $0 $2
  StrCpy $3 ""
  ${If} $2 != ""
    ${DriveSpace} "$2\" "/D=F /S=M" $3
  ${EndIf}
  ${If} $3 == ""
    !insertmacro A_SetText $A_Space "Space needed: $1 MB"
  ${Else}
    !insertmacro A_SetText $A_Space "Space needed: $1 MB. Free on this drive: $3 MB"
  ${EndIf}
FunctionEnd

Function AuroraPathChanged
  Pop $0
  Call AuroraShowSpace
FunctionEnd

Function AuroraBrowse
  Pop $0
  ${NSD_GetText} $A_PathEdit $0
  nsDialogs::SelectFolderDialog "Choose the folder" "$0"
  Pop $0
  ${If} $0 != error
    ; the program gets a folder of its own inside the chosen one
    StrCpy $1 $0 1 -1
    ${IfThen} $1 == "\" ${|} StrCpy $0 $0 -1 ${|}
    ${GetFileName} $0 $1
    ${IfThen} $1 != "${PRODUCTNAME}" ${|} StrCpy $0 "$0\${PRODUCTNAME}" ${|}
    ${NSD_SetText} $A_PathEdit $0
  ${EndIf}
FunctionEnd

Function AuroraStartLeave
  ${If} $A_PathEdit <> 0
    ${NSD_GetText} $A_PathEdit $0
    ${GetRoot} $0 $1
    ${If} $1 == ""
      MessageBox MB_ICONEXCLAMATION "Choose a folder with its drive, such as C:\Aurora."
      Abort
    ${EndIf}
    StrCpy $INSTDIR $0
  ${EndIf}
  ; as MUI's folder page did: no installing onto a drive without the room
  ${If} $A_Installed = 0
    ${GetRoot} $INSTDIR $1
    ${DriveSpace} "$1\" "/D=F /S=K" $2
    ${If} $2 != ""
    ${AndIf} $2 < ${ESTIMATEDSIZE}
      MessageBox MB_ICONEXCLAMATION "There is not enough space on that drive."
      Abort
    ${EndIf}
  ${EndIf}
  ${If} $A_Installed = 1
    Call PageLeaveReinstall
  ${EndIf}
FunctionEnd

Function AuroraInstShow
  StrCpy $A_Title "Installing ${PRODUCTNAME}"
  ${If} $UpdateMode = 1
    StrCpy $A_Title "Updating ${PRODUCTNAME}"
  ${ElseIf} $A_Installed = 1
  ${AndIf} $VersionCompareResult = 1
    StrCpy $A_Title "Updating ${PRODUCTNAME}"
  ${EndIf}
  StrCpy $A_Sub ""
  Call AuroraWorking
FunctionEnd

Function AuroraDone
  Call SkipIfPassive
  nsDialogs::Create 1018
  Pop $A_Dialog
  ${IfThen} $A_Dialog == error ${|} Abort ${|}
  Call AuroraChrome
  StrCpy $A_TitleFont $A_BigFont
  StrCpy $A_Title "${PRODUCTNAME} is ready"
  StrCpy $A_Sub "Open it and choose your music folder."
  ${If} $A_Installed = 1
    StrCpy $A_Sub "Your library is as you left it."
  ${EndIf}
  Call AuroraHeading

  ${NSD_CreateCheckbox} 0 0 0 0 "Shortcut on the desktop"
  Pop $A_Check
  !insertmacro A_Place $A_Check 40 322 300 24
  SendMessage $A_Check ${WM_SETFONT} $A_Font 1
  !insertmacro A_Colors $A_Check
  ; ticked on a first install; over an installed Aurora only if the shortcut is there, so that one that was
  ; removed does not come back
  ${If} $A_Installed <> 1
  ${OrIf} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
    ${NSD_Check} $A_Check
  ${EndIf}
  StrCpy $A_OnDone 1

  GetDlgItem $0 $HWNDPARENT 1
  !insertmacro A_SetText $0 "Open ${PRODUCTNAME}"
  EnableWindow $0 1
  GetDlgItem $0 $HWNDPARENT 2
  !insertmacro A_SetText $0 "Close"
  EnableWindow $0 1
  Call AuroraFocusMain
  nsDialogs::Show
FunctionEnd

Function AuroraShortcutIfTicked
  ${NSD_GetState} $A_Check $0
  ${If} $0 = ${BST_CHECKED}
    Call CreateOrUpdateDesktopShortcut
  ${EndIf}
FunctionEnd

; "Open Aurora". Windows may take a long while over a new program, and this window must not stand still
; meanwhile (a press on its title bar then turns into a move that holds the mouse): the program is started
; through the shell, which returns at once and starts it as the signed-in person even from an elevated
; installer, and a timer closes the installer once Aurora's window is there.
Function AuroraDoneLeave
  ${If} $A_Waited == -1
    Return ; the timer's own press: the installer may go
  ${EndIf}
  ${If} $A_Waited != ""
    Abort
  ${EndIf}
  StrCpy $A_Waited 0
  GetDlgItem $0 $HWNDPARENT 1
  !insertmacro A_SetText $0 "Opening${U+2026}"
  EnableWindow $0 0
  GetDlgItem $0 $HWNDPARENT 2
  EnableWindow $0 0
  ; -1 (ASFW_ANY): the program started for us may come to the front
  System::Call 'user32::AllowSetForegroundWindow(i -1)'
  Exec '"$WINDIR\explorer.exe" "$INSTDIR\${MAINBINARYNAME}.exe"'
  ${NSD_CreateTimer} AuroraAwaited 200
  Abort
FunctionEnd

; every 200 ms; after 20 s the installer goes in any case
Function AuroraAwaited
  IntOp $A_Waited $A_Waited + 1
  FindWindow $0 "Tauri Window" "${PRODUCTNAME}"
  System::Call 'user32::IsWindowVisible(p r0) i.r1'
  ${If} $1 = 0
  ${AndIf} $A_Waited < 100
    Return
  ${EndIf}
  ${NSD_KillTimer} AuroraAwaited
  ; last: making the shortcut reads the new program
  Call AuroraShortcutIfTicked
  StrCpy $A_Waited -1
  SendMessage $HWNDPARENT 0x408 1 0 ; WM_NOTIFY_OUTER_NEXT
FunctionEnd

; "Close", Escape and the window's X on the last page still make the ticked shortcut
Function AuroraAbort
  ${If} $A_OnDone = 1
    Call AuroraShortcutIfTicked
  ${EndIf}
FunctionEnd

; ---------- uninstaller ----------

; instead of MUI's confirm page; sets what `Section Uninstall` reads
Function un.AuroraRemove
  Call un.SkipIfPassive
  nsDialogs::Create 1018
  Pop $A_Dialog
  ${IfThen} $A_Dialog == error ${|} Abort ${|}
  Call un.AuroraChrome
  StrCpy $A_TitleFont $A_BigFont
  StrCpy $A_Title "Remove ${PRODUCTNAME}?"
  StrCpy $A_Sub "Your music files stay on this computer."
  Call un.AuroraHeading

  ; BS_MULTILINE
  ${NSD_CreateCheckbox} 0 0 0 0 "Also delete my library: playlists, tags, history and covers. Music files stay."
  Pop $A_Check
  ${NSD_AddStyle} $A_Check 0x2000
  !insertmacro A_Place $A_Check 40 316 640 44
  SendMessage $A_Check ${WM_SETFONT} $A_Font 1
  !insertmacro A_Colors $A_Check
  ${If} $DeleteAppDataCheckboxState = 1 ; Pre-checked by `/DELETEAPPDATA`
    ${NSD_Check} $A_Check
  ${EndIf}

  GetDlgItem $0 $HWNDPARENT 1
  !insertmacro A_SetText $0 "Remove"
  Call un.AuroraFocusMain
  nsDialogs::Show
FunctionEnd

Function un.AuroraRemoveLeave
  ${NSD_GetState} $A_Check $DeleteAppDataCheckboxState
FunctionEnd

Function un.AuroraInstShow
  StrCpy $A_Title "Removing ${PRODUCTNAME}"
  StrCpy $A_Sub ""
  Call un.AuroraWorking
FunctionEnd

Function un.AuroraRemoved
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    Abort
  ${EndIf}
  nsDialogs::Create 1018
  Pop $A_Dialog
  ${IfThen} $A_Dialog == error ${|} Abort ${|}
  Call un.AuroraChrome
  StrCpy $A_TitleFont $A_MidFont
  StrCpy $A_Title "${PRODUCTNAME} is removed"
  ${If} $DeleteAppDataCheckboxState = 1
    StrCpy $A_Sub "Your library is deleted. Your music files stay."
  ${Else}
    StrCpy $A_Sub "Your library and your music files stay."
  ${EndIf}
  Call un.AuroraHeading
  GetDlgItem $0 $HWNDPARENT 2
  ShowWindow $0 0
  GetDlgItem $0 $HWNDPARENT 1
  !insertmacro A_SetText $0 "Close"
  EnableWindow $0 1
  Call un.AuroraFocusMain
  nsDialogs::Show
FunctionEnd
