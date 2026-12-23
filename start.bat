@echo off
chcp 65001 >nul
cd /d "%~dp0"
title MediaLinker Studio

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   [错误] 没有检测到 Node.js
  echo   请先到 https://nodejs.org 下载并安装 LTS 版本（18 或更高），然后重新双击本文件。
  echo.
  pause
  exit /b 1
)

echo.
echo   正在启动 MediaLinker Studio ...
echo   配置后台: http://localhost:8091/__admin
echo   关闭本窗口即停止服务（配置会自动保存）
echo.

start "" http://localhost:8091/__admin
node server.js

echo.
echo   服务已停止。
pause
