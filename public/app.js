/* MediaLinker Studio 前端：由后端 SCHEMA 驱动生成全部表单 */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = o => JSON.parse(JSON.stringify(o));

const ICONS = {
  plug: '<circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M2 12h4M18 12h4M4.9 19.1l2.8-2.8M16.3 7.7l2.8-2.8"/>',
  bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
  route: '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h6a3 3 0 0 0 3-3V9"/>',
  filter: '<path d="M3 5h18l-7 8v6l-4 2v-8z"/>',
  devices: '<rect x="2" y="4" width="14" height="10" rx="1"/><rect x="16" y="9" width="6" height="11" rx="1"/><path d="M6 18h6"/>',
  database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v7c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12v7c0 1.7 3.6 3 8 3s8-1.3 8-3v-7"/>',
  shield: '<path d="M12 2l8 3v6c0 5-3.4 9-8 11-4.6-2-8-6-8-11V5z"/><path d="M9 12l2 2 4-4"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/>',
  terminal: '<rect x="2" y="3" width="20" height="18" rx="2"/><path d="M6 8l3 3-3 3M12 16h6"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v11h14V9M9 13h6"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
};
const icon = n => `<svg viewBox="0 0 24 24">${ICONS[n] || ICONS.plug}</svg>`;

const TOOLS = [
  { id: 'tool-check', title: '自检与测试', icon: 'check' },
  { id: 'tool-logs', title: '实时日志', icon: 'terminal' },
  { id: 'tool-backup', title: '备份与导入', icon: 'archive' },
  { id: 'tool-status', title: '运行状态', icon: 'activity' },
];

const state = { schema: [], config: {}, original: {}, status: {}, stats: {}, view: 'basic', dirty: false, sse: null };

