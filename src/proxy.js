import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { log } from './logger.js';
import { getConfig } from './config.js';
import { resolveFilePath, rememberPlaybackInfo, apiBase } from './emby.js';
import { getDirectLink, checkLink, followRedirect, buildSelfAlistUrl } from './openlist.js';
import {
  applyPathMapping, applyRawUrlMapping, stripMountPath, decideRoute,
  matchStrmLastLink, matchClientSelfAlist, isLanIp,
} from './rules.js';

/* ---------------- 运行态统计与缓存 ---------------- */
export const stats = { requests: 0, redirected: 0, proxied: 0, streamed: 0, blocked: 0, failed: 0, cacheHits: 0, startedAt: Date.now() };
const linkCache = new Map();
export function clearLinkCache() { linkCache.clear(); }
export function cacheSize() { return linkCache.size; }

function cacheKey(cfg, ctx) {
  return `${ctx.itemId}:${ctx.mediaSourceId || ''}:${cfg.cache.keyByDevice ? (ctx.deviceId || ctx.clientIp || '') : ''}`;
}
function cacheGet(key) {
  const hit = linkCache.get(key);
  if (!hit) return null;
  if (hit.expire < Date.now()) { linkCache.delete(key); return null; }
  return hit.url;
}
function cacheSet(cfg, key, url) {
  if (!cfg.cache.enable) return;
  const max = cfg.cache.maxEntries || 2000;
  while (linkCache.size >= max) linkCache.delete(linkCache.keys().next().value);
  linkCache.set(key, { url, expire: Date.now() + (cfg.cache.ttlSeconds || 300) * 1000 });
}

/* ---------------- 请求分类 ---------------- */
function classify(pathname) {
  const m = pathname.match(/\/(?:emby\/)?(?:videos|audio|items)\/([^/?]+)\/(.*)$/i);
  if (!m) return { type: 'passthrough', itemId: '' };
  let itemId = m[1];
  try { itemId = decodeURIComponent(itemId); } catch { /* ignore */ }
  const rest = m[2].toLowerCase();
  if (rest.startsWith('playbackinfo')) return { type: 'playbackinfo', itemId };
  if (rest.startsWith('download')) return { type: 'download', itemId };
  // 转码用的 HLS 播放列表与分片必须回源给 Emby 处理（浏览器播不了 HEVC/EAC3 原盘时走这条路），
  // 不能当成播放流 302/代取到网盘原始文件，否则播放器拿到的是 mkv 二进制而不是 m3u8
  if (/^(master\.m3u8|main\.m3u8|hls\d*\/|chapters|level)/.test(rest)) return { type: 'passthrough', itemId };
  if (/^(stream|original\.|universal)/.test(rest)) return { type: 'stream', itemId };
  return { type: 'passthrough', itemId };
}

function realIp(req, cfg) {
  if (cfg.basic.trustProxy) {
    const xf = req.headers['x-forwarded-for'];
    if (xf) return String(xf).split(',')[0].trim();
    if (req.headers['x-real-ip']) return String(req.headers['x-real-ip']);
  }
  return req.socket?.remoteAddress || '';
}

function buildCtx(req, url, cls) {
  const cfg = getConfig();
  const ip = realIp(req, cfg);
  const q = url.searchParams;
  const headers = req.headers;
  return {
    filePath: '', alistRes: '',
    itemId: cls.itemId,
    mediaSourceId: q.get('MediaSourceId') || q.get('mediaSourceId') || '',
    clientIp: ip,
    isLan: isLanIp(ip, cfg),
    userAgent: String(headers['user-agent'] || ''),
    xEmbyClient: String(headers['x-emby-client'] || q.get('X-Emby-Client') || ''),
    userId: String(q.get('UserId') || q.get('userId') || ''),
    deviceId: String(headers['x-emby-device-id'] || q.get('X-Emby-Device-Id') || ''),
    deviceName: String(q.get('X-Emby-Device-Name') || ''),
    bitrate: Number(q.get('MaxStreamingBitrate') || q.get('Bitrate') || 0),
    isDownload: cls.type === 'download',
    isStrm: false, strmKind: '', mappingTrace: [],
  };
}

/* ---------------- 透明反向代理 ---------------- */
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'accept-encoding']);

