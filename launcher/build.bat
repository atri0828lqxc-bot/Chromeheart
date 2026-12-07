@echo off
setlocal
title ChromeHeart build
set "HERE=%~dp0"
rem REF 指向 WebView2 DLL 所在目录；默认用本目录（DLL 已随仓库附带）
set "REF=%~dp0"
set "OUT=%HERE%build\ChromeHeart.new.exe"

set "FW=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319"
if not exist "%FW%\csc.exe" set "FW=%WINDIR%\Microsoft.NET\Framework\v4.0.30319"
if not exist "%FW%\csc.exe" goto NOFWCSC
if not exist "%REF%\Microsoft.Web.WebView2.WinForms.dll" goto NODLL
if not exist "%HERE%AstrWebApp.cs" goto NOCS
if not exist "%HERE%build" mkdir "%HERE%build"

echo [1/3] compiling AstrWebApp.cs ...
"%FW%\csc.exe" /nologo /target:winexe /main:AstrWebApp /optimize+ /out:"%OUT%" /win32icon:"%HERE%ChromeHeart.ico" /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Net.dll /r:"%REF%\Microsoft.Web.WebView2.Core.dll" /r:"%REF%\Microsoft.Web.WebView2.WinForms.dll" "%HERE%AstrWebApp.cs"
if errorlevel 1 goto FAILCOMPILE

echo [2/3] backing up old exe ...
if not exist "%HERE%..\ChromeHeart.exe" goto SKIPREPLACE
if exist "%HERE%..\ChromeHeart.exe.bak" del "%HERE%..\ChromeHeart.exe.bak" >nul
copy /y "%HERE%..\ChromeHeart.exe" "%HERE%..\ChromeHeart.exe.bak" >nul

echo [3/3] replacing exe ...
copy /y "%OUT%" "%HERE%..\ChromeHeart.exe" >nul
if errorlevel 1 goto FAILCOPY
goto DONE

:SKIPREPLACE
echo [2/3] no ChromeHeart.exe next to repo root - build only (output: %OUT%)
echo [3/3] skipped.

:DONE

echo.
echo [ok] done. Put ChromeHeart.new.exe where you want it, and make sure Edge WebView2 Runtime is installed.
echo.
pause
exit /b 0

:NOFWCSC
echo [x] .NET Framework 4 compiler not found.
pause
exit /b 1

:NODLL
echo [x] WebView2 DLLs not found in %REF%
echo     Put this script on the machine that has ChromeHeart.exe, or edit REF= above.
pause
exit /b 1

:NOCS
echo [x] AstrWebApp.cs not found next to this script.
pause
exit /b 1

:FAILCOMPILE
echo.
echo [x] compile failed, see errors above.
pause
exit /b 1

:FAILCOPY
echo.
echo [!] could not replace the exe: ChromeHeart is probably running.
echo     Quit ChromeHeart first (including the tray icon), then run this script again.
echo     New exe already built at: %OUT%
pause
exit /b 1
