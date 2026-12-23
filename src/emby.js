import { log } from './logger.js';

const pathCache = new Map(); // "itemId:mediaSourceId" -> { path, ts }
const CACHE_TTL = 10 * 60 * 1000;

export function apiBase(cfg) {
  return String(cfg.basic.embyHost || '').replace(/\/+$/, '');
}

export function embyUrl(cfg, p, params = {}) {
  const u = new URL(apiBase(cfg) + p);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, v);
  if (cfg.basic.embyApiKey && !u.searchParams.has('api_key')) u.searchParams.set('api_key', cfg.basic.embyApiKey);
  return u;
}

async function embyFetch(cfg, p, params = {}, init = {}) {
  const url = embyUrl(cfg, p, params);
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout((cfg.redirect.requestTimeout || 20) * 1000),
    headers: {
      'X-Emby-Token': cfg.basic.embyApiKey || '',
      'X-Emby-Authorization': `MediaBrowser Client="MediaLinkerStudio", Device="Server", DeviceId="medialinker-studio", Version="1.0.0"`,
      Accept: 'application/json',
      ...(init.headers || {}),
    },
  });
  return res;
}

/** 从 PlaybackInfo 响应中缓存 MediaSources 的 Path */
export function rememberPlaybackInfo(itemId, body) {
  try {
    const data = typeof body === 'string' ? JSON.parse(body) : body;
    const sources = data?.MediaSources || [];
    for (const s of sources) {
      if (s?.Path) {
        const key = `${itemId}:${s.Id || ''}`;
        pathCache.set(key, { path: s.Path, ts: Date.now() });
        pathCache.set(`${itemId}:`, { path: s.Path, ts: Date.now() });
      }
    }
    if (sources.length) log('debug', 'emby', `已缓存 ${sources.length} 个播放源路径 (item=${itemId})`);
  } catch { /* ignore */ }
}

export async function getItemInfo(cfg, itemId) {
  const isJf = cfg.basic.serverType === 'jellyfin';
  const p = isJf ? '/Items' : '/emby/Items';
  const params = isJf
    ? { ids: itemId, Fields: 'Path,MediaSources', Limit: 1 }
    : { Ids: itemId, Fields: 'Path,MediaSources,MediaStreams', Limit: 1 };
  const res = await embyFetch(cfg, p, params);
  if (!res.ok) throw new Error(`Emby 查询失败 HTTP ${res.status}`);
  const data = await res.json();
  const item = data?.Items?.[0] || data?.[0] || data;
  if (!item || item === null) throw new Error('Emby 未返回该媒体项');
  const sources = item.MediaSources || [];
  for (const s of sources) if (s.Path) pathCache.set(`${itemId}:${s.Id || ''}`, { path: s.Path, ts: Date.now() });
  return { path: item.Path || sources[0]?.Path || '', mediaSources: sources, name: item.Name || '' };
}

/** 取得某次播放对应的入库文件路径 */
export async function resolveFilePath(cfg, itemId, mediaSourceId) {
  const keys = [`${itemId}:${mediaSourceId || ''}`, `${itemId}:`];
  for (const k of keys) {
    const hit = pathCache.get(k);
    if (hit && Date.now() - hit.ts < CACHE_TTL) return hit.path;
  }
  if (!itemId) return '';
  const info = await getItemInfo(cfg, itemId);
  if (mediaSourceId) {
    const s = info.mediaSources.find(x => x.Id === mediaSourceId);
    if (s?.Path) return s.Path;
  }
  return info.path;
}

export async function testEmby(cfg) {
  const t0 = Date.now();
  try {
    const p = cfg.basic.serverType === 'jellyfin' ? '/System/Info' : '/emby/System/Info';
    const res = await embyFetch(cfg, p);
    const data = await res.json().catch(() => ({}));
    return {
      ok: res.ok,
      ms: Date.now() - t0,
      status: res.status,
      name: data.ServerName || data.LocalAddress || '',
      version: data.Version || '',
      message: res.ok ? `连接成功${data.ServerName ? ' · ' + data.ServerName : ''} · v${data.Version || '?'}` : `HTTP ${res.status}，请检查地址与 API 密钥`,
    };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, message: `无法连接 Emby（${cfg.basic.embyHost}）：${e.message}` };
  }
}

export function pathCacheSize() { return pathCache.size; }
