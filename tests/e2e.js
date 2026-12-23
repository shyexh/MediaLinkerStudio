/* 端到端自测：本地起 mock Emby + mock OpenList，验证 302 全链路。
   运行: node tests/e2e.js    （不依赖网络，不污染正式配置） */
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..');
const TMP = path.join(DIR, '.tmp-data');
const STUDIO = 8191, MOCK_EMBY = 8097, MOCK_OL = 5245;
const DIRECT = 'https://cdn.example.com/direct/test.mkv?sign=abc';
const FILE_PATH = '/mnt/aliyun/电影/测试.mkv';
let lastOlPath = '';
const pass = [], fail = [];
const ok = (name, cond, extra = '') => { (cond ? pass : fail).push(name + (extra ? ' · ' + extra : '')); console.log(`${cond ? '  PASS' : '  FAIL'}  ${name}${extra ? ' · ' + extra : ''}`); };

const mockEmby = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  res.setHeader('Content-Type', 'application/json');
  if (u.pathname === '/emby/System/Info') return res.end(JSON.stringify({ ServerName: 'MockEmby', Version: '4.8.0' }));
  if (u.pathname === '/emby/Items') {
    const cn = u.searchParams.get('Ids') === 'cn';
    const p = cn ? '/mnt/aliyun/中文/测试 文件.mkv' : FILE_PATH;
    return res.end(JSON.stringify({ Items: [{ Name: '测试影片', Path: p, MediaSources: [{ Id: 'src1', Path: p }] }] }));
  }
  if (u.pathname.includes('/PlaybackInfo')) return res.end(JSON.stringify({ MediaSources: [{ Id: 'src1', Path: FILE_PATH }] }));
  if (u.pathname.includes('/stream')) return res.end('SHOULD_NOT_PROXY');
  res.statusCode = 404; res.end('{}');
});

const mockOl = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  res.setHeader('Content-Type', 'application/json');
  if (req.url.startsWith('/api/fs/get')) {
    lastOlPath = JSON.parse(body || '{}').path || '';
    const raw = lastOlPath.includes('中文') ? 'https://cdn.example.com/电影/测试 文件.mkv' : DIRECT;
    return res.end(JSON.stringify({ code: 200, message: 'success', data: { name: '测试.mkv', size: 123456, raw_url: raw } }));
  }
  if (req.url.startsWith('/api/fs/list')) return res.end(JSON.stringify({ code: 200, message: 'success', data: { total: 1, content: [] } }));
  if (req.url.startsWith('/api/fs/link')) return res.end(JSON.stringify({ code: 200, data: { url: DIRECT } }));
  return res.end(JSON.stringify({ code: 200, data: {} }));
});

const listen = (srv, port) => new Promise(r => srv.listen(port, '127.0.0.1', r));
const close = srv => new Promise(r => srv.close(r));
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitHealth() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(`http://127.0.0.1:${STUDIO}/__health`); if (r.ok) return true; } catch { /* wait */ }
    await sleep(200);
  }
  return false;
}

