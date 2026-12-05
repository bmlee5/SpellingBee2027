@echo off
cd /d "%~dp0"
echo Starting Spelling Bee 2027 Pronouncer Console...
start "" cmd /c "timeout /t 2 /nobreak >nul && start http://127.0.0.1:8765"
".venv\Scripts\python.exe" -m uvicorn app.server:app --host 127.0.0.1 --port 8765
pause
