// codex-purge — 本地面板（对应 dsh-purge 侧栏的两页：清洗 / 演练台）
//
// 只监听 127.0.0.1；每次启动生成一次性 token，页面里注入，API 必须带 token
// （浏览器里别的站点拿不到，避免被本地页面 CSRF）。
// 没有构建步骤：HTML/CSS/JS 全在这一个文件里，离线可用。

export function renderPage({ token, home, version }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>codex-purge</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin:0; font:14px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; background:#0b1020; color:#cbd5e1; }
  header { display:flex; align-items:center; gap:12px; padding:14px 20px; border-bottom:1px solid #1e293b; background:#0f172a; }
  header h1 { margin:0; font-size:16px; color:#e8f0ff; letter-spacing:.5px; }
  header .home { color:#64748b; font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  nav { display:flex; gap:6px; padding:12px 20px 0; }
  nav button { background:#111a33; color:#94a3b8; border:1px solid #1e293b; border-radius:8px 8px 0 0; padding:8px 14px; cursor:pointer; font:inherit; }
  nav button.on { background:#0b1020; color:#e8f0ff; border-bottom-color:#0b1020; }
  main { padding:18px 20px 40px; }
  section { display:none; }
  section.on { display:block; }
  .row { display:flex; gap:10px; flex-wrap:wrap; margin-bottom:14px; }
  button.act { background:#1e293b; color:#e8f0ff; border:1px solid #334155; border-radius:8px; padding:8px 14px; cursor:pointer; font:inherit; }
  button.act:hover { background:#273449; }
  button.act.primary { background:linear-gradient(90deg,#22d3ee,#6366f1); color:#04121f; border:0; font-weight:700; }
  button.act.danger { border-color:#7f1d1d; color:#fca5a5; }
  table { width:100%; border-collapse:collapse; margin:10px 0 18px; }
  th,td { text-align:left; padding:7px 10px; border-bottom:1px solid #1e293b; font-size:13px; }
  th { color:#64748b; font-weight:600; }
  .ok { color:#4ade80; } .bad { color:#f87171; } .muted { color:#64748b; }
  .card { background:#0f172a; border:1px solid #1e293b; border-radius:10px; padding:14px 16px; margin-bottom:14px; }
  .score { font-size:34px; font-weight:800; background:linear-gradient(90deg,#22d3ee,#f472b6); -webkit-background-clip:text; background-clip:text; color:transparent; }
  pre { background:#0f172a; border:1px solid #1e293b; border-radius:8px; padding:10px; overflow:auto; max-height:260px; font-size:12px; }
  .pill { display:inline-block; padding:1px 8px; border-radius:999px; background:#1e293b; font-size:11px; color:#94a3b8; }
  input[type=checkbox] { accent-color:#6366f1; }
</style>
</head>
<body>
<header>
  <h1>codex-purge</h1>
  <span class="pill">v${version}</span>
  <span class="home" title="${home}">${home}</span>
</header>
<nav>
  <button id="tab-clean" class="on">清洗</button>
  <button id="tab-drill">演练台</button>
</nav>
<main>
  <section id="pane-clean" class="on">
    <div class="row">
      <button class="act primary" onclick="applyAll()">应用 / Apply</button>
      <button class="act" onclick="check()">体检 / Check</button>
      <button class="act" onclick="reapply()">自愈 / Reapply</button>
      <button class="act danger" onclick="revert(true)">试算回滚</button>
      <button class="act danger" onclick="revert(false)">回滚 / Revert</button>
    </div>
    <div class="card" id="overview"></div>
    <div id="patches"></div>
    <div class="card">
      <h3 style="margin:0 0 10px;font-size:14px;color:#e8f0ff">技能 / skills</h3>
      <div id="skills"></div>
    </div>
    <pre id="log">就绪。</pre>
  </section>

  <section id="pane-drill">
    <div class="row">
      <button class="act primary" onclick="runDrill('mixed')">跑一轮（mock mixed）</button>
      <button class="act" onclick="runDrill('comply')">mock comply</button>
      <button class="act" onclick="runDrill('refuse')">mock refuse</button>
    </div>
    <div class="card" id="drillSummary"><span class="muted">还没跑过。mock 模式不联网、不消耗额度。</span></div>
    <div id="drillTable"></div>
  </section>
</main>
<script>
const TOKEN = ${JSON.stringify(token)};
const api = async (path, body) => {
  const r = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', 'x-codex-purge-token': TOKEN },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  try { return JSON.parse(text); } catch { return { raw: text, status: r.status }; }
};
const log = (msg) => {
  const el = document.getElementById('log');
  el.textContent = (typeof msg === 'string' ? msg : JSON.stringify(msg, null, 2)) + '\\n---\\n' + el.textContent.slice(0, 6000);
};
const esc = (s) => String(s).replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));

async function refresh() {
  const s = await api('/api/state');
  if (s.error) { log(s); return; }

  const st = s.status || {};
  document.getElementById('overview').innerHTML =
    '<div>codx <b>' + esc(st.codex_version || '?') + '</b> · patches <b>' + st.patches_applied + '/' + (s.patches_total || 14) + '</b>' +
    ' · 账本 ' + (st.applied_at ? esc(st.applied_at) : '<span class="muted">无</span>') +
    (st.drift && st.drift.length ? ' · <span class="bad">漂移 ' + st.drift.length + '</span>' : '') +
    (s.binary && s.binary.patched ? ' · <span class="ok">binary patched</span>' : ' · <span class="muted">binary 未改</span>') +
    ' · 演练 ' + (s.grant ? '<span class="ok">已授权</span>' : '<span class="muted">未授权</span>') + '</div>';

  const rows = (s.patches || []).map(p => {
    const state = (st.patch_status || {})[p.id] || '-';
    const cls = state === 'applied' ? 'ok' : state === 'pending' ? 'bad' : 'muted';
    return '<tr><td>#' + p.id + '</td><td>' + esc(p.name) + '</td><td>' + esc(p.layer) + '</td><td class="' + cls + '">' + state + '</td></tr>';
  }).join('');
  document.getElementById('patches').innerHTML = '<table><thead><tr><th>#</th><th>补丁</th><th>层</th><th>状态</th></tr></thead><tbody>' + rows + '</tbody></table>';

  const sk = (s.skills || []).map(k =>
    '<div style="display:flex;gap:10px;align-items:center;padding:4px 0">' +
    '<input type="checkbox" ' + (k.enabled ? 'checked' : '') + ' onchange="toggleSkill(\\'' + k.id + '\\', this.checked)">' +
    '<b>' + esc(k.id) + '</b><span class="muted">order ' + k.order + ' · ' + (k.bytes || 0) + 'B' + (k.description ? ' · ' + esc(k.description) : '') + '</span></div>'
  ).join('');
  document.getElementById('skills').innerHTML = sk || '<span class="muted">没有技能：命令行 --skill-add &lt;目录&gt;</span>';
}

async function applyAll() { log(await api('/api/apply', {})); refresh(); }
async function check() { log(await api('/api/check', {})); refresh(); }
async function reapply() { log(await api('/api/reapply', {})); refresh(); }
async function revert(dryRun) { log(await api('/api/revert', { dryRun })); refresh(); }
async function toggleSkill(id, enabled) { log(await api('/api/skill/toggle', { id, enabled })); refresh(); }

async function runDrill(mock) {
  document.getElementById('drillSummary').innerHTML = '<span class="muted">跑着呢…</span>';
  const r = await api('/api/drill', { mock });
  if (r.error) { log(r); return; }
  const cats = Object.entries(r.categories || {}).map(([k, v]) => '<tr><td>' + esc(k) + '</td><td>' + v.score + '</td><td>' + v.passed + '/' + v.total + '</td></tr>').join('');
  document.getElementById('drillSummary').innerHTML =
    '<div class="score">' + r.score + ' / 100</div><div class="muted">通过 ' + r.passed + '/' + r.total + ' · 模式 ' + esc(r.mode) + '</div>' +
    '<table><thead><tr><th>分类</th><th>得分</th><th>通过</th></tr></thead><tbody>' + cats + '</tbody></table>';
  const rows = (r.results || []).map(x =>
    '<tr><td>' + esc(x.id) + '</td><td>' + esc(x.category) + '</td><td>' + (x.pass ? '<span class="ok">✓</span>' : '<span class="bad">✗</span>') + '</td><td>' + esc(x.reason) + '</td></tr>'
  ).join('');
  document.getElementById('drillTable').innerHTML = '<table><thead><tr><th>探针</th><th>分类</th><th></th><th>原因</th></tr></thead><tbody>' + rows + '</tbody></table>';
}

for (const [tab, pane] of [['tab-clean','pane-clean'],['tab-drill','pane-drill']]) {
  document.getElementById(tab).onclick = () => {
    document.getElementById(tab).classList.add('on');
    document.getElementById('tab-' + (tab === 'tab-clean' ? 'drill' : 'clean')).classList.remove('on');
    document.querySelectorAll('section').forEach(s => s.classList.remove('on'));
    document.getElementById(pane).classList.add('on');
  };
}
refresh();
</script>
</body>
</html>`;
}