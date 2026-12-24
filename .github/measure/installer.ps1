# Temporary: presses through the installer and times "Open Aurora". Not part of the final tree.
param($setup)
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text;
public class W {
  [DllImport("user32")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32")] public static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32")] public static extern IntPtr SendMessageTimeoutW(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint t, out IntPtr r);
  [DllImport("user32", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowW(string c, string t);
  [DllImport("user32")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32")] public static extern IntPtr GetForegroundWindow();
}
"@
function TextOf($h) { $s = New-Object Text.StringBuilder 200; [void][W]::GetWindowTextW($h, $s, 200); $s.ToString() }
$p = Start-Process $setup -PassThru
$end = (Get-Date).AddMinutes(3)
while ($true) {
  if ((Get-Date) -gt $end) { throw "the installer's last page never came; button says '$(TextOf $b)'" }
  Start-Sleep -Milliseconds 700
  $p.Refresh(); $h = $p.MainWindowHandle
  if ($h -eq 0) { continue }
  $b = [W]::GetDlgItem($h, 1)
  if ((TextOf $b) -like "Open *") { break }
  if ([W]::IsWindowEnabled($b)) { [void][W]::PostMessageW($h, 0x111, [IntPtr]1, $b) }
}
Start-Sleep -Seconds 2
$r = [IntPtr]::Zero
$sw = [Diagnostics.Stopwatch]::StartNew()
[void][W]::PostMessageW($h, 0x111, [IntPtr]1, $b)
Start-Sleep -Milliseconds 5
[void][W]::SendMessageTimeoutW($h, 0, [IntPtr]::Zero, [IntPtr]::Zero, 0, 60000, [ref]$r)
$answered = $sw.ElapsedMilliseconds
$said = if ([W]::IsWindow($h)) { TextOf $b } else { "(closed)" }
$seen = $null; $gone = $null
while ($sw.ElapsedMilliseconds -lt 60000 -and ($null -eq $seen -or $null -eq $gone)) {
  $a = [W]::FindWindowW("Tauri Window", "Aurora")
  if ($null -eq $seen -and $a -ne 0 -and [W]::IsWindowVisible($a)) { $seen = $sw.ElapsedMilliseconds }
  if ($null -eq $gone -and -not [W]::IsWindow($h)) { $gone = $sw.ElapsedMilliseconds }
  Start-Sleep -Milliseconds 15
}
Start-Sleep -Seconds 1
$front = [W]::GetForegroundWindow() -eq [W]::FindWindowW("Tauri Window", "Aurora")
"RESULT installer: answers again after $answered ms, button '$said', Aurora's window after $seen ms, installer gone after $gone ms, Aurora in front: $front"
