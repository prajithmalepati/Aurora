Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type @"
using System; using System.Runtime.InteropServices;
public struct RECT { public int L, T, R, B; }
public class W {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
}
"@
New-Item -ItemType Directory -Force shots | Out-Null
function Shot($name) {
  $h = [IntPtr]::Zero
  foreach ($t in 'Aurora Setup', 'Aurora Uninstall') { if ($h -eq [IntPtr]::Zero) { $h = [W]::FindWindow('#32770', $t) } }
  if ($h -eq [IntPtr]::Zero) { Write-Host "$name no window"; return $h }
  [W]::SetForegroundWindow($h) | Out-Null; Start-Sleep -Milliseconds 700
  $r = New-Object RECT; [W]::GetWindowRect($h, [ref]$r) | Out-Null
  foreach ($way in 'screen', 'window') {
    $b = New-Object Drawing.Bitmap ($r.R - $r.L), ($r.B - $r.T); $g = [Drawing.Graphics]::FromImage($b)
    try { if ($way -eq 'screen') { $g.CopyFromScreen($r.L, $r.T, 0, 0, $b.Size) } else { $dc = $g.GetHdc(); [W]::PrintWindow($h, $dc, 2) | Out-Null; $g.ReleaseHdc($dc) } } catch { Write-Host "$name $way $_" }
    $b.Save("$pwd/shots/$name-$way.png")
  }
  Write-Host "$name $($b.Width)x$($b.Height)"
  return $h
}
function Next($h) { [W]::PostMessage([W]::GetDlgItem($h, 1), 0xF5, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null }
$setup = (Get-ChildItem frontend/src-tauri/target/release/bundle/nsis/*.exe).FullName
Start-Process $setup; Start-Sleep 5
$h = Shot '1-welcome'; Next $h; Start-Sleep 2
$h = Shot '2-folder'; Next $h; Start-Sleep -Milliseconds 300
$h = Shot '3-installing'; Start-Sleep 25
$h = Shot '4-installed'; Next $h; Start-Sleep 2
$h = Shot '5-finish'
# without opening the app
[W]::PostMessage([W]::GetDlgItem($h, 2), 0xF5, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null; Start-Sleep 2
Get-Process Aurora* -ErrorAction SilentlyContinue | Stop-Process -Force
Get-Process *setup* -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process $setup; Start-Sleep 5
$h = Shot '6-again-welcome'; Next $h; Start-Sleep 2
$h = Shot '7-again'
Get-Process *setup* -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process "$env:LOCALAPPDATA\Aurora\uninstall.exe"; Start-Sleep 5
$h = Shot '8-uninstall'
Get-ChildItem shots | Select-Object Name, Length