export function proxyPass(req, res, cfg, targetUrl, opts = {}) {
  const u = new URL(targetUrl);
  const mod = u.protocol === 'https:' ? https : http;
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (HOP.has(k.toLowerCase())) continue;
    headers[k] = v;
  }
  headers.host = u.host;
  if (opts.headers) Object.assign(headers, opts.headers);
  const upReq = mod.request({
    hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
    path: u.pathname + u.search, method: opts.method || req.method, headers,
    timeout: (cfg.redirect.requestTimeout || 20) * 1000 * 3,
  }, upRes => {
    if (opts.onResponse) return opts.onResponse(upRes);
    res.writeHead(upRes.statusCode || 502, cleanHeaders(upRes.headers));
    if (req.method === 'HEAD') { res.end(); upRes.resume(); return; }
    upRes.pipe(res);
  });
  upReq.on('timeout', () => { upReq.destroy(); if (!res.headersSent) res.writeHead(504); res.end('Upstream timeout'); });
  upReq.on('error', e => {
    log('warn', 'proxy', `回源失败 ${u.origin}${u.pathname}: ${e.message}`);
    stats.failed++;
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('502 Bad Gateway (MediaLinkerStudio): ' + e.message);
  });
  if (opts.body !== undefined) { upReq.end(opts.body); }
  else if (req.method === 'GET' || req.method === 'HEAD') { upReq.end(); }
  else { req.pipe(upReq); }
  stats.proxied++;
}

function cleanHeaders(h) {
  const out = {};
  for (const [k, v] of Object.entries(h)) if (!HOP.has(k.toLowerCase())) out[k] = v;
  return out;
}

/* ---------------- PlaybackInfo 拦截（缓存路径） ---------------- */
async function handlePlaybackInfo(req, res, cfg, url, cls) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const target = apiBase(cfg) + url.pathname + url.search;
  proxyPass(req, res, cfg, target, {
    body,
    headers: { 'content-length': String(body.length) },
    onResponse: upRes => {
      const bufs = [];
      upRes.on('data', c => bufs.push(c));
      upRes.on('end', () => {
        const text = Buffer.concat(bufs).toString('utf8');
        try { rememberPlaybackInfo(cls.itemId, text); } catch { /* ignore */ }
        const h = cleanHeaders(upRes.headers);
        delete h['content-length']; delete h['content-encoding'];
        res.writeHead(upRes.statusCode || 200, h);
        res.end(text);
        log('debug', 'emby', `PlaybackInfo 已透传 (item=${cls.itemId}, ${text.length} bytes)`);
      });
    },
  });
}

/* ---------------- strm 文件内容 ---------------- */
async function readStrmContent(cfg, filePath) {
  const stripped = stripMountPath(filePath, cfg);
  const p = stripped.ok ? stripped.path : filePath;
  const base = String(cfg.basic.openlistAddr || '').replace(/\/+$/, '');
  const urls = [`${base}/d${encodeURI(p)}`];
  const pub = String(cfg.basic.openlistPublicAddr || '').replace(/\/+$/, '');
  if (pub) urls.push(`${pub}/d${encodeURI(p)}`);
  for (const u of urls) {
    try {
      const r = await fetch(u, {
        signal: AbortSignal.timeout((cfg.redirect.requestTimeout || 20) * 1000),
        headers: { Authorization: cfg.basic.openlistToken || '' },
      });
      if (r.ok) {
        const t = (await r.text()).trim().split(/\r?\n/)[0].trim();
        if (t) return t;
      }
    } catch { /* next */ }
  }
  for (const f of [filePath, p]) {
    try { const t = fs.readFileSync(f, 'utf8').trim().split(/\r?\n/)[0].trim(); if (t) return t; } catch { /* ignore */ }
  }
  throw new Error(`无法读取 strm 内容: ${filePath}`);
}

function hostOf(u) { try { return new URL(u).host; } catch { return String(u).slice(0, 60); } }
function send302(res, url, tag) {
  // HTTP 响应头只允许 ASCII：直链可能含中文文件名，做 URI 编码；诊断信息放日志
  // 只编码非 ASCII / 空格等非法头字符，保留直链里已有的 %XX，避免二次编码
  let loc = String(url).replace(/[^\x21-\x7E]/g, c => encodeURIComponent(c));
  const safeTag = /^[\x20-\x7E]*$/.test(tag || '') ? (tag || '302') : 'direct';
  res.writeHead(302, { Location: loc, 'Cache-Control': 'no-store', 'X-MediaLinker': safeTag });
  res.end();
  stats.redirected++;
  log('info', '302', `→ ${hostOf(url)} ${tag ? '[' + tag + ']' : ''}`);
}

