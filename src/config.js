import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { log } from './logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');
export const DATA_DIR = process.env.ML_DATA_DIR || path.join(ROOT, 'data');
export const CONFIG_FILE = path.join(DATA_DIR, 'settings.json');
export const BACKUP_DIR = path.join(DATA_DIR, 'backups');
export const LOG_DIR = path.join(DATA_DIR, 'logs');

/* ------------------------------------------------------------------ *
 * 配置蓝图：界面表单、默认值、校验、导入导出全部由这里驱动
 * ------------------------------------------------------------------ */
export const SCHEMA = [
  {
    id: 'basic', title: '基础连接', icon: 'plug',
    desc: '填好这四项就能跑起来。地址都填「本程序所在机器能访问到」的地址，不用管公网。',
    fields: [
      { key: 'serverType', label: '媒体服务器类型', type: 'select', default: 'emby',
        options: [['emby', 'Emby'], ['jellyfin', 'Jellyfin']], help: 'Jellyfin 的接口路径与 Emby 略有不同，程序已自动适配。' },
      { key: 'embyHost', label: 'Emby / Jellyfin 内网地址', type: 'text', default: 'http://127.0.0.1:8096', required: true,
        placeholder: 'http://127.0.0.1:8096', help: '只走内网，用于查媒体路径和回源中转，不会暴露给外网。' },
      { key: 'embyApiKey', label: 'Emby API 密钥', type: 'password', default: '', required: true,
        placeholder: '控制台 → 高级 → API 密钥', help: 'Emby 控制台 → 齿轮 → 高级 → API 密钥，新建一个填进来。' },
      { key: 'openlistAddr', label: 'OpenList 内网地址', type: 'text', default: 'http://127.0.0.1:5244', required: true,
        placeholder: 'http://127.0.0.1:5244', help: 'OpenList（或 AList）的内网地址，通常为 5244 端口。' },
      { key: 'openlistToken', label: 'OpenList 令牌', type: 'password', default: '', required: true,
        placeholder: 'alist-xxxxxxxx', help: 'OpenList 后台 → 设置 → 其他 → 令牌；或管理员账户生成的 API 令牌。' },
      { key: 'openlistPublicAddr', label: 'OpenList 公网地址', type: 'text', default: '',
        placeholder: 'https://list.example.com（可留空）', help: '仅「客户端自取直链」规则需要；留空不影响普通 302。' },
      { key: 'listenPort', label: '对外服务端口', type: 'number', default: 8091, min: 1, max: 65535, required: true,
        help: '把原来给外网的 8096 换成这个端口。外网播放走这里，程序再决定 302 还是回源。改端口需重启程序。' },
      { key: 'bindHost', label: '监听网卡', type: 'select', default: '0.0.0.0',
        options: [['0.0.0.0', '全部网卡（推荐）'], ['127.0.0.1', '仅本机']], help: '群晖/Docker 部署保持默认。' },
      { key: 'trustProxy', label: '识别 X-Forwarded-For', type: 'bool', default: true,
        help: '前面挂了反代/CDN 时开启，才能拿到真实客户端 IP 用于规则判断。' },
    ],
  },
  {
    id: 'redirect', title: '302 行为', icon: 'bolt',
    desc: '控制什么时候直连网盘、什么时候回源，以及兜底策略。',
    fields: [
      { key: 'mountPaths', label: '本地挂载根路径', type: 'lines', default: ['/mnt'],
        placeholder: '一行一个，例如 /mnt', help: 'Emby 入库路径里多出来的挂载前缀。程序会先去掉它，剩下的就是 OpenList 里的路径。若全部用 strm 文件，这里留空。' },
      { key: 'strmSupport', label: '支持 strm 文件', type: 'bool', default: true,
        help: 'strm 内容是一行网址时，直接把该网址作为 302 目标。' },
      { key: 'strmRelativeToOpenlist', label: 'strm 相对路径转 OpenList 直链', type: 'bool', default: false,
        help: 'strm 内容是 /电影/xxx.mkv 这种以 / 开头时，自动去 OpenList 换取直链。' },
      { key: 'defaultRoute', label: '规则都不命中时', type: 'select', default: 'redirect',
        options: [['redirect', '直链 302（推荐）'], ['proxy', '回源中转']], help: '对应原项目 routeRule 的默认行为。' },
      { key: 'disableTranscode', label: '禁用转码 / 保留码率选项', type: 'bool', default: true,
        help: '移除播放请求里的转码参数，避免流量回到服务器；对应原 transcodeConfig.enable=false。' },
      { key: 'redirectCheckEnable', label: '302 前先检查直链有效性', type: 'bool', default: false,
        help: '发 HEAD 请求验证直链，失败则回源。会更慢一点，排错时很有用。' },
      { key: 'fallbackUseOriginal', label: '查询失败时回源中转', type: 'bool', default: true,
        help: 'Emby 或 OpenList 查询失败后，把请求原样交给媒体服务器（否则返回 500）。' },
      { key: 'browserProxyMode', label: '浏览器兼容模式（网页版播放）', type: 'select', default: 'off',
        options: [['off', '关闭 · 302 直连（默认）'], ['115', '仅 115 网盘代取'], ['all', '全部网盘代取（网页版推荐）']],
        help: 'Emby 网页版播放器受跨域(CORS)限制，且 115 直链签名绑定 User-Agent，浏览器直接 302 会报「当前没有兼容的流」。开启后由本程序代取直链流并转发给浏览器（同源、不带 UA），代价是播放流量经过本机。用客户端 App / Infuse 时可保持关闭以走纯 302 直连。' },
      { key: 'blockDownload', label: '全局禁止下载', type: 'bool', default: false,
        help: '对 Download 接口直接返回 403；也可用「路由规则」做更精细的控制。' },
      { key: 'useRealFileName', label: '直链使用真实文件名', type: 'bool', default: false,
        help: '方便第三方播放器识别，但中文未编码可能有兼容问题，出问题就关掉。' },
      { key: 'openlistSignEnable', label: 'OpenList 启用了签名(sign)', type: 'bool', default: false,
        help: '与 OpenList 全局设置 → 签名 保持一致；开启后「客户端自取直链」生成的 /d 地址会附带签名参数。' },
      { key: 'openlistSignExpire', label: 'OpenList 直链有效期（小时）', type: 'number', default: 12, min: 1, max: 168,
        help: '需与 OpenList 全局设置 → 直链有效期 一致；开启 sign 时用于签名。' },
      { key: 'requestTimeout', label: '上游超时（秒）', type: 'number', default: 20, min: 3, max: 120 },
    ],
  },
  {
    id: 'mapping', title: '路径映射', icon: 'route',
    desc: '把 Emby 里的路径「翻译」成 OpenList 里的路径。从上到下依次执行，别让规则重叠。',
    fields: [
      { key: 'mediaPathMapping', label: '媒体路径映射', type: 'list', default: [],
        columns: [
          { key: 'enabled', label: '启用', type: 'bool', width: '70px', default: true },
          { key: 'mode', label: '方式', type: 'select', width: '120px', default: 'replace',
            options: [['replace', '替换一次'], ['replaceAll', '全部替换'], ['prepend', '前插'], ['append', '尾插']] },
          { key: 'scope', label: '作用范围', type: 'select', width: '120px', default: 'all',
            options: [['all', '全部'], ['local', '仅本地路径'], ['strmRemote', '仅 strm 远程链接'], ['strmRelative', '仅 strm 相对路径']] },
          { key: 'from', label: '来源（含此字符串）', type: 'text', width: '1fr', placeholder: '/aliyun-01' },
          { key: 'to', label: '替换为 / 前插 / 尾插内容', type: 'text', width: '1fr', placeholder: '/aliyun-02' },
        ],
        help: '对应原 mediaPathMapping。例：Emby 路径是 /mnt/aliyun-01/电影，OpenList 里是 /aliyun-02/电影 → 填 /aliyun-01 → /aliyun-02。' },
      { key: 'rawUrlMapping', label: '直链地址映射', type: 'list', default: [],
        columns: [
          { key: 'enabled', label: '启用', type: 'bool', width: '70px', default: true },
          { key: 'mode', label: '方式', type: 'select', width: '120px', default: 'replace',
            options: [['replace', '替换一次'], ['replaceAll', '全部替换'], ['prepend', '前插'], ['append', '尾插']] },
          { key: 'from', label: '来源', type: 'text', width: '1fr', placeholder: 'http:' },
          { key: 'to', label: '目标', type: 'text', width: '1fr', placeholder: 'https:' },
        ],
        help: '仅对 OpenList 返回的 raw_url 生效，对应原 alistRawUrlMapping。' },
    ],
  },
  {
    id: 'rules', title: '路由规则', icon: 'filter',
    desc: '按顺序匹配，第一条命中的规则生效。用于「某些路径走中转」「禁止某些客户端下载」等。',
    fields: [
      { key: 'routeRules', label: '规则列表', type: 'list', default: [],
        columns: [
          { key: 'enabled', label: '启用', type: 'bool', width: '70px', default: true },
          { key: 'mode', label: '处理方式', type: 'select', width: '130px', default: 'proxy',
            options: [['redirect', '直链 302'], ['proxy', '回源中转'], ['transcode', '允许转码'], ['block', '完全屏蔽'], ['blockDownload', '只禁下载'], ['blockPlay', '只禁播放']] },
          { key: 'field', label: '判断依据', type: 'select', width: '150px', default: 'filePath',
            options: [['filePath', '文件路径'], ['alistRes', '网盘直链'], ['clientIp', '客户端 IP'], ['userAgent', 'User-Agent'], ['xEmbyClient', 'X-Emby-Client'], ['userId', '用户 ID'], ['deviceId', '设备 ID'], ['deviceName', '设备名称'], ['isDownload', '是否下载'], ['bitrate', '码率(bps)']] },
          { key: 'op', label: '匹配', type: 'select', width: '130px', default: 'startsWith',
            options: [['startsWith', '开头是'], ['endsWith', '结尾是'], ['includes', '包含'], ['regex', '正则'], ['eq', '等于'], ['not', '不包含'], ['gt', '大于'], ['lt', '小于']] },
          { key: 'value', label: '匹配值（多个用 | 分隔，任一命中）', type: 'text', width: '1fr', placeholder: '/mnt/sda1' },
        ],
        help: '对应原 routeRule。例如「文件路径 开头是 /mnt/sda1 → 回源中转」「User-Agent 包含 Infuse-Download → 只禁下载」。' },
    ],
  },
  {
    id: 'client', title: '客户端规则', icon: 'devices',
    desc: '进阶功能，一般保持默认（空）即可。',
    fields: [
      { key: 'clientSelfAlistRules', label: '客户端自取直链', type: 'list', default: [],
        columns: [
          { key: 'enabled', label: '启用', type: 'bool', width: '70px', default: true },
          { key: 'field', label: '判断依据', type: 'select', width: '140px', default: 'alistRes', options: [['alistRes', '网盘直链'], ['filePath', '文件路径']] },
          { key: 'op', label: '匹配', type: 'select', width: '120px', default: 'includes', options: [['includes', '包含'], ['startsWith', '开头是'], ['endsWith', '结尾是'], ['regex', '正则']] },
          { key: 'value', label: '匹配值', type: 'text', width: '1fr', placeholder: '115.com' },
          { key: 'host', label: '转发给客户端的 OpenList 地址', type: 'text', width: '1fr', placeholder: '留空则用上方公网地址' },
        ],
        help: '对应原 clientSelfAlistRule。命中时不由服务端取直链，而是把 OpenList 的 /d 播放地址交给客户端；Infuse 拖 115 进度条时常用。需填 OpenList 公网地址。' },
      { key: 'strmLastLinkRules', label: 'strm 链接跟随重定向', type: 'list', default: [],
        columns: [
          { key: 'enabled', label: '启用', type: 'bool', width: '70px', default: true },
          { key: 'op', label: '匹配', type: 'select', width: '130px', default: 'startsWith', options: [['startsWith', '开头是'], ['includes', '包含'], ['regex', '正则']] },
          { key: 'value', label: '匹配值（多个用 | 分隔）', type: 'text', width: '1fr', placeholder: 'http://172. | http://10.' },
        ],
        help: '对应原 redirectStrmLastLinkRule。strm 里是内网 AList 地址时，服务端先跟随一次重定向拿到最终直链再 302。' },
      { key: 'lanIpHeads', label: '内网 IP 前缀', type: 'lines', default: ['172.', '10.', '192.', '127.', '[fd00:'],
        help: '用于判断客户端是否在内网，对应原 strHead.lanIp。' },
    ],
  },
  {
    id: 'cache', title: '缓存与性能', icon: 'database',
    desc: '短时间内重复播放同一资源不再重复请求 OpenList。',
    fields: [
      { key: 'enable', label: '开启直链缓存', type: 'bool', default: true },
      { key: 'ttlSeconds', label: '缓存有效期（秒）', type: 'number', default: 300, min: 10, max: 86400,
        help: '建议小于 OpenList 直链有效期，避免用到过期链接。' },
      { key: 'keyByDevice', label: '缓存键区分设备', type: 'bool', default: false,
        help: '开启后按「资源 + 设备」缓存，命中率降低，但按设备区分的路由规则才准确。' },
      { key: 'maxEntries', label: '最大缓存条数', type: 'number', default: 2000, min: 100, max: 50000 },
    ],
  },
  {
    id: 'system', title: '系统与安全', icon: 'shield',
    desc: '如果管理后台要暴露到公网，务必设置密码。',
    fields: [
      { key: 'adminPassword', label: '管理后台密码', type: 'password', default: '',
        placeholder: '留空 = 不鉴权', help: '设置后打开配置界面需要输入密码；仅影响 /__admin 后台，不影响播放。' },
      { key: 'logLevel', label: '日志级别', type: 'select', default: 'info',
        options: [['debug', '调试 debug'], ['info', '常规 info'], ['warn', '警告 warn'], ['error', '仅错误 error']] },
      { key: 'logToFile', label: '日志写入文件', type: 'bool', default: true, help: '写入 data/logs/medialinker.log。' },
      { key: 'maxLogLines', label: '界面保留日志条数', type: 'number', default: 300, min: 50, max: 2000 },
    ],
  },
];

