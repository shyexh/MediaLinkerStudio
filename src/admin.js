import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT, SCHEMA, getConfig, saveConfig, listBackups, restoreBackup, importConstantJs, CONFIG_FILE } from './config.js';
import { log, getLogs, clearLogs, subscribe, getLogFile } from './logger.js';
import { stats, clearLinkCache, cacheSize } from './proxy.js';
import { testEmby, pathCacheSize } from './emby.js';
import { testOpenlist, getDirectLink } from './openlist.js';
import { applyPathMapping, stripMountPath } from './rules.js';
import { restartService, shutdownService, getPendingAction, isDocker } from './service.js';

const PUBLIC = path.join(ROOT, 'public');
const VERSION = '1.0.0';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8' };

function json(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function body(req) {
  return new Promise((resolve, reject) => {
    const bufs = [];
    let size = 0;
    req.on('data', c => { size += c.length; if (size > 4 * 1024 * 1024) { reject(new Error('请求体过大')); req.destroy(); } bufs.push(c); });
    req.on('end', () => { const t = Buffer.concat(bufs).toString('utf8'); try { resolve(t ? JSON.parse(t) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function hash(s) { return crypto.createHash('sha256').update('mls:' + s).digest('hex'); }

function authorized(req) {
  const cfg = getConfig();
  if (!cfg.system.adminPassword) return true;
  const cookie = String(req.headers.cookie || '');
  const m = cookie.match(/(?:^|;\s*)ml_token=([^;]+)/);
  return !!m && m[1] === hash(cfg.system.adminPassword);
}

function serveStatic(res, file) {
  const p = path.join(PUBLIC, file);
  if (!p.startsWith(PUBLIC) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); return res.end('404'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(p).pipe(res);
}

export async function handleAdmin(req, res, url) {
  const p = url.pathname;
  const cfg = getConfig();

  // 登录接口不需要鉴权
  if (p === '/__admin/api/login' && req.method === 'POST') {
    const b = await body(req).catch(() => ({}));
    if (!cfg.system.adminPassword || b.password === cfg.system.adminPassword) {
      res.writeHead(200, { 'Set-Cookie': `ml_token=${hash(cfg.system.adminPassword || 'open')}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`, 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }
    return json(res, 401, { ok: false, error: '密码错误' });
  }

  // 静态资源（index.html 自带登录遮罩，允许未鉴权加载）
  if (!p.startsWith('/__admin/api/')) return serveStatic(res, p === '/__admin' || p === '/__admin/' ? 'index.html' : p.replace(/^\/__admin\/?/, ''));

  if (!authorized(req)) return json(res, 401, { error: 'UNAUTHORIZED', message: '需要管理密码' });

  try {
    if (p === '/__admin/api/bootstrap' && req.method === 'GET') {
      return json(res, 200, {
        schema: SCHEMA, config: cfg, version: VERSION,
        status: {
          uptime: Date.now() - stats.startedAt,
          port: cfg.basic.listenPort,
          adminPath: '/__admin',
          embyHost: cfg.basic.embyHost,
          openlistAddr: cfg.basic.openlistAddr,
          passwordEnabled: !!cfg.system.adminPassword,
          logFile: getLogFile(),
          configFile: CONFIG_FILE,
          platform: process.platform,
          runtime: isDocker() ? 'docker' : 'native',
          pendingAction: getPendingAction(),
        },
        stats: { ...stats, cacheEntries: cacheSize(), pathCache: pathCacheSize() },
      });
    }

    if (p === '/__admin/api/config' && req.method === 'POST') {
      const b = await body(req);
      const r = saveConfig(b.config ?? b);
      if (!r.ok) return json(res, 400, r);
      return json(res, 200, { ok: true, changed: r.changed });
    }

    if (p === '/__admin/api/test' && req.method === 'POST') {
      const b = await body(req);
      if (b.target === 'emby') return json(res, 200, await testEmby(cfg));
      if (b.target === 'openlist') return json(res, 200, await testOpenlist(cfg));
      if (b.target === 'direct') {
        const t0 = Date.now();
        try {
          const input = String(b.path || '').trim();
          const ctx = { isStrm: false, mappingTrace: [] };
          const mapped = applyPathMapping(input, cfg, ctx);
          const stripped = stripMountPath(mapped, cfg);
          const r = await getDirectLink(cfg, stripped.path);
          return json(res, 200, { ok: true, ms: Date.now() - t0, message: '直链获取成功', url: r.url, name: r.name, size: r.size, openlistPath: stripped.path, mappingTrace: ctx.mappingTrace });
        } catch (e) { return json(res, 200, { ok: false, message: e.message }); }
      }
      return json(res, 400, { ok: false, message: '未知测试目标' });
    }

    if (p === '/__admin/api/logs' && req.method === 'GET') {
      const since = Number(url.searchParams.get('since') || 0);
      return json(res, 200, { logs: getLogs(since, cfg.system.maxLogLines || 300) });
    }
    if (p === '/__admin/api/logs/stream' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`event: hello\ndata: ${JSON.stringify({ ok: true })}\n\n`);
      const un = subscribe(item => { try { res.write(`event: log\ndata: ${JSON.stringify(item)}\n\n`); } catch { /* ignore */ } });
      const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 15000);
      req.on('close', () => { clearInterval(hb); un(); });
      return;
    }
    if (p === '/__admin/api/logs/clear' && req.method === 'POST') { clearLogs(); return json(res, 200, { ok: true }); }

    if (p === '/__admin/api/backups' && req.method === 'GET') return json(res, 200, { backups: listBackups() });
    if (p === '/__admin/api/backups/restore' && req.method === 'POST') {
      const b = await body(req);
      return json(res, 200, restoreBackup(b.name));
    }

    if (p === '/__admin/api/import' && req.method === 'POST') {
      const b = await body(req);
      const r = importConstantJs(String(b.source || ''));
      return json(res, 200, { ok: true, config: r.config, notes: r.notes });
    }

    if (p === '/__admin/api/export' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="medialinker-settings.json"' });
      return res.end(JSON.stringify(cfg, null, 2));
    }

    if (p === '/__admin/api/cache/clear' && req.method === 'POST') { clearLinkCache(); return json(res, 200, { ok: true }); }

    // 服务控制：重启 / 关闭。需要显式 confirm 标记，防误触与跨站调用
    if (p === '/__admin/api/service/restart' && req.method === 'POST') {
      const b = await body(req).catch(() => ({}));
      if (b.confirm !== 'restart') return json(res, 400, { ok: false, error: '缺少确认参数' });
      log('warn', 'admin', '管理员请求重启服务');
      const r = restartService();
      return json(res, r.ok ? 200 : 500, r);
    }
    if (p === '/__admin/api/service/shutdown' && req.method === 'POST') {
      const b = await body(req).catch(() => ({}));
      if (b.confirm !== 'shutdown') return json(res, 400, { ok: false, error: '缺少确认参数' });
      log('warn', 'admin', '管理员请求关闭服务');
      return json(res, 200, shutdownService());
    }

    return json(res, 404, { error: 'Not found' });
  } catch (e) {
    log('error', 'admin', `${p}: ${e.stack || e.message}`);
    return json(res, 500, { error: e.message });
  }
}