/* ---------------- 浏览器兼容：代取直链流 ---------------- */
// 背景：Emby 网页版播放器跨域取流受 CORS 限制；115 CDN 的直链签名还与
// User-Agent 绑定（带任意 UA 即 403 invalid signature，只有不带 UA 才通）。
// 这两种情况 302 直连都无解，改为由本程序以「无 UA」代取直链再同源转发给浏览器。
const STREAM_COPY = new Set([
  'content-type', 'content-length', 'content-range', 'accept-ranges',
  'etag', 'last-modified', 'cache-control', 'content-disposition', 'expires',
]);

function shouldStreamProxy(cfg, url) {
  const mode = cfg.redirect?.browserProxyMode || 'off';
  if (mode === 'off') return false;
  if (mode === 'all') return true;
  const keys = mode === '115' ? ['115cdn.net', '115.com'] : String(mode).split(/[,|\s]+/).filter(Boolean);
  const s = String(url).toLowerCase();
  return keys.some(k => s.includes(k.toLowerCase()));
}

async function streamDirectLink(req, res, cfg, url, tag) {
  const ctrl = new AbortController();
  const onClose = () => ctrl.abort();
  res.on('close', onClose);
  const headers = {};
  if (req.headers.range) headers.Range = String(req.headers.range);
  // 故意不带 User-Agent / Origin / Referer，避免 115 签名校验失败
  let up;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      up = await fetch(url, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers, signal: ctrl.signal,
      });
      break;
    } catch (e) {
      if (attempt === 1 || ctrl.signal.aborted) {
        res.off('close', onClose);
        stats.failed++;
        log('warn', 'stream', `代取直链失败 ${hostOf(url)}: ${e.message}`);
        if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('502 代取直链失败: ' + e.message);
      }
      log('debug', 'stream', `代取直链第 1 次失败，自动重试: ${e.message}`);
      await new Promise(r => setTimeout(r, 300));
    }
  }
  const h = { 'Access-Control-Allow-Origin': '*' };
  up.headers.forEach((v, k) => { if (STREAM_COPY.has(k.toLowerCase())) h[k] = v; });
  res.writeHead(up.status, h);
  if (req.method === 'HEAD' || !up.body) { res.end(); ctrl.abort(); return; }
  stats.streamed++;
  log('info', 'stream', `${realIp(req, cfg) || '?'} → ${hostOf(url)} ${tag ? '[' + tag + ']' : ''} (代取直链, HTTP ${up.status})`);
  try {
    await pipeline(Readable.fromWeb(up.body), res);
  } catch (e) {
    log('debug', 'stream', `流结束或客户端中断: ${e.message}`);
  } finally {
    res.off('close', onClose);
  }
}

