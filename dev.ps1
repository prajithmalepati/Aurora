# A development server and window. The server is a release build: without it a song takes 30 times as long to read.
# The server keeps its library in a scratch folder, never in your own.
$rust = Join-Path $PSScriptRoot 'rust'
$frontend = Join-Path $PSScriptRoot 'frontend'
$server = '$env:AURORA_DATA_DIR = Join-Path $env:TEMP aurora-dev; $env:AURORA_DB_PATH = Join-Path $env:AURORA_DATA_DIR aurora.db; New-Item -ItemType Directory -Force $env:AURORA_DATA_DIR | Out-Null; cargo run --release -p aurora_server'
Start-Process powershell -WorkingDirectory $rust -ArgumentList '-NoExit', '-Command', $server
Start-Process powershell -WorkingDirectory $frontend -ArgumentList '-NoExit', '-Command', 'npm run dev'
