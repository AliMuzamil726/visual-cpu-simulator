@echo off
setlocal EnableExtensions
title Visual CPU - Live Data Flow Simulator
cd /d "%~dp0"

echo ============================================================
echo   Visual CPU - See Inside The Processor
echo ============================================================
echo.

rem ---------- Check Python ----------
where python >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Python nahi mila!
    echo         Pehle Python install karo: https://www.python.org/downloads/
    echo         Install karte waqt "Add python.exe to PATH" lazmi tick karna.
    echo.
    pause
    exit /b 1
)

rem ---------- Check Node.js ----------
where npm >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js / npm nahi mila!
    echo         Pehle Node.js LTS install karo: https://nodejs.org/
    echo.
    pause
    exit /b 1
)

rem ---------- Backend setup ----------
if not exist "backend\.venv\Scripts\python.exe" (
    echo [1/4] Backend virtual environment bana raha hoon...
    python -m venv backend\.venv
    if errorlevel 1 (
        echo [ERROR] Virtual environment nahi ban saka.
        pause
        exit /b 1
    )
)

echo [2/4] Backend libraries check/install kar raha hoon...
backend\.venv\Scripts\python.exe -m pip install --quiet --upgrade pip
backend\.venv\Scripts\python.exe -m pip install --quiet -r backend\requirements.txt
if errorlevel 1 (
    echo [ERROR] Backend libraries install nahi ho sakin. Internet check karo.
    pause
    exit /b 1
)

rem ---------- Frontend setup ----------
if not exist "frontend\node_modules" (
    echo [3/4] Frontend libraries install kar raha hoon ^(pehli dafa time lagega^)...
    pushd frontend
    call npm install
    if errorlevel 1 (
        echo [ERROR] npm install fail ho gaya. Internet check karo.
        popd
        pause
        exit /b 1
    )
    popd
) else (
    echo [3/4] Frontend libraries pehle se installed hain.
)

rem ---------- Start servers ----------
echo [4/4] Backend ^(port 8000^) aur Frontend ^(port 5173^) start kar raha hoon...
start "Visual CPU Backend (FastAPI)" /min cmd /c "cd /d %~dp0backend && .venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000"
start "Visual CPU Frontend (Vite)" /min cmd /c "cd /d %~dp0frontend && npm run dev"

echo Servers start ho rahe hain, 6 second intezar karo...
timeout /t 6 /nobreak >nul

start "" http://127.0.0.1:5173

echo.
echo ============================================================
echo   Visual CPU chal raha hai:  http://127.0.0.1:5173
echo   Backend API:               http://127.0.0.1:8000/api/health
echo.
echo   Band karne ke liye dono server windows band kar do
echo   ^(taskbar me minimized hain^).
echo ============================================================
echo.
pause
endlocal
