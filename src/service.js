/* 服务控制：重启 / 关闭
 * 重启采用「进程内重启」：关闭监听 → 重新读取配置 → 重新监听。
 * 不依赖外部进程拉起，避免父进程退出时继任进程被一并回收（Windows 服务/沙箱常见），
 * 且「监听端口 / 监听网卡」改动同样能生效。
 * 若宿主未注册重启回调（兼容其他启动方式），才回退到拉起继任进程。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';
import { log } from './logger.js';

/** 是否运行在容器里（compose 的 restart 策略会影响「关闭」按钮的实际效果） */
export function isDocker() {
  if (process.env.ML_RUNTIME) return process.env.ML_RUNTIME === 'docker';
  if (process.platform === 'win32') return false;
  try { return fs.existsSync('/.dockerenv'); } catch { return false; }
}

const ENTRY = path.join(ROOT, 'server.js');
const RESTART_DELAY = 1500; // 回退方案：继任进程延迟监听，等旧进程释放端口
const EXIT_DELAY = 450;    // 延迟动作(ms)，留出时间把 HTTP 响应发回浏览器

let exitHandler = null;
let restartHandler = null;
let pending = null;

/** server.js 注册：优雅退出时关闭活动连接 */
export function registerExitHandler(fn) { exitHandler = fn; }
/** server.js 注册：进程内重启实现 */
export function registerRestartHandler(fn) { restartHandler = fn; }
export function getPendingAction() { return pending; }
export function resetPendingAction() { pending = null; }

function spawnDetached(env) {
  try {
    const child = spawn(process.execPath, [ENTRY], { cwd: ROOT, env, detached: true, stdio: 'ignore' });
    child.on('error', e => log('error', 'service', '拉起继任进程失败: ' + e.message));
    child.unref();
    return true;
  } catch (e) {
    log('error', 'service', '拉起继任进程异常: ' + e.message);
    return false;
  }
}
function spawnSuccessor() {
  const env = { ...process.env, MLS_RESTART_DELAY: String(RESTART_DELAY), MLS_RESTARTED: '1' };
  if (process.platform === 'win32') {
    try {
      const c = spawn('cmd.exe', ['/c', 'start', 'MediaLinker Studio', '/D', ROOT, process.execPath, ENTRY],
        { cwd: ROOT, env, detached: true, stdio: 'ignore', windowsHide: false });
      c.on('error', e => { log('warn', 'service', '新控制台启动失败，改用无窗口进程: ' + e.message); spawnDetached(env); });
      c.unref();
      return 'console';
    } catch (e) {
      log('warn', 'service', '新控制台启动异常，改用无窗口进程: ' + e.message);
      return spawnDetached(env) ? 'detached' : 'failed';
    }
  }
  return spawnDetached(env) ? 'detached' : 'failed';
}
function doExit() {
  setTimeout(() => {
    try { exitHandler?.(); } catch { /* ignore */ }
    try { log('info', 'service', '进程退出'); } catch { /* ignore */ }
    process.exit(0);
  }, EXIT_DELAY);
}

export function restartService() {
  if (pending) return { ok: true, message: `已有${pending === 'restart' ? '重启' : '关闭'}任务在进行中` };
  pending = 'restart';
  log('warn', 'service', '收到重启请求，正在重载服务…');

  if (restartHandler) {
    setTimeout(async () => {
      try { await restartHandler(); log('info', 'service', '重启完成'); }
      catch (e) { log('error', 'service', '重启失败: ' + (e.stack || e.message)); }
      finally { resetPendingAction(); }
    }, EXIT_DELAY);
    return { ok: true, message: '正在重启：约 1 秒后页面自动刷新恢复', mode: 'in-process' };
  }

  // 回退：未注册进程内重启时，拉起继任进程后退出（server.js 已支持 MLS_RESTART_DELAY）
  const how = spawnSuccessor();
  doExit();
  if (how === 'failed') return { ok: false, error: '无法拉起新进程，当前服务仍会退出；请双击 start.bat 手动启动' };
  return { ok: true, message: '正在重启：约 2 秒后页面自动恢复', mode: how };
}

export function shutdownService() {
  if (pending) return { ok: true, message: `已有${pending === 'restart' ? '重启' : '关闭'}任务在进行中` };
  pending = 'shutdown';
  log('warn', 'service', '收到关闭请求，服务即将停止');
  doExit();
  const docker = isDocker();
  return {
    ok: true,
    runtime: docker ? 'docker' : 'native',
    message: docker
      ? '服务正在关闭；compose 配置了自动重启，容器会被重新拉起（相当于重启一次）。若要彻底停止，请在宿主机执行 docker compose down'
      : '服务正在关闭。之后如需启动，请双击 start.bat',
  };
}
