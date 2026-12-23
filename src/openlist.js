import { log } from './logger.js';

function base(cfg) { return String(cfg.basic.openlistAddr || '').replace(/\/+$/, ''); }
function token(cfg) { return cfg.basic.openlistToken || ''; }

async function post(cfg, api, body = {}) {
  let res;
  try {
    res = await fetch(base(cfg) + api, {
      method: 'POST',
      signal: AbortSignal.timeout((cfg.redirect.requestTimeout || 20) * 1000),
      headers: {
        'Content-Type': 'application/json',
        Authorization: token(cfg),
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new Error(`无法连接 OpenList（${base(cfg)}）：${e.message}。请检查地址、端口与防火墙`);
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`OpenList 返回非 JSON (HTTP ${res.status}): ${text.slice(0, 120)}`); }
  return { status: res.status, data };
}

/** 用 OpenList 路径换取网盘直链 */
export async function getDirectLink(cfg, filePath, opts = {}) {
  const p = String(filePath || '').split('?')[0];
  if (!p) throw new Error('OpenList 路径为空');
  const { data } = await post(cfg, '/api/fs/get', { path: p, password: '', ...(opts.body || {}) });
  if (data.code !== 200) throw new Error(`OpenList /api/fs/get: ${data.message || data.code}`);
  let raw = data?.data?.raw_url || '';
  if (!raw) {
    // 部分驱动没有 raw_url，退回 /api/fs/link
    const link = await post(cfg, '/api/fs/link', { path: p, password: '' });
    raw = link?.data?.data?.url || '';
  }
  if (!raw) throw new Error('OpenList 未返回直链（该驱动可能不支持直链，或需要登录/签名设置）');
  return { url: raw, name: data?.data?.name || '', size: data?.data?.size || 0, sign: data?.data?.sign || '' };
}

export async function testOpenlist(cfg) {
  const t0 = Date.now();
  try {
    const { data } = await post(cfg, '/api/fs/list', { path: '/', page: 1, per_page: 1, refresh: false });
    if (data.code === 200) {
      return { ok: true, ms: Date.now() - t0, message: `连接成功 · 根目录可读 · ${(data.data?.total ?? '?')} 个项目` };
    }
    return { ok: false, ms: Date.now() - t0, message: `OpenList: ${data.message || data.code}` };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, message: e.message };
  }
}

/** HEAD 检查直链是否有效 */
export async function checkLink(url, timeoutMs = 8000) {
  try {
    const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
    return { ok: res.status < 400 || res.status === 403 || res.status === 405, status: res.status };
  } catch (e) {
    return { ok: false, status: 0, error: e.message };
  }
}

/** 判断链接是否仍是 OpenList 自己的内网 /d 地址（还没跳到网盘直链） */
function isOpenlistDLink(u, cfg) {
  try {
    const x = new URL(u), b = new URL(base(cfg));
    return x.origin === b.origin && x.pathname.startsWith('/d/');
  } catch { return false; }
}

/**
 * 跟随重定向，拿到 strm 内网链接背后的最终直链。
 * 加固点：HEAD 无 Location 时用 GET 兜底；支持多级跳转；单跳失败不抛异常，
 * 返回当前链接由上层判断（上层会识别「仍是内网链接」并回源，绝不缓存脏直链）。
 */
export async function followRedirect(link, cfg) {
  const timeout = (cfg.redirect.requestTimeout || 20) * 1000;
  let current = String(link);
  const seen = new Set();
  for (let hop = 0; hop < 4; hop++) {
    if (seen.has(current)) break;
    seen.add(current);
    let next = '';
    for (const method of ['HEAD', 'GET']) {
      try {
        const res = await fetch(current, {
          method, redirect: 'manual',
          signal: AbortSignal.timeout(timeout),
          headers: { Authorization: token(cfg) },
        });
        const loc = res.headers.get('location');
        if (res.body) await res.body.cancel(); // 不读取响应体，只取响应头
        if (loc) { next = new URL(loc, current).toString(); break; }
      } catch (e) {
        log('debug', 'strm', `跟随重定向 ${method} 失败: ${e.message}`);
      }
    }
    if (!next) break;
    current = next;
    if (!isOpenlistDLink(next, cfg)) break; // 已跳到网盘直链
  }
  return current;
}

/** 客户端自取直链：把 OpenList 的 /d 播放地址交给客户端 */
export function buildSelfAlistUrl(cfg, filePath, rule) {
  const pub = String(rule?.host || cfg.basic.openlistPublicAddr || '').replace(/\/+$/, '');
  if (!pub) return null;
  const p = String(filePath || '').split('?')[0];
  const sign = cfg.redirect.openlistSignEnable ? `?sign=${token(cfg)}:${cfg.redirect.openlistSignExpire}` : '';
  return `${pub}/d${encodeURI(p)}${sign}`;
}
