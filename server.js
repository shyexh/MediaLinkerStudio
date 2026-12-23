import http from 'node:http';
import net from 'node:net';
import { loadConfig, getConfig, onChange, LOG_DIR, DATA_DIR } from './src/config.js';
import { initLogger, setLogLevel, log } from './src/logger.js';
import { handleRequest, stats } from './src/proxy.js';
import { handleAdmin } from './src/admin.js';
import { apiBase } from './src/emby.js';
import { registerExitHandler, registerRestartHandler } from './src/service.js';

const cfg = loadConfig();
initLogger(LOG_DIR, cfg.system.logToFile);
setLogLevel(cfg.system.logLevel);
onChange(c => { setLogLevel(c.system.logLevel); initLogger(LOG_DIR, c.system.logToFile); });

const server = http.createServer(async (req, res) => {
  try {
    const p = (req.url || '/').split('?')[0];
    if (p === '/__admin' || p.startsWith('/__admin/')) {
      return await handleAdmin(req, res, new URL(req.url || '/', 'http://localhost'));
    }
    // 根路径及其他非播放请求一律透明反代到 Emby（与原 MediaLinker 的 location / 一致），
    // 所以打开 http://IP:8091 看到的就是 Emby Web 界面；配置后台固定在 /__admin
    if (p === '/__health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ name: 'MediaLinkerStudio', ok: true, admin: '/__admin' }));
    }
    await handleRequest(req, res);
  } catch (e) {
    log('error', 'server', e.stack || e.message);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('500 Internal Error: ' + e.message);
  }
});

// WebSocket / Emby 长连接透传
server.on('upgrade', (req, socket, head) => {
  const c = getConfig();
  let target;
  try { target = new URL(apiBase(c)); } catch { socket.destroy(); return; }
  const port = target.port || (target.protocol === 'https:' ? 443 : 80);
  const up = net.connect(Number(port), target.hostname, () => {
    const headers = { ...req.headers, host: target.host };
    let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
    for (const [k, v] of Object.entries(headers)) raw += `${k}: ${v}\r\n`;
    raw += '\r\n';
    up.write(raw);
    if (head?.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
});

server.on('clientError', (err, socket) => { log('debug', 'server', 'clientError: ' + err.message); socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); });

registerExitHandler(() => {
  try { server.closeAllConnections?.(); } catch { /* ignore */ }
  try { server.close(); } catch { /* ignore */ }
});

// 进程内重启：关掉监听后重新读配置再监听，端口/网卡改动即时生效，无需外部进程
registerRestartHandler(() => new Promise((resolve, reject) => {
  try { server.closeAllConnections?.(); } catch { /* ignore */ }
  server.close(() => {
    const c = loadConfig();
    setLogLevel(c.system.logLevel);
    initLogger(LOG_DIR, c.system.logToFile);
    stats.startedAt = Date.now();
    const p = Number(c.basic.listenPort || 8091);
    const h = c.basic.bindHost || '0.0.0.0';
    const onErr = e => { log('error', 'server', '重启后监听失败: ' + e.message); reject(e); };
    server.once('error', onErr);
    server.listen(p, h, () => {
      server.removeListener('error', onErr);
      console.log(`  服务已重启: http://${h === '0.0.0.0' ? 'localhost' : h}:${p}`);
      log('info', 'server', `服务已重启 :${p}，后台 /__admin`);
      resolve();
    });
  });
}));

const port = Number(cfg.basic.listenPort || 8091);
const startListen = () => server.listen(port, cfg.basic.bindHost || '0.0.0.0', () => {
  const host = cfg.basic.bindHost === '0.0.0.0' ? 'localhost' : cfg.basic.bindHost;
  console.log('');
  console.log('  ╔═══════════════════════════════════════════════════════════╗');
  console.log('  ║            MediaLinker Studio  v1.0.0                     ║');
  console.log('  ╚═══════════════════════════════════════════════════════════╝');
  console.log('');
  console.log(`  Emby 界面:  http://${host}:${port}/   (替换原来的 8096，界面照常，播放自动 302)`);
  console.log(`  配置后台:   http://${host}:${port}/__admin`);
  console.log(`  Emby 上游:  ${cfg.basic.embyHost}`);
  console.log(`  OpenList:   ${cfg.basic.openlistAddr}`);
  console.log(`  配置目录:   ${DATA_DIR}`);
  console.log('');
  console.log('  提示: 首次使用请在配置后台填写基础连接信息并保存，改动即时生效。');
  console.log('');
  log('info', 'server', `服务已启动 :${port}，后台 /__admin`);
});

const restartDelay = Number(process.env.MLS_RESTART_DELAY || 0);
if (restartDelay > 0) {
  console.log(`  (后台重启：${restartDelay}ms 后开始监听，等待旧进程释放端口)`);
  setTimeout(startListen, restartDelay);
} else {
  startListen();
}

// 容器 stop / Ctrl+C：先断开活动连接再退出，避免 docker compose down 卡等连接
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    log('info', 'server', `收到 ${sig}，正在停止…`);
    try { server.closeAllConnections?.(); } catch { /* ignore */ }
    try { server.close(); } catch { /* ignore */ }
    process.exit(0);
  });
}

process.on('uncaughtException', e => log('error', 'process', 'uncaughtException: ' + (e.stack || e.message)));
process.on('unhandledRejection', e => log('error', 'process', 'unhandledRejection: ' + (e?.message || e)));