/* ---------------- 302 主流程 ---------------- */
async function handleRedirect(req, res, cfg, url, cls, ctx) {
  const tag = `item=${ctx.itemId}`;
  // 统一出口：按配置决定 302 直连，还是代取直链流（同源转发）
  const out = (link, label) => shouldStreamProxy(cfg, link)
    ? streamDirectLink(req, res, cfg, link, label)
    : send302(res, link, label);
  // 1. 缓存命中
  const ck = cacheKey(cfg, ctx);
  const cached = cacheGet(ck);
  if (cached) { stats.cacheHits++; log('debug', 'cache', `命中 ${ck}`); return out(cached, 'cache'); }

  // 2. 屏蔽类规则（此时只有 filePath 之外的字段可用）
  const pre = decideRoute(cfg, ctx);
  const routeOf = (r) => r?.mode || cfg.redirect.defaultRoute || 'redirect';
  let mode = routeOf(pre);
  if (mode === 'block' || mode === 'blockDownload' && ctx.isDownload || mode === 'blockPlay' && !ctx.isDownload) {
    stats.blocked++;
    log('warn', 'block', `已屏蔽 ${tag} (${mode})`);
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end(`403 已按规则屏蔽 (${mode})`);
  }

  // 3. 取入库路径
  let filePath;
  try {
    filePath = await resolveFilePath(cfg, ctx.itemId, ctx.mediaSourceId);
  } catch (e) {
    return fail(e, `Emby 查询路径失败: ${e.message}`);
  }
  if (!filePath) return fail(new Error('Emby 未返回文件路径'), '无法取得文件路径');

  ctx.filePath = filePath;
  log('debug', 'path', `入库路径 ${filePath}`);

  // 4. strm 文件
  if (cfg.redirect.strmSupport && /\.strm$/i.test(filePath)) {
    ctx.isStrm = true;
    let link;
    try { link = await readStrmContent(cfg, filePath); }
    catch (e) { return fail(e, e.message); }
    ctx.strmKind = /^https?:\/\//i.test(link) ? 'remote' : 'relative';
    ctx.filePath = link;
    if (ctx.strmKind === 'relative' && cfg.redirect.strmRelativeToOpenlist) {
      try {
        const d = await getDirectLink(cfg, link);
        link = d.url;
      } catch (e) { return fail(e, `strm 相对路径换取直链失败: ${e.message}`); }
    }
    link = applyPathMapping(link, cfg, ctx);
    if (matchStrmLastLink(link, cfg)) {
      try { link = await followRedirect(link, cfg); } catch (e) { log('warn', 'strm', '跟随重定向失败: ' + e.message); }
    }
    if (matchStrmLastLink(link, cfg)) {
      return fail(new Error('OpenList 未返回网盘直链'), '未取得网盘直链，回源避免把内网地址交给客户端');
    }
    cacheSet(cfg, ck, link);
    return out(link, 'strm');
  }

  // 5. 入库路径本身是远程链接：Emby 对 strm 媒体项返回的 MediaSources[].Path
  //    就是 strm 文件里那一行链接，通常是 OpenList 内网 /d 地址，需跟随一次重定向拿网盘直链
  if (cfg.redirect.strmSupport && /^https?:\/\//i.test(filePath)) {
    ctx.isStrm = true;
    ctx.strmKind = 'remote';
    let link = applyPathMapping(filePath, cfg, ctx);
    ctx.filePath = link;
    if (matchStrmLastLink(link, cfg)) {
      try { link = await followRedirect(link, cfg); }
      catch (e) { return fail(e, `跟随 strm 链接重定向失败: ${e.message}`); }
    }
    // 跟随失败仍是内网 /d 链接：绝不缓存、绝不 302 给客户端（跨域取流会导致 servererror），按配置回源
    if (matchStrmLastLink(link, cfg)) {
      return fail(new Error('OpenList 未返回网盘直链'), '未取得网盘直链，回源避免把内网地址交给客户端');
    }
    cacheSet(cfg, ck, link);
    return out(link, 'strm-link');
  }

  // 5.1 路径映射
  filePath = applyPathMapping(filePath, cfg, ctx);
  ctx.filePath = filePath;

  // 6. 路由规则（现在 filePath 可用）
  const pre2 = decideRoute(cfg, ctx);
  if (pre2) {
    mode = pre2.mode;
    if (['block', 'blockDownload', 'blockPlay'].includes(mode) &&
        (mode === 'block' || (mode === 'blockDownload' && ctx.isDownload) || (mode === 'blockPlay' && !ctx.isDownload))) {
      stats.blocked++;
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(`403 已按规则屏蔽 (${mode})`);
    }
    if (['proxy', 'transcode'].includes(mode)) {
      log('info', 'route', `规则命中 → 回源 (${mode}) ${tag}`);
      return proxyPass(req, res, cfg, apiBase(cfg) + url.pathname + url.search);
    }
  }

  // 7. 去掉挂载前缀得到 OpenList 路径
  const stripped = stripMountPath(filePath, cfg);
  if (!stripped.ok) {
    return fail(new Error(`路径 ${filePath} 不在挂载根路径内`), '路径不在挂载根路径内，可在「302 行为 → 本地挂载根路径」调整');
  }
  const olPath = stripped.path;

  // 8. 客户端自取直链
  const selfRule = matchClientSelfAlist(cfg, ctx);
  if (selfRule) {
    // 需要 alistRes 判断时先取一次直链
    if ((selfRule.field || 'alistRes') === 'alistRes') {
      try { const d = await getDirectLink(cfg, olPath); ctx.alistRes = d.url; }
      catch (e) { log('debug', 'client', '为规则预取直链失败: ' + e.message); }
    }
    const selfUrl = buildSelfAlistUrl(cfg, olPath, selfRule);
    if (selfUrl && matchClientSelfAlist(cfg, ctx)) return out(selfUrl, 'client-self');
  }

  // 9. 换取网盘直链
  let direct;
  try { direct = await getDirectLink(cfg, olPath); }
  catch (e) { return fail(e, `OpenList 取直链失败 (${olPath}): ${e.message}`); }
  let finalUrl = applyRawUrlMapping(direct.url, cfg);
  ctx.alistRes = finalUrl;

  // 10. 直链可用后再判一次规则
  const post = decideRoute(cfg, ctx);
  if (post) {
    mode = post.mode;
    if (['proxy', 'transcode'].includes(mode)) return proxyPass(req, res, cfg, apiBase(cfg) + url.pathname + url.search);
    if (mode === 'block' || (mode === 'blockDownload' && ctx.isDownload) || (mode === 'blockPlay' && !ctx.isDownload)) {
      stats.blocked++;
      res.writeHead(403); return res.end('403 blocked');
    }
  }

  // 11. 有效性检查
  if (cfg.redirect.redirectCheckEnable) {
    const chk = await checkLink(finalUrl);
    if (!chk.ok) return fail(new Error(`直链检查失败 HTTP ${chk.status}`), '直链有效性检查未通过');
  }

  if (cfg.redirect.useRealFileName && direct.name) {
    try { const u = new URL(finalUrl); u.pathname = u.pathname.replace(/[^/]+$/, encodeURIComponent(direct.name)); finalUrl = u.toString(); } catch { /* ignore */ }
  }

  cacheSet(cfg, ck, finalUrl);
  return out(finalUrl, `direct · ${olPath}`);

  function fail(err, msg) {
    stats.failed++;
    log('warn', 'redirect', `${msg} ${tag}${err?.message && err.message !== msg ? ' · ' + err.message : ''}`);
    if (cfg.redirect.fallbackUseOriginal) {
      return proxyPass(req, res, cfg, apiBase(cfg) + url.pathname + url.search);
    }
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('500 ' + msg);
  }
}