export const FIELD_MAP = {};
for (const g of SCHEMA) for (const f of g.fields) FIELD_MAP[`${g.id}.${f.key}`] = f;

function defaults() {
  const c = {};
  for (const g of SCHEMA) {
    c[g.id] = {};
    for (const f of g.fields) c[g.id][f.key] = clone(f.default);
  }
  return c;
}

function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

export const DEFAULT_CONFIG = defaults();

let current = defaults();
const listeners = new Set();

export function getConfig() { return current; }
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function loadConfig() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.mkdirSync(LOG_DIR, { recursive: true });
    if (fs.existsSync(CONFIG_FILE)) {
      const saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      current = merge(defaults(), saved);
      log('info', 'config', `已载入配置 ${CONFIG_FILE}`);
    } else {
      current = defaults();
      writeAtomic(current);
      log('info', 'config', `首次启动，已生成默认配置 ${CONFIG_FILE}`);
    }
  } catch (e) {
    log('error', 'config', '配置读取失败，使用默认配置：' + e.message);
    current = defaults();
  }
  emit();
  return current;
}

function merge(base, saved) {
  if (!saved || typeof saved !== 'object') return base;
  for (const g of SCHEMA) {
    const s = saved[g.id];
    if (!s || typeof s !== 'object') continue;
    for (const f of g.fields) {
      if (s[f.key] === undefined) continue;
      const v = s[f.key];
      if (f.type === 'lines' && !Array.isArray(v)) continue;
      if (f.type === 'list' && !Array.isArray(v)) continue;
      if (f.type === 'number' && typeof v !== 'number') continue;
      if (f.type === 'bool' && typeof v !== 'boolean') continue;
      if ((f.type === 'text' || f.type === 'password' || f.type === 'select') && typeof v !== 'string') continue;
      base[g.id][f.key] = v;
    }
  }
  return base;
}

