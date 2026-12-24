# Trial only: runs the installer the workflow made, photographs its pages, and checks what each way of running
# it leaves behind. Every line starting with PASS or FAIL is a check; the job fails if one failed.
param([string]$New, [string]$Old, [string]$Big)
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Drawing, System.Windows.Forms, UIAutomationClient, UIAutomationTypes
Add-Type @"
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public struct RECT { public int L, T, R, B; }
[StructLayout(LayoutKind.Sequential)] public struct GUI { public int size, flags; public IntPtr active, focus, capture, menu, move, caret; public RECT rc; }
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct HC { public int size, flags; public IntPtr scheme; }
public class W {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, Each f, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, StringBuilder l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GUI g);
  [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW")] public static extern bool Contrast(int action, int size, ref HC hc, int flags);
  public static string Text(IntPtr h) { var s = new StringBuilder(512); SendMessage(h, 0x0D, (IntPtr)512, s); return s.ToString(); }
  [DllImport("user32.dll", EntryPoint = "SendMessageW")] static extern IntPtr Send(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static bool Ticked(IntPtr h) { return Send(h, 0xF0, IntPtr.Zero, IntPtr.Zero) == (IntPtr)1; }
  public static string Class(IntPtr h) { var s = new StringBuilder(128); GetClassName(h, s, 128); return s.ToString(); }
  public static List<IntPtr> Tops(string title) {
    var all = new List<IntPtr>();
    EnumWindows((h, l) => { var s = new StringBuilder(128); GetWindowText(h, s, 128); if (IsWindowVisible(h) && s.ToString().TrimEnd() == title) all.Add(h); return true; }, IntPtr.Zero);
    return all;
  }
  public static List<IntPtr> Children(IntPtr p) { var all = new List<IntPtr>(); EnumChildWindows(p, (h, l) => { all.Add(h); return true; }, IntPtr.Zero); return all; }
  public static IntPtr Focus(IntPtr window) {
    uint pid; var g = new GUI(); g.size = Marshal.SizeOf(g);
    GetGUIThreadInfo(GetWindowThreadProcessId(window, out pid), ref g); return g.focus;
  }
}
"@
New-Item -ItemType Directory -Force shots | Out-Null
$script:failed = @()
function Check($ok, $what) { if ($ok) { Write-Host "PASS $what" } else { Write-Host "FAIL $what"; $script:failed += $what } }
$local = "$env:LOCALAPPDATA\Aurora"
$library = "$local\Aurora"
$web = "$env:LOCALAPPDATA\app.aurora.music"
$uninstKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Aurora'
$desktop = [Environment]::GetFolderPath('Desktop') + '\Aurora.lnk'
$menu = [Environment]::GetFolderPath('Programs') + '\Aurora.lnk'
$pin = "$env:APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\Aurora.lnk"
$shell = New-Object -ComObject WScript.Shell
function Target($lnk) { if (Test-Path $lnk) { $shell.CreateShortcut($lnk).TargetPath } else { '(none)' } }

function State($label) {
  Write-Host "---- state: $label"
  if (Test-Path $local) { Get-ChildItem -Recurse -File $local | ForEach-Object { "  file $($_.FullName.Substring($local.Length + 1)) $($_.Length)" } | Write-Host } else { Write-Host '  no install folder' }
  foreach ($l in $desktop, $menu, $pin) { Write-Host "  shortcut $l -> $(Target $l)" }
  if (Test-Path $uninstKey) { $k = Get-ItemProperty $uninstKey; foreach ($n in 'DisplayName', 'DisplayVersion', 'DisplayIcon', 'MainBinaryName', 'InstallLocation', 'UninstallString') { Write-Host "  registry $n = $($k.$n)" } } else { Write-Host '  no uninstall entry' }
  Write-Host "  library: $(Test-Path "$library\library.db")   web view data: $(Test-Path "$web\made-up.txt")"
  Write-Host "  running: $((Get-Process app, Aurora, aurora_server -ErrorAction SilentlyContinue | ForEach-Object Name) -join ' ')"
}
function MakeLibrary {
  New-Item -ItemType Directory -Force "$library\covers", $web | Out-Null
  Set-Content "$library\library.db" 'made up'; Set-Content "$library\covers\one.jpg" 'made up'; Set-Content "$web\made-up.txt" 'made up'
}
function StopAll { Get-Process app, Aurora, aurora_server, *setup*, Un, Un_*, Au_ -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 1 }

$title = 'Aurora Setup'
function Window { $all = [W]::Tops($title); if ($all.Count) { $all[0] } else { [IntPtr]::Zero } }
function Main($h) { $b = [W]::GetDlgItem($h, 1); if ([W]::IsWindowVisible($b) -and [W]::IsWindowEnabled($b)) { [W]::Text($b) } else { '' } }
# waits for a window whose main button says $button
function Page($button, $seconds = 60) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) { $h = Window; if ($h -ne [IntPtr]::Zero -and (Main $h) -eq $button) { Start-Sleep -Milliseconds 800; return $h }; Start-Sleep -Milliseconds 200 }
  $h = Window
  Check $false "page with main button '$button' came (window: $($h -ne [IntPtr]::Zero), its button: '$(if ($h -ne [IntPtr]::Zero) { Main $h })')"
  Get-Process | Where-Object { $_.ProcessName -match 'setup|Un_|Au_|uninstall' -or $_.MainWindowTitle -match 'Aurora' } | ForEach-Object { Write-Host "  process $($_.ProcessName) window '$($_.MainWindowTitle)'" }
  if ($h -ne [IntPtr]::Zero) { Shot "missing-$button" $h; [W]::Children($h) | Where-Object { [W]::IsWindowVisible($_) } | ForEach-Object { Write-Host "  child $([W]::Class($_)) '$([W]::Text($_))'" } }
  return $h
}
function Gone($seconds = 60) { $end = (Get-Date).AddSeconds($seconds); while ((Get-Date) -lt $end) { if ((Window) -eq [IntPtr]::Zero) { return $true }; Start-Sleep -Milliseconds 200 }; $false }
function Shot($name, $h) {
  if (!$h -or $h -eq [IntPtr]::Zero) { Write-Host "$name no window"; return }
  [W]::SetForegroundWindow($h) | Out-Null; Start-Sleep -Milliseconds 500
  $r = New-Object RECT; [W]::GetWindowRect($h, [ref]$r) | Out-Null
  if ($r.R -le $r.L) { Write-Host "$name the window had closed"; return }
  $b = New-Object Drawing.Bitmap ($r.R - $r.L), ($r.B - $r.T), ([Drawing.Imaging.PixelFormat]::Format24bppRgb); $g = [Drawing.Graphics]::FromImage($b)
  $g.CopyFromScreen($r.L, $r.T, 0, 0, $b.Size); $b.Save("$pwd/shots/$name.png"); Write-Host "shot $name $($b.Width)x$($b.Height)"
}
function Key($h, $keys) { [W]::SetForegroundWindow($h) | Out-Null; Start-Sleep -Milliseconds 300; [System.Windows.Forms.SendKeys]::SendWait($keys); Start-Sleep -Milliseconds 500 }
function Focused($h) { $f = [W]::Focus($h); "$([W]::Class($f)) '$([W]::Text($f))'" }
function Tabs($h, $n) { Write-Host "  focus at first: $(Focused $h)"; foreach ($i in 1..$n) { Key $h '{TAB}'; Write-Host "  Tab $i -> $(Focused $h)" } }
function Names($h) {
  [System.Windows.Automation.AutomationElement]::FromHandle($h).FindAll('Descendants', [System.Windows.Automation.Condition]::TrueCondition) |
    Where-Object { !$_.Current.IsOffscreen -and $_.Current.Name } | ForEach-Object { Write-Host "  reader: $($_.Current.ControlType.ProgrammaticName -replace 'ControlType\.') '$($_.Current.Name)'" }
}
function Run($exe, $argList) {
  $p = Start-Process $exe -ArgumentList $argList -PassThru
  if ($p.WaitForExit(120000)) { Write-Host "  '$argList' exit code $($p.ExitCode)"; $p.ExitCode } else { Check $false "'$argList' ended by itself"; $p.Kill(); -1 }
}
# the last page: its line, and whether "Shortcut on the desktop" is ticked
function CheckDone($h, $label, $line, $ticked) {
  $all = [W]::Children($h) | ForEach-Object { $_; [W]::Children($_) }
  Check ([bool]($all | Where-Object { [W]::Text($_) -match $line })) "$label : the last page says '$line'"
  $box = $all | Where-Object { [W]::Text($_) -eq 'Shortcut on the desktop' } | Select-Object -First 1
  Check ($box -and ([W]::Ticked($box) -eq $ticked)) "$label : shortcut box ticked: $ticked"
}
function CheckInstalled($label) {
  Check (Test-Path "$local\Aurora.exe") "$label : Aurora.exe is there"
  Check (!(Test-Path "$local\app.exe")) "$label : no app.exe"
  Check (Test-Path "$local\backend\aurora_server.exe") "$label : backend is there"
  Check ((Target $menu) -eq "$local\Aurora.exe") "$label : Start menu points at Aurora.exe"
  Check ((Get-ItemProperty $uninstKey).MainBinaryName -eq 'Aurora.exe') "$label : registry MainBinaryName"
  Check ((Get-ItemProperty $uninstKey).DisplayIcon -eq "`"$local\Aurora.exe`"") "$label : registry DisplayIcon"
}
function CheckRemoved($label, $libraryStays) {
  Check (!(Test-Path "$local\Aurora.exe") -and !(Test-Path "$local\uninstall.exe") -and !(Test-Path "$local\backend")) "$label : program files gone"
  Check (!(Test-Path $uninstKey)) "$label : uninstall entry gone"
  Check (!(Test-Path $menu) -and !(Test-Path $desktop)) "$label : shortcuts gone"
  Check ((Test-Path "$library\library.db") -eq $libraryStays -and (Test-Path "$library\covers\one.jpg") -eq $libraryStays) "$label : library $(if ($libraryStays) { 'stays' } else { 'is deleted' })"
  Check ((Test-Path "$web\made-up.txt") -eq $libraryStays) "$label : web view data $(if ($libraryStays) { 'stays' } else { 'is deleted' })"
}
Write-Host "installer sizes: release $((Get-Item $Old).Length), this one $((Get-Item $New).Length)"

Write-Host '==== 1. fresh install, by keyboard'
$title = 'Aurora Setup'
State 'before'
Start-Process $New
$h = Page 'Install'; Shot '01-start' $h; Names $h; Tabs $h 4
$heard = [System.Windows.Automation.AutomationElement]::FromHandle($h).FindAll('Descendants', [System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name }
Check ([bool]($heard -match 'Every album has its own northern lights')) 'readers get the words that are in the picture'
# Tab to the link and Enter: the folder row
foreach ($i in 1..4) { if ((Focused $h) -match 'Choose the folder') { break }; Key $h '{TAB}' }
Key $h ' '; Shot '02-folder' $h
foreach ($i in 1..6) { if ((Focused $h) -match "'Install'") { break }; Key $h '{TAB}' }
Key $h '{ENTER}'; Shot '03-working' (Window)
$h = Page 'Open Aurora' 120; Shot '04-done' $h; Names $h; Tabs $h 3
CheckDone $h 'fresh' 'choose your music folder' $true
foreach ($i in 1..4) { if ((Focused $h) -match 'Open Aurora') { break }; Key $h '{TAB}' }
Key $h '{ENTER}'
Check (Gone 20) 'Enter on the last page leaves'
Start-Sleep 5
State 'after'
CheckInstalled 'fresh'
Check ((Target $desktop) -eq "$local\Aurora.exe") 'fresh: desktop shortcut, box ticked'
Check ([bool](Get-Process Aurora -ErrorAction SilentlyContinue)) 'fresh: Open Aurora started it'
StopAll

Write-Host '==== 2. already installed: same, newer and older version on the start page; Escape leaves'
foreach ($case in @('2.2.0', 'Install again'), @('2.0.0', 'Update'), @('9.0.0', 'Go back to 2.2')) {
  Set-ItemProperty $uninstKey DisplayVersion $case[0]
  Start-Process $New
  $h = Page $case[1]; Shot "05-installed-$($case[0])" $h; if ($case[0] -eq '2.0.0') { Names $h; Tabs $h 3 }
  Key $h '{ESC}'; Check (Gone 15) "Escape leaves ($($case[1]))"; StopAll
}
Set-ItemProperty $uninstKey DisplayVersion '2.2.0'
Remove-Item $desktop
Start-Process $New; $h = Page 'Install again'; Key $h '{ENTER}'
$h = Page 'Open Aurora' 120; CheckDone $h 'install again, shortcut removed' 'as you left it' $false
Key $h '{ESC}'; Check (Gone 15) 'Escape leaves the last page'
State 'after install again, then Escape'
Check (!(Test-Path $desktop)) 'install again: a removed desktop shortcut stays removed'
CheckInstalled 'install again'
StopAll

Write-Host '==== 3. uninstall, box not ticked'
$title = 'Aurora Uninstall'
MakeLibrary; State 'before'
Start-Process "$local\uninstall.exe"
$h = Page 'Remove'; Shot '06-remove' $h; Names $h; Tabs $h 3
foreach ($i in 1..4) { if ((Focused $h) -match "'Remove'") { break }; Key $h '{TAB}' }
Key $h '{ENTER}'
$h = Page 'Close' 90; Shot '07-removed' $h; Key $h '{ENTER}'; Check (Gone 15) 'uninstaller closes'
State 'after'; CheckRemoved 'uninstall, box empty' $true
StopAll

Write-Host '==== 4. uninstall, box ticked'
Run $New '/S' | Out-Null
MakeLibrary; State 'before'
Start-Process "$local\uninstall.exe"
$h = Page 'Remove'
foreach ($i in 1..4) { if ((Focused $h) -match 'Also delete') { break }; Key $h '{TAB}' }
Key $h ' '; Shot '08-remove-ticked' $h
foreach ($i in 1..4) { if ((Focused $h) -match "'Remove'") { break }; Key $h '{TAB}' }
Key $h '{ENTER}'
$h = Page 'Close' 90; Shot '09-removed-library' $h; Key $h '{ENTER}'; Gone 15 | Out-Null
State 'after'; CheckRemoved 'uninstall, box ticked' $false
StopAll

Write-Host '==== 5. 2.1.0 installed and running, this one over it by hand'
$title = 'Aurora Setup'
Run $Old '/S' | Out-Null
MakeLibrary
New-Item -ItemType Directory -Force (Split-Path $pin) | Out-Null
$l = $shell.CreateShortcut($pin); $l.TargetPath = "$local\app.exe"; $l.Save()
Start-Process "$local\app.exe"; Start-Sleep 8
State 'before'
function Question { $end = (Get-Date).AddSeconds(30); while ((Get-Date) -lt $end) { $q = [W]::Tops($title) | Where-Object { [W]::Children($_) | Where-Object { [W]::Text($_) -match 'is running' } }; if ($q) { return @($q)[0] }; Start-Sleep -Milliseconds 200 } }
# first say no: the installer stops and shows what it did
Start-Process $New
$h = Page 'Update'; Shot '10-update' $h; Names $h; Key $h '{ENTER}'
$q = Question
Check ([bool]$q) 'by hand: asks before closing the running 2.1.0'
if ($q) { Shot '11-running' $q; Key $q '{ESC}' }
Start-Sleep 3; Shot '11-stopped' (Window)
$said = [W]::Children((Window)) | ForEach-Object { [W]::Children($_) } | Where-Object { [W]::IsWindowVisible($_) } | ForEach-Object { [W]::Text($_) }
Check ([bool]($said -match 'is running')) "by hand, saying no: the page says why ($($said -join ' | '))"
Check ((Test-Path "$local\app.exe") -and [bool](Get-Process app -ErrorAction SilentlyContinue)) 'by hand, saying no: 2.1.0 is still there and running'
Key (Window) '{ESC}'; Check (Gone 15) 'Escape leaves the stopped installer'
Get-Process *setup* -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process $New
$h = Page 'Update'; Key $h '{ENTER}'
$q = Question; if ($q) { Key $q '{ENTER}' }
$h = Page 'Open Aurora' 120; Shot '12-updated' $h
CheckDone $h 'update by hand, shortcut there' 'as you left it' $true
$b = [W]::GetDlgItem($h, 2); [W]::PostMessage($b, 0xF5, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null; Check (Gone 15) 'Close leaves'
State 'after'; CheckInstalled '2.1.0 updated by hand'
Check ((Get-ItemProperty $uninstKey).DisplayVersion -eq '2.2.0') 'by hand: registry says 2.2.0'
Check ((Target $desktop) -eq "$local\Aurora.exe") 'by hand: desktop shortcut points at Aurora.exe'
Check ((Target $pin) -eq "$local\Aurora.exe") 'by hand: taskbar pin points at Aurora.exe'
Check (Test-Path "$library\library.db") 'by hand: library stays'
StopAll; Run "$local\uninstall.exe" '/S' | Out-Null; Start-Sleep 5

Write-Host '==== 5b. 2.1.0 whose desktop shortcut was removed, this one over it by hand'
Run $Old '/S' | Out-Null
Remove-Item $desktop
Start-Process $New; $h = Page 'Update'; Key $h '{ENTER}'
$h = Page 'Open Aurora' 120; Shot '12b-updated-no-shortcut' $h
CheckDone $h 'update by hand, shortcut removed' 'as you left it' $false
$b = [W]::GetDlgItem($h, 1); [W]::PostMessage($b, 0xF5, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null; Gone 15 | Out-Null
Start-Sleep 3
CheckInstalled 'update by hand, shortcut removed'
Check (!(Test-Path $desktop)) 'update by hand: a removed desktop shortcut stays removed'
StopAll; Run "$local\uninstall.exe" '/S' | Out-Null; Start-Sleep 5

Write-Host '==== 6. and 7. the in-app update from 2.1.0: passive and silent'
foreach ($mode in '/P', '/S') {
  Run $Old '/S' | Out-Null
  MakeLibrary
  Start-Process "$local\app.exe"; Start-Sleep 8
  Get-Process app, aurora_server -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 2  # the updater makes the app leave
  State "before $mode"
  $p = Start-Process $New -ArgumentList "$mode /UPDATE /R /ARGS" -PassThru
  if ($mode -eq '/P') { $end = (Get-Date).AddSeconds(20); while ((Window) -eq [IntPtr]::Zero -and (Get-Date) -lt $end) { Start-Sleep -Milliseconds 100 }; Start-Sleep -Milliseconds 300; Shot '13-passive' (Window) }
  Check ($p.WaitForExit(120000) -and $p.ExitCode -eq 0) "$mode /UPDATE ended by itself with 0"
  Start-Sleep 5
  State "after $mode"; CheckInstalled "$mode update"
  Check ((Get-ItemProperty $uninstKey).DisplayVersion -eq '2.2.0') "$mode update: registry says 2.2.0"
  Check ((Target $desktop) -eq "$local\Aurora.exe") "$mode update: desktop shortcut points at Aurora.exe"
  Check ([bool](Get-Process Aurora -ErrorAction SilentlyContinue)) "$mode update: /R started Aurora"
  Check (Test-Path "$library\library.db") "$mode update: library stays"
  StopAll
  # an update of this version by this version keeps a shortcut the user deleted deleted
  Remove-Item $desktop
  Run $New "$mode /UPDATE" | Out-Null
  Check (!(Test-Path $desktop)) "$mode update: a deleted desktop shortcut stays deleted"
  StopAll; Run "$local\uninstall.exe" '/S' | Out-Null; Start-Sleep 5
  Check (Test-Path "$library\library.db") "$mode : silent uninstall keeps the library"
}

Write-Host '==== 8. silent uninstall with /DELETEAPPDATA, and with /UPDATE added'
Run $New '/S' | Out-Null; MakeLibrary
Run "$local\uninstall.exe" '/S /UPDATE /DELETEAPPDATA' | Out-Null; Start-Sleep 5
Check (Test-Path "$library\library.db") '/UPDATE never deletes the library'
Run $New '/S' | Out-Null
Run "$local\uninstall.exe" '/S /DELETEAPPDATA' | Out-Null; Start-Sleep 5
State 'after /S /DELETEAPPDATA'; CheckRemoved '/S /DELETEAPPDATA' $false

Write-Host '==== 8b. a folder of one''s own, typed into the field'
Run "$local\uninstall.exe" '/S' | Out-Null; Start-Sleep 3
$own = 'C:\Trial folder\Aurora'
Start-Process $New; $h = Page 'Install'
foreach ($i in 1..4) { if ((Focused $h) -match 'Choose the folder') { break }; Key $h '{TAB}' }
Key $h ' '; Key $h '^a'; Key $h $own; Shot '13b-own-folder' $h; Key $h '{ENTER}'
$h = Page 'Open Aurora' 120; Key $h '{ESC}'; Gone 15 | Out-Null
Check ((Test-Path "$own\Aurora.exe") -and (Target $menu) -eq "$own\Aurora.exe") "own folder: installed there ($(Target $menu))"
Check ((Target $desktop) -eq "$own\Aurora.exe") 'first install: Escape on the last page still makes the ticked shortcut'
StopAll; Run "$own\uninstall.exe" '/S' | Out-Null; Start-Sleep 5
Check (!(Test-Path "$own\Aurora.exe")) 'own folder: uninstalled'

Write-Host '==== 9. high contrast'
$hc = New-Object HC; $hc.size = [Runtime.InteropServices.Marshal]::SizeOf($hc)
[W]::Contrast(0x42, $hc.size, [ref]$hc, 0) | Out-Null; $before = $hc.flags
$hc.flags = $before -bor 1
Write-Host "  set: $([W]::Contrast(0x43, $hc.size, [ref]$hc, 3))"; Start-Sleep 8
Start-Process $New; $h = Page 'Install'; Shot '14-contrast' $h; Names $h; Key $h '{ESC}'; Gone 15 | Out-Null
$hc.flags = $before; [W]::Contrast(0x43, $hc.size, [ref]$hc, 3) | Out-Null; Start-Sleep 8
StopAll

Write-Host '==== 10. the pages at 150 % (a build that takes 144 dots per inch for granted)'
if ($Big) {
  try { Set-DisplayResolution -Width 1920 -Height 1080 -Force; Start-Sleep 3 } catch { Write-Host "  resolution: $_" }
  Start-Process $Big; $h = Page 'Install'; Shot '15-start-150' $h
  foreach ($i in 1..4) { if ((Focused $h) -match 'Choose the folder') { break }; Key $h '{TAB}' }
  Key $h ' '; Shot '16-folder-150' $h
  foreach ($i in 1..6) { if ((Focused $h) -match "'Install'") { break }; Key $h '{TAB}' }
  Key $h '{ENTER}'
  $h = Page 'Open Aurora' 120; Shot '17-done-150' $h; Key $h '{ESC}'; Gone 15 | Out-Null
  $title = 'Aurora Uninstall'
  Start-Process "$local\uninstall.exe"; $h = Page 'Remove'; Shot '18-remove-150' $h; Key $h '{ESC}'; Gone 15 | Out-Null
  StopAll; Run "$local\uninstall.exe" '/S' | Out-Null
}

Write-Host "==== $($script:failed.Count) failed"
$script:failed | ForEach-Object { Write-Host "  $_" }
exit [int]($script:failed.Count -gt 0)