/* ---------------- 启动 ---------------- */
async function boot() {
  const r = await fetch('/__admin/api/bootstrap');
  if (r.status === 401) { $('#loginMask').classList.remove('hidden'); bindLogin(); return; }
  const d = await r.json();
  state.schema = d.schema; state.config = d.config; state.original = clone(d.config);
  state.status = d.status; state.stats = d.stats;
  $('#pillPort').textContent = '端口 ' + d.status.port;
  $('#pillVersion').textContent = 'v' + d.version;
  $('#sideMeta').textContent = `配置 ${d.status.configFile || 'settings.json'}`;
  renderNav(); renderView(); bindTop(); bindServiceControls();
}
function bindLogin() {
  const go = async () => {
    const r = await fetch('/__admin/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('#loginPwd').value }) });
    if (r.ok) location.reload(); else $('#loginErr').textContent = '密码不正确，请重试';
  };
  $('#btnLogin').onclick = go;
  $('#loginPwd').onkeydown = e => { if (e.key === 'Enter') go(); };
  $('#loginPwd').focus();
}

/* ---------------- 导航 ---------------- */
function renderNav() {
  $('#nav').innerHTML = state.schema.map((g, i) =>
    `<div class="nav-item ${state.view === g.id ? 'active' : ''}" data-view="${g.id}">${icon(g.icon)}<span>${esc(g.title)}</span><span class="num">${i + 1}</span></div>`).join('');
  $('#navTools').innerHTML = TOOLS.map(t =>
    `<div class="nav-item ${state.view === t.id ? 'active' : ''}" data-view="${t.id}">${icon(t.icon)}<span>${esc(t.title)}</span></div>`).join('');
  document.querySelectorAll('.nav-item').forEach(el => el.onclick = () => switchView(el.dataset.view));
}
function switchView(v) {
  if (state.dirty && !confirm('有未保存的更改，确定离开这一页吗？')) return;
  closeSSE();
  state.view = v; renderNav(); renderView();
  $('.content').scrollTop = 0;
}

/* ---------------- 视图 ---------------- */
function renderView() {
  const g = state.schema.find(x => x.id === state.view);
  if (g) {
    $('#viewTitle').textContent = g.title;
    $('#viewDesc').textContent = g.desc || '';
    $('#viewBody').innerHTML = `<div class="card"><div class="card-title">${esc(g.title)}</div><div class="card-desc">以下改动点击右上角「保存并生效」后立即生效，不需要重启服务。</div>${g.fields.map(f => renderField(g, f)).join('')}</div>`;
    bindFields();
  } else {
    const t = TOOLS.find(x => x.id === state.view);
    $('#viewTitle').textContent = t.title;
    $('#viewDesc').textContent = ({ 'tool-check': '一键检查各环节是否连通，并模拟一次 302 直链生成。', 'tool-logs': '实时查看播放请求、路径解析与 302 结果，排查问题最有用。', 'tool-backup': '每次保存都会自动留一份历史配置，可随时回滚；也支持从旧版 constant.js 导入。', 'tool-status': '服务运行概况与运行态统计。' })[state.view];
    renderTool(state.view);
  }
  updateDirty();
}

function renderField(g, f) {
  const v = state.config[g.id][f.key];
  const id = `f-${g.id}-${f.key}`;
  const label = `<div class="field-label">${esc(f.label)}${f.required ? '<span class="req">*</span>' : ''}${f.help && f.type !== 'list' ? `<div class="field-help">${esc(f.help)}</div>` : ''}</div>`;
  let ctrl = '';
  const attr = `id="${id}" data-g="${g.id}" data-k="${f.key}" data-t="${f.type}"`;
  switch (f.type) {
    case 'bool':
      ctrl = `<label class="switch"><input type="checkbox" ${attr} ${v ? 'checked' : ''}><span class="track"></span><span class="sw-label">${v ? '已开启' : '已关闭'}</span></label>`; break;
    case 'select':
      ctrl = `<select ${attr}>${f.options.map(([val, txt]) => `<option value="${esc(val)}" ${v === val ? 'selected' : ''}>${esc(txt)}</option>`).join('')}</select>`; break;
    case 'number':
      ctrl = `<input type="number" ${attr} value="${esc(v)}" ${f.min !== undefined ? `min="${f.min}"` : ''} ${f.max !== undefined ? `max="${f.max}"` : ''}>`; break;
    case 'password':
      ctrl = `<input type="password" ${attr} value="${esc(v)}" placeholder="${esc(f.placeholder || '')}" autocomplete="off">`; break;
    case 'lines':
      ctrl = `<textarea ${attr} placeholder="${esc(f.placeholder || '')}">${esc(Array.isArray(v) ? v.join('\n') : '')}</textarea>`; break;
    case 'list':
      ctrl = renderList(g, f, id); break;
    default:
      ctrl = `<input type="text" ${attr} value="${esc(v)}" placeholder="${esc(f.placeholder || '')}">`;
  }
  return `<div class="field">${label}<div class="field-control">${ctrl}${f.type === 'list' ? `<div class="hint">${esc(f.help || '')}</div>` : ''}</div></div>`;
}

function renderList(g, f, id) {
  const rows = state.config[g.id][f.key] || [];
  const cols = f.columns;
  const grid = cols.map(c => c.width || '1fr').join(' ');
  const head = `<div class="list-head" style="grid-template-columns:${grid} 30px">${cols.map(c => `<div>${esc(c.label)}</div>`).join('')}<div></div></div>`;
  const body = rows.length ? rows.map((row, ri) =>
    `<div class="list-row" style="grid-template-columns:${grid} 30px" data-g="${g.id}" data-k="${f.key}" data-ri="${ri}">` +
    cols.map(c => {
      const val = row[c.key] === undefined ? (c.default ?? '') : row[c.key];
      if (c.type === 'bool') return `<div class="cell-bool"><input type="checkbox" data-c="${c.key}" ${val ? 'checked' : ''}></div>`;
      if (c.type === 'select') return `<select data-c="${c.key}">${c.options.map(([v2, t]) => `<option value="${esc(v2)}" ${val === v2 ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
      return `<input type="text" data-c="${c.key}" value="${esc(val)}" placeholder="${esc(c.placeholder || '')}">`;
    }).join('') + `<button class="btn-del" title="删除此行">×</button></div>`).join('')
    : `<div class="list-empty">暂无规则，点击下方「添加一条」开始</div>`;
  return `<div class="list-wrap" id="${id}">${head}${body}</div>
    <div class="list-tools"><button class="btn sm" data-add="${id}">+ 添加一条</button><span class="muted" style="font-size:11.5px">共 ${rows.length} 条 · 从上到下依次生效</span></div>`;
}

/* ---------------- 表单事件 ---------------- */
function bindFields() {
  document.querySelectorAll('#viewBody [data-t]').forEach(el => {
    const ev = el.type === 'checkbox' ? 'change' : 'input';
    el.addEventListener(ev, () => {
      const { g, k, t } = el.dataset;
      let val;
      if (t === 'bool') val = el.checked;
      else if (t === 'number') val = el.value === '' ? 0 : Number(el.value);
      else if (t === 'lines') val = el.value.split('\n').map(s => s.trim()).filter(Boolean);
      else val = el.value;
      state.config[g][k] = val;
      if (t === 'bool') el.parentElement.querySelector('.sw-label').textContent = val ? '已开启' : '已关闭';
      markDirty();
    });
  });
  document.querySelectorAll('#viewBody .list-row').forEach(row => {
    row.querySelectorAll('[data-c]').forEach(el => el.addEventListener(el.type === 'checkbox' ? 'change' : 'input', () => {
      const ri = Number(row.dataset.ri);
      state.config[row.dataset.g][row.dataset.k][ri][el.dataset.c] = el.type === 'checkbox' ? el.checked : el.value;
      markDirty();
    }));
    row.querySelector('.btn-del').onclick = () => {
      state.config[row.dataset.g][row.dataset.k].splice(Number(row.dataset.ri), 1);
      markDirty(); renderView();
    };
  });
  document.querySelectorAll('#viewBody [data-add]').forEach(btn => btn.onclick = () => {
    const wrap = document.getElementById(btn.dataset.add);
    const [g, k] = [wrap.querySelector('.list-row')?.dataset.g, wrap.querySelector('.list-row')?.dataset.k];
    // 空列表时从 id 反推
    const gid = g || btn.dataset.add.replace(/^f-/, '').split('-')[0];
    const kid = k || btn.dataset.add.replace(/^f-/, '').split('-').slice(1).join('-');
    const f = state.schema.find(x => x.id === gid)?.fields.find(x => x.key === kid);
    if (!f) return;
    const row = {};
    for (const c of f.columns) row[c.key] = c.default ?? (c.type === 'bool' ? true : '');
    state.config[gid][kid].push(row);
    markDirty(); renderView();
  });
}

function markDirty() { state.dirty = true; updateDirty(); }
function updateDirty() {
  $('#dirtyTip').classList.toggle('hidden', !state.dirty);
}
function bindTop() {
  $('#btnSave').onclick = save;
  $('#btnReset').onclick = () => { if (!state.dirty) return toast('没有需要撤销的更改'); if (confirm('撤销所有未保存的更改？')) { state.config = clone(state.original); state.dirty = false; renderView(); toast('已撤销'); } };
}
async function save() {
  const btn = $('#btnSave'); btn.disabled = true; btn.textContent = '保存中…';
  try {
    const r = await fetch('/__admin/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config: state.config }) });
    const d = await r.json();
    if (!r.ok || !d.ok) { toast('保存失败：' + (d.errors || [d.error]).join('；'), 'err'); return; }
    state.original = clone(state.config); state.dirty = false; updateDirty();
    toast(d.changed ? '已保存，配置即时生效' : '已保存（无变更）', 'ok');
    await refreshStatus();
  } catch (e) { toast('保存失败：' + e.message, 'err'); }
  finally { btn.disabled = false; btn.textContent = '保存并生效'; }
}
async function refreshStatus() {
  const d = await (await fetch('/__admin/api/bootstrap')).json();
  state.status = d.status; state.stats = d.stats;
}

/* ---------------- 工具页 ---------------- */
function renderTool(v) {
  const body = $('#viewBody');
  if (v === 'tool-check') {
    body.innerHTML = `<div class="tools-grid">
      <div class="tool-card"><h3>连通性自检</h3><p class="sub">依次测试 Emby、OpenList 是否可达，保存配置后再测更准确。</p>
        <div class="tool-row"><button class="btn sm" id="tEmby">测试 Emby</button><button class="btn sm" id="tOl">测试 OpenList</button></div>
        <div class="result" id="rTest">尚未测试</div></div>
      <div class="tool-card"><h3>302 直链模拟器</h3><p class="sub">填入 Emby 里的一个入库路径，看程序会换成什么直链。排错首选。</p>
        <input type="text" id="tPath" placeholder="/mnt/aliyun/电影/测试.mkv" style="margin-bottom:10px">
        <button class="btn sm" id="tDirect">模拟生成 302</button>
        <div class="result" id="rDirect">填入路径后点击测试</div></div>
      <div class="tool-card"><h3>运行态缓存</h3><p class="sub">直链缓存与 Emby 路径缓存。改完网盘文件后如仍播放旧链接，可清空。</p>
        <div class="tool-row"><button class="btn sm" id="tClearCache">清空缓存</button></div>
        <div class="result" id="rCache">缓存条目见「运行状态」</div></div>
    </div>`;
    const test = async (target, box, extra = {}) => {
      $(box).className = 'result'; $(box).textContent = '测试中…';
      try {
        const d = await (await fetch('/__admin/api/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target, ...extra }) })).json();
        $(box).className = 'result ' + (d.ok ? 'ok' : 'err');
        $(box).textContent = (d.ok ? '✓ ' : '✗ ') + (d.message || '') + (d.ms !== undefined ? `  (${d.ms}ms)` : '') +
          (d.url ? `\n\n直链地址:\n${d.url}\n\nOpenList 路径: ${d.openlistPath}\n文件名: ${d.name || '-'}\n大小: ${d.size || '-'}` : '') +
          (d.mappingTrace?.length ? `\n已应用映射: ${d.mappingTrace.join(' → ')}` : '');
      } catch (e) { $(box).className = 'result err'; $(box).textContent = e.message; }
    };
    $('#tEmby').onclick = () => test('emby', '#rTest');
    $('#tOl').onclick = () => test('openlist', '#rTest');
    $('#tDirect').onclick = () => { const p = $('#tPath').value.trim(); if (!p) return toast('请先填入一个入库路径'); test('direct', '#rDirect', { path: p }); };
    $('#tPath').onkeydown = e => { if (e.key === 'Enter') $('#tDirect').click(); };
    $('#tClearCache').onclick = async () => { await fetch('/__admin/api/cache/clear', { method: 'POST' }); $('#rCache').className = 'result ok'; $('#rCache').textContent = '✓ 缓存已清空'; refreshStatus(); };
  }

  if (v === 'tool-logs') {
    body.innerHTML = `<div class="card" style="max-width:1100px">
      <div class="card-title">实时日志</div><div class="card-desc">播放请求进来后，这里会显示路径解析、路由判断与 302 结果。开启 debug 级别可看到更多细节。</div>
      <div class="tool-row" style="margin-bottom:12px"><button class="btn sm" id="btnLogClear">清空显示</button><button class="btn sm" id="btnLogPause">暂停滚动</button><span class="muted" style="font-size:11.5px" id="logState">连接中…</span></div>
      <div class="logbox" id="logbox"></div></div>`;
    let paused = false;
    const append = item => {
      const box = $('#logbox'); if (!box) return;
      const d = document.createElement('div'); d.className = 'logline';
      d.innerHTML = `<span class="t">${esc(item.ts.replace('T', ' ').slice(0, 19))}</span> <span class="lv lv-${item.level}">${item.level.toUpperCase()}</span> <span class="tag">[${esc(item.tag)}]</span> ${esc(item.msg)}${item.extra ? ' ' + esc(JSON.stringify(item.extra)) : ''}`;
      box.appendChild(d);
      while (box.children.length > 600) box.removeChild(box.firstChild);
      if (!paused) box.scrollTop = box.scrollHeight;
    };
    $('#btnLogClear').onclick = () => { $('#logbox').innerHTML = ''; fetch('/__admin/api/logs/clear', { method: 'POST' }); };
    $('#btnLogPause').onclick = () => { paused = !paused; $('#btnLogPause').textContent = paused ? '继续滚动' : '暂停滚动'; };
    fetch('/__admin/api/logs?since=0').then(r => r.json()).then(d => d.logs.forEach(append));
    const es = new EventSource('/__admin/api/logs/stream');
    es.addEventListener('log', e => { try { append(JSON.parse(e.data)); } catch { } });
    es.onopen = () => { const el = $('#logState'); if (el) el.textContent = '● 已连接'; };
    es.onerror = () => { const el = $('#logState'); if (el) el.textContent = '○ 连接断开，重连中…'; };
    state.sse = es;
  }

  if (v === 'tool-backup') {
    body.innerHTML = `<div class="tools-grid">
      <div class="tool-card"><h3>配置历史 / 回滚</h3><p class="sub">每次保存自动生成备份，最多保留 30 份。</p>
        <div id="backupList"><div class="list-empty">载入中…</div></div>
        <div class="tool-row" style="margin-top:12px"><a href="/__admin/api/export" download><button class="btn sm">导出当前配置</button></a></div></div>
      <div class="tool-card"><h3>从旧版 constant.js 导入</h3>
        <p class="sub">把原 MediaLinker / embyExternalUrl 的 constant.js 内容粘贴进来，自动提取主要参数与简单规则，导入后可再检查一遍再保存。</p>
        <textarea class="import-area" id="importSrc" placeholder="粘贴 constant.js 全文…"></textarea>
        <div class="tool-row" style="margin-top:10px"><button class="btn sm" id="btnImport">解析并填入表单</button></div>
        <div class="result" id="rImport">尚未导入</div></div>
    </div>`;
    const loadB = async () => {
      const d = await (await fetch('/__admin/api/backups')).json();
      $('#backupList').innerHTML = d.backups.length ? d.backups.map(b =>
        `<div class="backup-item"><span class="name">${esc(b.name.replace('settings-', '').replace('.json', '').replace(/-/g, ' '))}</span><span class="muted">${(b.size / 1024).toFixed(1)}KB</span><button class="btn sm" data-r="${esc(b.name)}">恢复</button></div>`).join('')
        : '<div class="list-empty">暂无备份，保存一次配置后会出现</div>';
      $('#backupList').querySelectorAll('[data-r]').forEach(btn => btn.onclick = async () => {
        if (!confirm('恢复该备份？当前配置会自动再备份一份。')) return;
        const r = await (await fetch('/__admin/api/backups/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: btn.dataset.r }) })).json();
        toast(r.ok ? '已恢复，请重新载入页面查看' : '恢复失败：' + r.error, r.ok ? 'ok' : 'err');
        if (r.ok) setTimeout(() => location.reload(), 900);
      });
    };
    loadB();
    $('#btnImport').onclick = async () => {
      const src = $('#importSrc').value.trim();
      if (!src) return toast('请先粘贴 constant.js 内容');
      const d = await (await fetch('/__admin/api/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source: src }) })).json();
      if (!d.ok) return toast('解析失败', 'err');
      state.config = d.config; markDirty();
      $('#rImport').className = 'result ok';
      $('#rImport').textContent = `✓ 已识别 ${d.notes.length} 项并填入表单：\n${d.notes.join('、')}\n\n请到各分组核对后点击「保存并生效」。`;
      toast('已填入表单，请核对后保存', 'ok');
    };
  }

  if (v === 'tool-status') {
    refreshStatus().then(() => {
      const s = state.stats, st = state.status;
      const docker = st.runtime === 'docker';
      const items = [['累计请求', s.requests], ['302 直连', s.redirected], ['回源中转', s.proxied], ['屏蔽', s.blocked], ['失败/降级', s.failed], ['缓存命中', s.cacheHits], ['直链缓存', s.cacheEntries ?? 0], ['路径缓存', s.pathCache ?? 0]];
      $('#viewBody').innerHTML = `<div class="stat-grid">${items.map(([k, val]) => `<div class="stat"><div class="v">${val}</div><div class="k">${k}</div></div>`).join('')}</div>
        <div class="card"><div class="card-title">服务信息</div><div class="card-desc">如需修改监听端口，改完保存后重启程序才会生效。</div>
        <div class="result" style="white-space:pre-line">版本 v1.0.0
监听端口: ${st.port}
管理后台: http://${location.host}/__admin
播放入口: http://${location.host}/   ← 用这个地址替换原来的 Emby 外网端口
Emby 上游: ${st.embyHost}
OpenList: ${st.openlistAddr}
后台密码: ${st.passwordEnabled ? '已开启' : '未开启（若公网可访问后台，强烈建议开启）'}
配置文件: ${st.configFile}
日志文件: ${st.logFile}
运行时长: ${Math.floor((st.uptime || 0) / 60000)} 分钟</div></div>
        <div class="card"><div class="card-title">服务控制</div><div class="card-desc">${docker ? '容器内重启约 1 秒完成并自动刷新；「关闭」会被 compose 自动拉起，彻底停止需到宿主机执行 docker compose down。' : '重启会中断播放约 1 秒并自动刷新页面；关闭后只能在这台 Windows 上双击 start.bat 重新启动。'}</div>
          <div class="tool-row"><button class="btn sm" data-svc="restart">重启服务</button><button class="btn sm btn-danger" data-svc="shutdown">关闭服务</button></div>
          <div class="result">运行环境: ${docker ? 'Docker 容器' : '本机 ' + (st.platform || '')}\n重启会在进程内重新加载配置并重新监听，约 1 秒完成，页面自动刷新；播放会短暂中断。\n一般改配置不需要重启（保存即生效），仅修改「监听端口 / 监听网卡」后需要。\n${docker ? '关闭后 compose 的 restart 策略会自动重新拉起容器，相当于重启一次。' : '关闭服务后无法从网页启动，只能到这台 Windows 上双击 start.bat。'}</div>
        </div>`;
      bindServiceControls();
    });
  }
}
/* ---------------- 服务控制：重启 / 关闭 ---------------- */
function bindServiceControls() {
  document.querySelectorAll('[data-svc]').forEach(btn => { btn.onclick = () => serviceAction(btn.dataset.svc); });
}
function showServiceMask(kind, title, desc, hint = '') {
  const card = $('#serviceMask .login-card');
  card.classList.toggle('svc-done', kind === 'done');
  $('#svcTitle').textContent = title;
  $('#svcDesc').textContent = desc;
  $('#svcHint').textContent = hint;
  $('#serviceMask').classList.remove('hidden');
}
async function waitForService() {
  await new Promise(r => setTimeout(r, 900)); // 等旧监听关闭、新监听建立
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch('/__health', { cache: 'no-store' });
      if (r.ok) { location.reload(); return; }
    } catch { /* 服务尚未起来，继续等 */ }
    await new Promise(r => setTimeout(r, 500));
  }
  const docker = state.status.runtime === 'docker';
  showServiceMask('done', '服务恢复超时', '等待服务恢复超时', docker
    ? '请在宿主机执行 docker compose ps 查看容器状态；\n必要时 docker compose restart，然后刷新本页。'
    : '请检查服务是否已停止；\n双击 start.bat 手动启动，然后刷新本页。');
}
async function serviceAction(action) {
  const isRestart = action === 'restart';
  const docker = state.status.runtime === 'docker';
  const msg = isRestart
    ? '确定要重启服务吗？\n\n重启期间播放会中断约 1 秒，页面会自动刷新恢复。\n只有修改「监听端口 / 监听网卡」才需要重启，其他配置保存即生效。'
    : (docker
      ? '确定要关闭服务吗？\n\n容器配置了自动重启，关闭后会被重新拉起（相当于重启一次），播放短暂中断。\n若要彻底停止，请到宿主机执行 docker compose down。'
      : '确定要关闭服务吗？\n\n关闭后外网播放会立即中断，且无法再从网页启动，\n需要到这台 Windows 上双击 start.bat 才能重新启动。');
  if (!confirm(msg)) return;
  if (state.dirty && !confirm('还有未保存的配置更改，继续会丢失。确定继续吗？')) return;
  closeSSE();
  showServiceMask('wait', isRestart ? '正在重启服务…' : '正在关闭服务…',
    isRestart ? '页面会在服务恢复后自动刷新，请勿关闭浏览器' : '正在停止进程…');
  try {
    const r = await fetch(`/__admin/api/service/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: action }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.ok === false) {
      showServiceMask('done', '操作失败', d.error || d.message || ('HTTP ' + r.status), '服务未发生变化，可刷新页面继续使用。');
      return;
    }
    if (!isRestart) {
      if (docker) {
        $('#svcHint').textContent = d.message || '容器将被自动重新拉起…';
        await waitForService(); // restart: always 会拉起容器，页面自动恢复
      } else {
        showServiceMask('done', '服务已关闭', '外网播放已停止', '需要重新使用时，请到这台 Windows 上双击 start.bat，\n然后刷新这个地址进入后台。');
      }
      return;
    }
    $('#svcHint').textContent = d.message || '正在等待新进程就绪…';
    await waitForService();
  } catch (e) {
    showServiceMask('done', '请求未送达', e.message, '服务可能正在重启，请稍等几秒后手动刷新页面。');
  }
}

function closeSSE() { if (state.sse) { state.sse.close(); state.sse = null; } }

/* ---------------- Toast ---------------- */
let toastTimer;
function toast(msg, kind = '') {
  const el = $('#toast'); el.textContent = msg; el.className = 'toast show ' + kind;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.className = 'toast', 2600);
}

boot().catch(e => { document.body.innerHTML = `<div style="padding:40px;color:#f07070">加载失败: ${esc(e.message)}<br><br>请确认服务已启动，且访问的是 /__admin 路径。</div>`; });