/* ---------------- 入口 ---------------- */
export async function handleRequest(req, res) {
  stats.requests++;
  const cfg = getConfig();
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const cls = classify(reqUrl.pathname);
  const srcIp = realIp(req, cfg);
  log('debug', 'req', `${srcIp || '?'} ${req.method} ${reqUrl.pathname}${reqUrl.search ? '?' + reqUrl.search.slice(0, 120) : ''} [${cls.type}]`);

  if (cls.type === 'playbackinfo') {
    try { return await handlePlaybackInfo(req, res, cfg, reqUrl, cls); }
    catch (e) { log('error', 'proxy', 'PlaybackInfo 处理失败: ' + e.message); return proxyPass(req, res, cfg, apiBase(cfg) + reqUrl.pathname + reqUrl.search); }
  }

  if (cls.type === 'stream' || cls.type === 'download') {
    if (cfg.redirect.blockDownload && cls.type === 'download') {
      stats.blocked++; res.writeHead(403); return res.end('403 下载已被全局禁止');
    }
    const ctx = buildCtx(req, reqUrl, cls);
    const target = apiBase(cfg) + reqUrl.pathname + reqUrl.search;
    if (cfg.redirect.disableTranscode && cls.type === 'stream') {
      // 移除转码参数，避免流量回到服务器
      for (const k of ['TranscodeReasons', 'MaxStreamingBitrate', 'VideoCodec', 'AudioCodec', 'TranscodingProtocol', 'TranscodingContainer', 'EnableAutoStreamCopy', 'AllowVideoStreamCopy', 'AllowAudioStreamCopy']) {
        // 只做记录，不改写客户端请求（避免破坏播放）；实际靠 302 让请求不落到回源
      }
    }
    try { return await handleRedirect(req, res, cfg, reqUrl, cls, ctx); }
    catch (e) {
      log('error', 'redirect', '未捕获异常: ' + (e.stack || e.message));
      if (cfg.redirect.fallbackUseOriginal) return proxyPass(req, res, cfg, target);
      if (!res.headersSent) res.writeHead(500); res.end('500 Internal Error');
    }
  }

  // 其余请求透明回源
  return proxyPass(req, res, cfg, apiBase(cfg) + reqUrl.pathname + reqUrl.search);
}