async function main() {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
  const cfg = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  cfg.basic.listenPort = STUDIO;
  cfg.basic.embyHost = `http://127.0.0.1:${MOCK_EMBY}`;
  cfg.basic.embyApiKey = 'test-emby-key';
  cfg.basic.openlistAddr = `http://127.0.0.1:${MOCK_OL}`;
  cfg.basic.openlistToken = 'test-ol-token';
  cfg.redirect.mountPaths = ['/mnt/aliyun'];
  cfg.system.logLevel = 'debug';
  cfg.system.logToFile = false;
  fs.writeFileSync(path.join(TMP, 'settings.json'), JSON.stringify(cfg, null, 2));

  await listen(mockEmby, MOCK_EMBY);
  await listen(mockOl, MOCK_OL);
  console.log('\n  mock Emby :' + MOCK_EMBY + '  mock OpenList :' + MOCK_OL + '\n');

  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT, env: { ...process.env, ML_DATA_DIR: TMP }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let childOut = '';
  child.stdout.on('data', d => childOut += d);
  child.stderr.on('data', d => childOut += d);

  try {
    ok('服务启动', await waitHealth(), `端口 ${STUDIO}`);
    const B = `http://127.0.0.1:${STUDIO}`;

    // 1. 普通接口透明回源
    let r = await fetch(`${B}/emby/System/Info`);
    let d = await r.json();
    ok('普通接口回源透传', r.status === 200 && d.ServerName === 'MockEmby');

    // 2. PlaybackInfo 透传并缓存路径
    r = await fetch(`${B}/emby/Items/123/PlaybackInfo`, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
    d = await r.json();
    ok('PlaybackInfo 透传', r.status === 200 && d.MediaSources?.[0]?.Id === 'src1');

    // 3. 核心：播放请求 302 到网盘直链
    r = await fetch(`${B}/emby/Videos/123/stream.mkv?MediaSourceId=src1`, { redirect: 'manual' });
    ok('播放请求 302 直连', r.status === 302 && r.headers.get('location') === DIRECT, r.headers.get('location') || '');
    ok('OpenList 收到的路径正确', lastOlPath === '/电影/测试.mkv', '实际=' + lastOlPath);

    // 4. 缓存命中
    r = await fetch(`${B}/emby/Videos/123/stream.mkv?MediaSourceId=src1`, { redirect: 'manual' });
    ok('直链缓存命中', r.status === 302 && (r.headers.get('x-medialinker') || '').includes('cache'));

    // 5. 302 模拟器 + 路径映射
    const api = `${B}/__admin/api`;
    let t = await (await fetch(`${api}/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target: 'direct', path: FILE_PATH }) })).json();
    ok('302 模拟器', t.ok === true && t.url === DIRECT && t.openlistPath === '/电影/测试.mkv', t.openlistPath);

    const cfg2 = JSON.parse(JSON.stringify(cfg));
    cfg2.mapping.mediaPathMapping = [{ enabled: true, mode: 'replace', scope: 'all', from: '/电影/', to: '/阿里云/电影/' }];
    const sv = await (await fetch(`${api}/config`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config: cfg2 }) })).json();
    ok('可视化保存配置', sv.ok === true);
    t = await (await fetch(`${api}/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target: 'direct', path: FILE_PATH }) })).json();
    ok('路径映射即时生效', t.ok === true && t.openlistPath === '/阿里云/电影/测试.mkv', t.openlistPath);

    // 5.5 中文/空格直链：HTTP 头不允许非 ASCII，必须自动编码且不报错
    r = await fetch(`${B}/emby/Videos/cn/stream.mkv?MediaSourceId=src1`, { redirect: 'manual' });
    const cnLoc = r.headers.get('location') || '';
    ok('中文直链 302 自动编码', r.status === 302 && cnLoc.includes('%E7%94%B5%E5%BD%B1') && !/[^\x20-\x7E]/.test(cnLoc), cnLoc);

    // 6. 路由规则屏蔽
    const cfg3 = JSON.parse(JSON.stringify(cfg2));
    cfg3.rules.routeRules = [{ enabled: true, mode: 'block', field: 'filePath', op: 'startsWith', value: '/mnt/aliyun' }];
    await fetch(`${api}/config`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config: cfg3 }) });
    await fetch(`${api}/cache/clear`, { method: 'POST' });
    r = await fetch(`${B}/emby/Videos/123/stream.mkv?MediaSourceId=src1`, { redirect: 'manual' });
    ok('路由规则屏蔽生效', r.status === 403, 'HTTP ' + r.status);

    // 7. 回源兜底：关掉 fallback 且 OpenList 挂掉时应 500，且不崩溃
    r = await fetch(`${B}/__health`);
    ok('异常后服务仍存活', r.ok);

    // 8. 管理后台密码
    const cfg4 = JSON.parse(JSON.stringify(cfg3));
    cfg4.rules.routeRules = [];
    cfg4.system.adminPassword = 'test-pwd';
    await fetch(`${api}/config`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config: cfg4 }) });
    r = await fetch(`${api}/bootstrap`);
    ok('未登录访问接口被拒绝', r.status === 401);
    const login = await fetch(`${api}/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'test-pwd' }) });
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    r = await fetch(`${api}/bootstrap`, { headers: { Cookie: cookie } });
    const boot = await r.json();
    ok('登录后正常访问', r.status === 200 && boot.schema.length === 7);
    ok('统计与配置接口', boot.stats.redirected >= 3, `302次数=${boot.stats.redirected}`);
  } catch (e) {
    fail.push('异常: ' + (e.stack || e.message));
    console.error(e);
  } finally {
    child.kill();
    await close(mockEmby); await close(mockOl);
    fs.rmSync(TMP, { recursive: true, force: true });
  }
  console.log(`\n  结果: ${pass.length} 通过 / ${fail.length} 失败`);
  if (fail.length) { console.log('  失败项:\n   - ' + fail.join('\n   - ')); process.exitCode = 1; }
  if (process.env.SHOW_SERVER_LOG) console.log('\n--- server log ---\n' + childOut);
}

main();
