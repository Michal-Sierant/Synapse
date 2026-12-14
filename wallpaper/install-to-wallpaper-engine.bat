@echo off
setlocal
echo ==========================================================
echo  Synapse Live Knowledge Graph - Wallpaper Engine Installer
echo ==========================================================

set "SRC=%~dp0"
set "TARGET="

for /f "tokens=2*" %%A in ('reg query "HKCU\Software\Valve\Steam" /v SteamPath 2^>nul') do (
    if exist "%%B\steamapps\common\wallpaper_engine\projects\myprojects" (
        set "TARGET=%%B\steamapps\common\wallpaper_engine\projects\myprojects\synapse-live-graph"
    )
)

if "%TARGET%"=="" (
    for %%D in (
        "C:\Program Files (x86)\Steam\steamapps\common\wallpaper_engine\projects\myprojects"
        "D:\SteamLibrary\steamapps\common\wallpaper_engine\projects\myprojects"
        "D:\Steam\steamapps\common\wallpaper_engine\projects\myprojects"
        "E:\SteamLibrary\steamapps\common\wallpaper_engine\projects\myprojects"
        "C:\Steam\steamapps\common\wallpaper_engine\projects\myprojects"
    ) do (
        if exist "%%~D" (
            set "TARGET=%%~D\synapse-live-graph"
        )
    )
)

if "%TARGET%"=="" (
    echo [!] Could not automatically find wallpaper_engine\projects\myprojects.
    echo Copy the contents of %SRC% manually to:
    echo   ...\Steam\steamapps\common\wallpaper_engine\projects\myprojects\synapse-live-graph\
    pause
    exit /b 1
)

if not exist "%TARGET%" mkdir "%TARGET%"
xcopy "%SRC%index.html" "%TARGET%\" /Y >nul
xcopy "%SRC%project.json" "%TARGET%\" /Y >nul
xcopy "%SRC%preview.jpg" "%TARGET%\" /Y >nul
xcopy "%SRC%style.css" "%TARGET%\" /Y >nul
xcopy "%SRC%wallpaper.bundle.js" "%TARGET%\" /Y >nul

echo.
echo [OK] Wallpaper installed to Wallpaper Engine My Projects folder:
echo      %TARGET%
echo.
echo Open Wallpaper Engine -^> Installed tab (or Editor -^> My Projects)
echo and select "Synapse - Live Knowledge Graph"!
echo.
pause
