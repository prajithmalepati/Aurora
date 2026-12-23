Start-Process powershell -ArgumentList '-NoExit', '-Command', 'cd rust; cargo run -p aurora_server'
Start-Process powershell -ArgumentList '-NoExit', '-Command', 'cd frontend; npm run dev'