export function validate(cfg) {
  const errors = [];
  for (const g of SCHEMA) {
    for (const f of g.fields) {
      const v = cfg?.[g.id]?.[f.key];
      if (f.required && (v === '' || v === undefined || v === null)) errors.push(`${g.title} → ${f.label} 不能为空`);
      if (f.type === 'number' && typeof v === 'number') {
        if (f.min !== undefined && v < f.min) errors.push(`${f.label} 不能小于 ${f.min}`);
        if (f.max !== undefined && v > f.max) errors.push(`${f.label} 不能大于 ${f.max}`);
      }
      if (f.type === 'lines' && v && !Array.isArray(v)) errors.push(`${f.label} 应为多行文本`);
      if (f.type === 'list' && v && !Array.isArray(v)) errors.push(`${f.label} 应为列表`);
    }
  }
  // 地址格式
  const urls = [['basic.embyHost', 'Emby 地址'], ['basic.openlistAddr', 'OpenList 地址']];
  for (const [k, label] of urls) {
    const v = cfg?.basic?.[k.split('.')[1]];
    if (v && !/^https?:\/\//i.test(v)) errors.push(`${label} 必须以 http:// 或 https:// 开头`);
  }
  return errors;
}

function writeAtomic(cfg) {
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
  fs.renameSync(tmp, CONFIG_FILE);
}

export function saveConfig(input, { backup = true } = {}) {
  const merged = merge(defaults(), input);
  const errors = validate(merged);
  if (errors.length) return { ok: false, errors };
  if (backup && fs.existsSync(CONFIG_FILE)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(CONFIG_FILE, path.join(BACKUP_DIR, `settings-${stamp}.json`));
    pruneBackups();
  }
  writeAtomic(merged);
  const changed = JSON.stringify(current) !== JSON.stringify(merged);
  current = merged;
  if (changed) log('info', 'config', '配置已更新并即时生效（无需重启）');
  emit();
  return { ok: true, changed };
}

function pruneBackups(keep = 30) {
  const files = listBackups();
  for (const f of files.slice(keep)) {
    try { fs.unlinkSync(path.join(BACKUP_DIR, f.name)); } catch { /* ignore */ }
  }
}

export function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR).filter(n => n.endsWith('.json')).sort().reverse().map(n => {
    const st = fs.statSync(path.join(BACKUP_DIR, n));
    return { name: n, size: st.size, time: st.mtime.toISOString() };
  });
}

