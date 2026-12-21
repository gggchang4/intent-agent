@echo off
setlocal
cd /d "%~dp0"
set "NODE_BIN=node.exe"
if exist "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" set "NODE_BIN=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
set "ENV_FILE=%~1"
if not defined ENV_FILE set "ENV_FILE=%CD%\.env"
if not defined AGENT1_PORT set "AGENT1_PORT=8766"
echo Agent 1 - http://127.0.0.1:%AGENT1_PORT%/
if exist "%ENV_FILE%" (
  "%NODE_BIN%" --env-file="%ENV_FILE%" demo/server.mjs
) else (
  echo Saved reports and local forecasts available. Drag an .env file onto this launcher to enable model inference.
  "%NODE_BIN%" demo/server.mjs
)
if errorlevel 1 pause
