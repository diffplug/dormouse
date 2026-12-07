@echo off
setlocal
rem PowerShell and cmd do not maintain an inherited POSIX PWD.
rem The CLI reads it for relative paths and new terminals.
set "PWD=%CD%"
if "%DORMOUSE_NODE%"=="" goto fallback
if "%DORMOUSE_CLI_JS%"=="" goto fallback
rem Under VS Code, DORMOUSE_NODE is the editor's Electron binary; it only
rem behaves as Node when ELECTRON_RUN_AS_NODE is set, which plain Node
rem ignores. Set it here rather than relying on the ambient env to carry it:
rem without it Electron launches its GUI, ignores the script, and exits 0 —
rem so `dor` would silently do nothing.
set "ELECTRON_RUN_AS_NODE=1"
rem `call :status` on node's own line: after a Ctrl+C, cmd asks "Terminate
rem batch job (Y/N)?" before it reads the next line, and the call clears
rem that, so the shell's prompt comes back. It carries node's status, which
rem `call` expands (%%) only once node has exited.
"%DORMOUSE_NODE%" "%DORMOUSE_CLI_JS%" %* & call :status %%ERRORLEVEL%%
rem Never move this into a ( ) block: cmd expands %ERRORLEVEL% when it parses
rem the block, before node runs, and `dor` would exit with a stale code.
exit /b %ERRORLEVEL%

:fallback
node "%~dp0\..\dist\dor.js" %* & call :status %%ERRORLEVEL%%
exit /b %ERRORLEVEL%

:status
exit /b %1