export function restoreBackup(name) {
  if (!/^settings-[\w-]+\.json$/.test(name)) return { ok: false, error: '非法备份名' };
  const p = path.join(BACKUP_DIR, name);
  if (!fs.existsSync(p)) return { ok: false, error: '备份不存在' };
  const data = JSON.parse(fs.readFileSync(p, 'utf8'));
  return saveConfig(data, { backup: true });
}

function emit() { for (const fn of listeners) { try { fn(current); } catch (e) { log('warn', 'config', '配置变更回调失败: ' + e.message); } } }

/** 从旧版 constant.js 中抽取能对应到新配置的主要字段 */
export function importConstantJs(source) {
  const out = clone(current);
  const notes = [];
  const str = (name) => {
    const m = source.match(new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*(["'\`])([\\s\\S]*?)\\1\\s*;`));
    return m ? m[2] : undefined;
  };
  const bool = (name) => {
    const m = source.match(new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*(true|false)\\s*;`));
    return m ? m[1] === 'true' : undefined;
  };
  const arrayOfStrings = (name) => {
    const m = source.match(new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*\\[([\\s\\S]*?)\\];`));
    if (!m) return undefined;
    return [...m[1].matchAll(/["'`]([^"'`]*)["'`]/g)].map(x => x[1]);
  };
  const assign = (pathStr, val, label) => {
    if (val === undefined) return;
    const [g, k] = pathStr.split('.');
    out[g][k] = val;
    notes.push(label);
  };
  assign('basic.embyHost', str('embyHost'), 'embyHost');
  assign('basic.embyApiKey', str('embyApiKey'), 'embyApiKey');
  assign('basic.openlistAddr', str('alistAddr'), 'alistAddr → OpenList 内网地址');
  assign('basic.openlistToken', str('alistToken'), 'alistToken → OpenList 令牌');
  assign('basic.openlistPublicAddr', str('alistPublicAddr') === 'http://youralist.com:5244' ? '' : str('alistPublicAddr'), 'alistPublicAddr');
  assign('redirect.mountPaths', arrayOfStrings('mediaMountPath')?.filter(Boolean), 'mediaMountPath');
  assign('redirect.redirectCheckEnable', bool('redirectCheckEnable'), 'redirectCheckEnable');
  assign('redirect.fallbackUseOriginal', bool('fallbackUseOriginal'), 'fallbackUseOriginal');
  assign('redirect.openlistSignExpire', (() => {
    const m = source.match(/alistSignExpireTime\s*=\s*(\d+)/); return m ? Number(m[1]) : undefined;
  })(), 'alistSignExpireTime');
  assign('redirect.disableTranscode', (() => {
    const m = source.match(/transcodeConfig\s*=\s*\{[\s\S]*?enable\s*:\s*(true|false)/); return m ? m[1] !== 'true' : undefined;
  })(), 'transcodeConfig.enable(取反)');
  assign('client.lanIpHeads', (() => {
    const m = source.match(/lanIp\s*:\s*\[([\s\S]*?)\]/);
    if (!m) return undefined;
    return [...m[1].matchAll(/["'`]([^"'`]*)["'`]/g)].map(x => x[1]);
  })(), 'strHead.lanIp');
  assign('cache.enable', (() => {
    const m = source.match(/routeCacheConfig\s*=\s*\{[\s\S]*?enable\s*:\s*(true|false)/); return m ? m[1] === 'true' : undefined;
  })(), 'routeCacheConfig.enable');
  assign('system.logLevel', undefined, '');
  // 路径映射：只导入未被注释的简单规则 [0,0,"from","to"]
  const mp = source.match(/const\s+mediaPathMapping\s*=\s*\[([\s\S]*?)\n\];/);
  if (mp) {
    const rows = [];
    const modeMap = { 0: 'replace', 1: 'prepend', 2: 'append', 3: 'replaceAll' };
    const scopeMap = { 0: 'local', 1: 'strmRelative', 2: 'strmRemote', 3: 'all' };
    for (const line of mp[1].split('\n')) {
      if (/^\s*\/\//.test(line)) continue;
      const m = line.match(/^\s*\[\s*(\d)\s*,\s*(\d)\s*,\s*["'`]([^"'`]+)["'`]\s*,\s*["'`]([^"'`]*)["'`]\s*\]/);
      if (m) rows.push({ enabled: true, mode: modeMap[m[1]] || 'replace', scope: scopeMap[m[2]] || 'all', from: m[3], to: m[4] });
    }
    if (rows.length) { out.mapping.mediaPathMapping = rows; notes.push(`mediaPathMapping (${rows.length} 条)`); }
  }
  // 路由规则：导入未被注释的简单规则 ["mode", "filePath", op, "value"]
  const rr = source.match(/const\s+routeRule\s*=\s*\[([\s\S]*?)\n\];/);
  if (rr) {
    const rows = [];
    const opMap = { 0: 'startsWith', 1: 'endsWith', 2: 'includes', 3: 'regex' };
    for (const line of rr[1].split('\n')) {
      if (/^\s*\/\//.test(line)) continue;
      const m = line.match(/^\s*\[\s*["'`](redirect|proxy|transcode|block|blockDownload|blockPlay)["'`]\s*,\s*["'`](filePath|alistRes)["'`]\s*,\s*(\d)\s*,\s*["'`]([^"'`]+)["'`]\s*\]/);
      if (m) rows.push({ enabled: true, mode: m[1], field: m[2], op: opMap[m[3]] || 'includes', value: m[4] });
    }
    if (rows.length) { out.rules.routeRules = rows; notes.push(`routeRule (${rows.length} 条)`); }
  }
  return { config: out, notes };
}
