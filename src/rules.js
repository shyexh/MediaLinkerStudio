/* 规则引擎：路径映射 + 路由决策，对应原项目 mediaPathMapping / routeRule 等 */

export function fieldValue(field, ctx) {
  switch (field) {
    case 'filePath': return ctx.filePath || '';
    case 'alistRes': return ctx.alistRes || '';
    case 'clientIp': return ctx.clientIp || '';
    case 'userAgent': return ctx.userAgent || '';
    case 'xEmbyClient': return ctx.xEmbyClient || '';
    case 'userId': return ctx.userId || '';
    case 'deviceId': return ctx.deviceId || '';
    case 'deviceName': return ctx.deviceName || '';
    case 'bitrate': return String(ctx.bitrate ?? '');
    case 'isDownload': return ctx.isDownload ? 'true' : 'false';
    default: return '';
  }
}

function oneMatch(op, actual, expect, field) {
  const a = String(actual ?? '');
  const e = String(expect ?? '');
  switch (op) {
    case 'startsWith': return a.startsWith(e);
    case 'endsWith': return a.endsWith(e);
    case 'includes': return a.includes(e);
    case 'eq': return a === e;
    case 'not': return !a.includes(e);
    case 'regex': try { return new RegExp(e, 'i').test(a); } catch { return false; }
    case 'gt': return Number(a) > Number(e);
    case 'lt': return Number(a) < Number(e);
    default: return false;
  }
}

export function matchRule(rule, ctx) {
  if (rule.enabled === false) return false;
  const raw = String(rule.value ?? '');
  if (!raw) return false;
  const parts = raw.split('|').map(s => s.trim()).filter(Boolean);
  const actual = fieldValue(rule.field || 'filePath', ctx);
  return parts.some(p => oneMatch(rule.op || 'includes', actual, p, rule.field));
}

/** 顺序匹配，第一条命中生效；返回 null 表示使用默认路由 */
export function decideRoute(cfg, ctx) {
  for (const r of (cfg.rules?.routeRules || [])) {
    if (matchRule(r, ctx)) return { mode: r.mode || 'proxy', rule: r };
  }
  return null;
}

function transform(text, mode, from, to) {
  const t = String(text ?? '');
  const f = String(from ?? '');
  const v = String(to ?? '');
  if (!f && (mode === 'replace' || mode === 'replaceAll' || mode === 'regex')) return t;
  switch (mode) {
    case 'prepend': return v + t;
    case 'append': return t + v;
    case 'replaceAll': return f ? t.split(f).join(v) : t;
    case 'replace':
    default: return f ? t.replace(f, v) : t;
  }
}

/** 对应原 mediaPathMapping，从上到下依次执行 */
export function applyPathMapping(input, cfg, ctx) {
  let p = String(input ?? '');
  for (const r of (cfg.mapping?.mediaPathMapping || [])) {
    if (r.enabled === false) continue;
    if (r.scope && r.scope !== 'all') {
      if (r.scope === 'local' && ctx.isStrm) continue;
      if (r.scope === 'strmRemote' && !(ctx.isStrm && ctx.strmKind === 'remote')) continue;
      if (r.scope === 'strmRelative' && !(ctx.isStrm && ctx.strmKind === 'relative')) continue;
    }
    const next = transform(p, r.mode, r.from, r.to);
    if (next !== p) ctx.mappingTrace?.push(`${r.mode}:${r.from}→${r.to}`);
    p = next;
  }
  return p;
}

/** 对应原 alistRawUrlMapping */
export function applyRawUrlMapping(url, cfg) {
  let u = String(url ?? '');
  for (const r of (cfg.mapping?.rawUrlMapping || [])) {
    if (r.enabled === false) continue;
    u = transform(u, r.mode, r.from, r.to);
  }
  return u;
}

/** 对应原 mediaMountPath：去掉挂载前缀，得到 OpenList 内路径 */
export function stripMountPath(p, cfg) {
  const mounts = (cfg.redirect?.mountPaths || []).filter(Boolean).sort((a, b) => b.length - a.length);
  for (const m of mounts) {
    if (p.startsWith(m)) {
      let rest = p.slice(m.length);
      if (!rest.startsWith('/')) rest = '/' + rest;
      return { ok: true, path: rest, mount: m };
    }
  }
  // 没有挂载前缀时，路径本身就视作 OpenList 路径
  return mounts.length ? { ok: false, path: p, mount: null } : { ok: true, path: p, mount: null };
}

export function matchStrmLastLink(link, cfg) {
  for (const r of (cfg.client?.strmLastLinkRules || [])) {
    if (r.enabled === false) continue;
    const parts = String(r.value || '').split('|').map(s => s.trim()).filter(Boolean);
    if (parts.some(v => oneMatch(r.op || 'startsWith', link, v))) return true;
  }
  return false;
}

export function matchClientSelfAlist(cfg, ctx) {
  for (const r of (cfg.client?.clientSelfAlistRules || [])) {
    if (r.enabled === false) continue;
    const rr = { enabled: true, field: r.field, op: r.op, value: r.value };
    if (matchRule(rr, ctx)) return r;
  }
  return null;
}

export function isLanIp(ip, cfg) {
  if (!ip) return false;
  const heads = cfg.client?.lanIpHeads || [];
  return heads.some(h => ip.startsWith(h)) || ip === '::1' || ip === '::ffff:127.0.0.1';
}
