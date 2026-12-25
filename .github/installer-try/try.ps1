# The way of a listener: 2.1.0 with a library, the update as the app starts it, the update with an assistant connected,
# removing Aurora, putting it back, and the older version over the newer one.
param([ValidateSet('update', 'assistant', 'back', 'fresh')] $part)
$ErrorActionPreference = 'Stop'
$app = "$env:LOCALAPPDATA\Aurora"
$data = "$app\Aurora"
$server = "$app\backend\aurora_server.exe"
$old = (Get-ChildItem old -Recurse -Filter *setup.exe).FullName
$new = (Get-ChildItem new -Recurse -Filter *setup.exe).FullName
$newest = (Split-Path $new -Leaf) -replace '^Aurora_(.+)_x64-setup\.exe$', '$1'
New-Item -ItemType Directory -Force out | Out-Null
$script:failed = 0

function Check($name, $ok, $detail = '') {
  if ($ok) { "PASS  $name $detail" } else { "FAIL  $name $detail"; $script:failed++ }
}
function Setup($file, $arguments) {
  $p = Start-Process $file -ArgumentList $arguments -PassThru
  if (-not $p.WaitForExit(180000)) { $p.Kill(); return 'hung' }
  $p.ExitCode
}
# up to 2.1.0 the program was called app.exe
function Program { if (Test-Path "$app\Aurora.exe") { "$app\Aurora.exe" } else { "$app\app.exe" } }
function Version { "$(Split-Path (Program) -Leaf) $((Get-Item (Program)).VersionInfo.ProductVersion)" }
function Open { Start-Process (Program) }
function WaitFor($what, $seconds = 60) {
  for ($i = 0; $i -lt $seconds * 2 -and -not (& $what); $i++) { Start-Sleep -Milliseconds 500 }
}
function StopApp {
  Get-Process Aurora, app, aurora_server -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep 2
}
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace Try -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr h, int[] r);'
# whether the window's lower end, where the player is, lies above the taskbar
function Fits($name) {
  $h = (Get-Process Aurora, app -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -ne 0 | Select-Object -First 1).MainWindowHandle
  $r = New-Object int[] 4
  [Try.Win]::GetWindowRect($h, $r) | Out-Null
  $a = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
  Check $name ($r[3] -gt 0 -and $r[3] -le $a.Bottom + 8 -and $r[2] -le $a.Right + 8) "window $($r -join ' '), room $($a.Right)x$($a.Bottom)"
}
function Shot($name) {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $bmp.Save("$PWD\out\$name.png")
  $g.Dispose(); $bmp.Dispose()
}
# the installed server on its own, for one piece of work
function WithServer($work) {
  $env:AURORA_PORT = '8011'; $env:AURORA_TOKEN = 'try'
  $p = Start-Process $server -PassThru -WindowStyle Hidden -RedirectStandardError out\server.err -RedirectStandardOutput out\server.out
  Remove-Item Env:AURORA_PORT, Env:AURORA_TOKEN
  try {
    for ($i = 0; $i -lt 60; $i++) {
      try { Invoke-RestMethod http://127.0.0.1:8011/api/health | Out-Null; break } catch { Start-Sleep 1 }
    }
    & $work
  } finally { Stop-Process $p -Force; Start-Sleep 1 }
}
function Api($method, $path, $body) {
  $a = @{ Method = $method; Uri = "http://127.0.0.1:8011/api$path"; Headers = @{ 'X-Aurora-Token' = 'try' } }
  if ($body) { $a.Body = ConvertTo-Json $body -Depth 5; $a.ContentType = 'application/json' }
  Invoke-RestMethod @a
}
function Library {
  WithServer {
    $songs = (Api GET '/songs?limit=100').data
    $lists = (Api GET '/playlists').data
    $in = (Api GET "/playlists/$($lists[0].id)").data
    [pscustomobject]@{
      songs = ($songs | Sort-Object id | ForEach-Object { "$($_.id) $($_.title)" }) -join ', '
      lists = ($lists | ForEach-Object name) -join ', '
      inside = (@($in.songs) | ForEach-Object title) -join ', '
    } | ConvertTo-Json -Compress
  }
}
function Wave($path, $hz) {
  $rate = 8000; $n = $rate * 20
  $w = New-Object System.IO.BinaryWriter ([System.IO.File]::Create($path))
  $w.Write([Text.Encoding]::ASCII.GetBytes('RIFF')); $w.Write([int](36 + $n * 2)); $w.Write([Text.Encoding]::ASCII.GetBytes('WAVEfmt '))
  $w.Write([int]16); $w.Write([int16]1); $w.Write([int16]1); $w.Write([int]$rate); $w.Write([int]($rate * 2)); $w.Write([int16]2); $w.Write([int16]16)
  $w.Write([Text.Encoding]::ASCII.GetBytes('data')); $w.Write([int]($n * 2))
  for ($i = 0; $i -lt $n; $i++) { $w.Write([int16](8000 * [Math]::Sin(2 * [Math]::PI * $hz * $i / $rate))) }
  $w.Close()
}
# what an assistant does: starts the bridge and holds its input open
function Bridge {
  $i = New-Object System.Diagnostics.ProcessStartInfo $server, 'mcp'
  $i.UseShellExecute = $false; $i.RedirectStandardInput = $true; $i.RedirectStandardOutput = $true; $i.CreateNoWindow = $true
  [System.Diagnostics.Process]::Start($i)
}

if ($part -eq 'fresh') {
  '## someone new: no library, and a web view that never ran'
  Check 'it installs' ((Setup $new '/S') -eq 0) (Version)
  $clock = [Diagnostics.Stopwatch]::StartNew()
  Open; WaitFor { (Get-Process Aurora -ErrorAction SilentlyContinue).MainWindowHandle -ne 0 }
  "  a window after $($clock.ElapsedMilliseconds) ms"
  Fits 'the window fits as it opens'
  foreach ($s in 1, 3, 6, 10, 15, 25) {
    while ($clock.Elapsed.TotalSeconds -lt $s) { Start-Sleep -Milliseconds 100 }
    Shot "0-new-$s-s"
  }
  Fits 'and later too'
  Check 'the server runs' ($null -ne (Get-Process aurora_server -ErrorAction SilentlyContinue))
  StopApp
  Get-ChildItem "$env:LOCALAPPDATA\com.*aurora*", "$env:LOCALAPPDATA\app.aurora*" -Recurse -Filter *.log -ErrorAction SilentlyContinue | ForEach-Object { Copy-Item $_.FullName "out\$($_.Name)" }
  "$script:failed failed"
  exit $script:failed
}

'## 2.1.0 with a library'
Check 'the released version installs' ((Setup $old '/S') -eq 0) (Version)
$music = "$env:USERPROFILE\Music\Try"
New-Item -ItemType Directory -Force $music | Out-Null
Wave "$music\One.wav" 220; Wave "$music\Two.wav" 330; Wave "$music\Three.wav" 440
WithServer {
  Api POST '/scan' @{ folder_path = $music } | Out-Null
  for ($i = 0; $i -lt 30 -and @((Api GET '/songs?limit=100').data).Count -lt 3; $i++) { Start-Sleep 1 }
  $list = (Api POST '/playlists' @{ name = 'Evening' }).data.id
  foreach ($s in (Api GET '/songs?limit=100').data) { Api POST "/playlists/$list/songs" @{ song_id = $s.id } | Out-Null }
}
$before = Library
"library: $before"
Check 'the library lies where it is looked for' (Test-Path "$data\aurora.db")
Get-ChildItem $app | ForEach-Object { "  $($_.Name)" }
Open; WaitFor { (Get-Process app, Aurora -ErrorAction SilentlyContinue).MainWindowHandle -ne 0 }; Start-Sleep 6; Shot '1-released'
Check 'the released version runs' ($null -ne (Get-Process app, Aurora -ErrorAction SilentlyContinue))

if ($part -eq 'update') {
  '## the update as the app starts it, with Aurora open'
  $code = Setup $new '/P /R /UPDATE'
  Check 'the update goes through' ($code -eq 0) "$code $(Version)"
  Check 'the old program file is gone' (-not (Test-Path "$app\app.exe"))
  WaitFor { (Get-Process Aurora -ErrorAction SilentlyContinue).MainWindowHandle -ne 0 }; Start-Sleep 6; Shot '2-updated'
  Fits 'the window fits the screen'
  Check 'Aurora is open again' ($null -ne (Get-Process Aurora -ErrorAction SilentlyContinue))
  Check 'and so is its server' ($null -ne (Get-Process aurora_server -ErrorAction SilentlyContinue))
  Get-ChildItem $data | ForEach-Object { "  $($_.Name) $($_.Length)" }
  StopApp
  $after = Library
  "library: $after"
  Check 'songs, playlist and its songs are the same' ($after -eq $before)

}
if ($part -ne 'update') {
  Check 'the new version installs' ((Setup $new '/S') -eq 0) (Version)
}
if ($part -eq 'assistant') {
  '## the update with an assistant connected'
  $b = Bridge; Start-Sleep 2
  Check 'the bridge runs' (-not $b.HasExited)
  Remove-Item "$app\backend\*.txt" -ErrorAction SilentlyContinue
  $was = (Get-Item $server).LastWriteTime
  $code = Setup $new '/S /UPDATE'
  Check 'the update goes through' ($code -eq 0) "$code"
  "  the bridge is $(if ($b.HasExited) { 'ended' } else { 'still running' })"

  '## the update with an assistant that starts its bridge again at once'
  $again = Start-ThreadJob { param($exe, $stop)
    while (-not (Test-Path $stop)) {
      try {
        $i = New-Object System.Diagnostics.ProcessStartInfo $exe, 'mcp'
        $i.UseShellExecute = $false; $i.RedirectStandardInput = $true; $i.RedirectStandardOutput = $true; $i.CreateNoWindow = $true
        $p = [System.Diagnostics.Process]::Start($i); $p.WaitForExit()
      } catch { }
      Start-Sleep -Milliseconds 100
    }
  } -ArgumentList $server, "$PWD\stop"
  Start-Sleep 2
  $want = (Get-FileHash $server).Hash
  # an older server in its place shows whether the file is really replaced
  $code = Setup $old '/S /UPDATE'
  Check 'the older version over it ends well' ($code -eq 0) "$code"
  $code = Setup $new '/S /UPDATE'
  Check 'the update ends well' ($code -eq 0) "$code"
  Check 'the server is the new one' ((Get-FileHash $server).Hash -eq $want)
  Check 'and the app too' ((Version) -like "Aurora.exe $newest") (Version)

  '## removing Aurora with that assistant'
  Start-Process "$app\uninstall.exe" -ArgumentList '/S' -Wait
  for ($i = 0; $i -lt 30 -and (Test-Path "$app\uninstall.exe"); $i++) { Start-Sleep 1 }
  Start-Sleep 3
  $left = Get-ChildItem $app -Recurse -File -ErrorAction SilentlyContinue | Where-Object FullName -NotLike "$data\*" | ForEach-Object { $_.FullName.Substring($app.Length) }
  Check 'nothing of the program stays' (-not $left) ($left -join ', ')
  Check 'the library stays' (Test-Path "$data\aurora.db")
  New-Item -ItemType File "$PWD\stop" | Out-Null
  Start-Sleep 1; StopApp
  $again | Wait-Job -Timeout 20 | Out-Null
  Remove-Item "$app\backend" -Recurse -Force -ErrorAction SilentlyContinue

}
if ($part -eq 'back') {
  '## back again, and the older version over the newer library'
  Start-Process "$app\uninstall.exe" -ArgumentList '/S' -Wait
  WaitFor { -not (Test-Path "$app\uninstall.exe") } 30
  Check 'removed, with the library left' (-not (Test-Path "$app\Aurora.exe") -and (Test-Path "$data\aurora.db"))
  Check 'it installs again' ((Setup $new '/S') -eq 0) (Version)
  Get-ChildItem "$env:APPDATA", "$env:LOCALAPPDATA" -Recurse -Filter .window-state.json -ErrorAction SilentlyContinue | Remove-Item
  Open; WaitFor { (Get-Process Aurora -ErrorAction SilentlyContinue).MainWindowHandle -ne 0 }; Start-Sleep 6; Shot '4-first-start'
  Fits 'and fits at a first start'
  StopApp
  Check 'with the same library' ((Library) -eq $before)
  Check 'the older version installs over it' ((Setup $old '/S') -eq 0) (Version)
  Get-ChildItem $app -Filter *.exe | ForEach-Object { "  $($_.Name) $($_.VersionInfo.ProductVersion)" }
  if (Test-Path "$app\app.exe") { Start-Process "$app\app.exe" } else { Open }
  Start-Sleep 25; Shot '3-older-over-newer'
  if (Test-Path "$app\Aurora.exe") {
    Check 'the message is up, and Aurora with it' (@(Get-Process Aurora -ErrorAction SilentlyContinue).Count -gt 0)
    (New-Object -ComObject WScript.Shell).SendKeys('{ENTER}')
    for ($i = 0; $i -lt 15 -and (Get-Process Aurora -ErrorAction SilentlyContinue); $i++) { Start-Sleep 1 }
    Shot '3-after-ok'
    Check 'OK closes Aurora' (-not (Get-Process Aurora, aurora_server -ErrorAction SilentlyContinue)) "after $i s"
  }
  StopApp
  Setup $new '/S' | Out-Null
  Check 'and the newer one still has the library' ((Library) -eq $before)
  Get-ChildItem $data | ForEach-Object { "  $($_.Name) $($_.Length)" }

}

Get-ChildItem "$env:LOCALAPPDATA\com.*aurora*" -Recurse -Filter *.log -ErrorAction SilentlyContinue | ForEach-Object { Copy-Item $_.FullName "out\$($_.Name)" }
"$script:failed failed"
exit $script:failed
