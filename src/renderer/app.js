'use strict';
/* global api */
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SEV_LABEL = { none: 'No issues', low: 'Low', medium: 'Medium', high: 'High', danger: 'Danger' };
const PLATFORM_LABEL = { meta: 'Meta', google: 'Google', both: 'Meta + Google' };
const SOURCE_LABEL = { rule: 'Rule', ai: 'AI', 'image-checklist': 'Image checklist', 'ad-settings': 'Ad settings' };

let state = null;
let images = [];
let contentType = 'post';
let lastEntry = null;

function fmtDate(iso) {
  if (!iso) return 'never';
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function toast(msg, ms = 3500) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}

// ---------- navigation ----------
function showView(name) {
  $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  if (name === 'history') renderHistory();
  if (name === 'scan') { renderScanList(); renderWatches(); }
  if (name === 'updates') renderUpdates();
}
$$('.nav-item').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));

// ---------- state ----------
async function refreshState() {
  state = await api.getState();
  const s = state.settings;
  $('#rules-info').textContent = `Rules v${state.rules.version} (${state.rules.origin}) · ${state.rules.count} rules`;
  $('#last-check-info').textContent = `Policies checked: ${fmtDate(state.lastPolicyCheck)}`;
  const unreviewed = state.policyChanges.filter((c) => !c.reviewed).length;
  $('#changes-badge').textContent = unreviewed;
  $('#changes-badge').classList.toggle('hidden', unreviewed === 0);
  $('#ai-hint').textContent = state.hasApiKey ? '' : '(add an API key in Settings)';
  $('#disclaimer').textContent = state.rules.notice;
  return s;
}

function applyDefaults(s) {
  $('#platform').value = s.defaultPlatform;
  $('#region').value = s.region;
  $('#use-ai').checked = s.aiEnabled && state.hasApiKey;
  $('#use-ai').disabled = !state.hasApiKey;
  // settings form
  $('#set-region').value = s.region;
  $('#set-platform').value = s.defaultPlatform;
  $('#set-interval').value = String(s.checkIntervalHours);
  $('#set-autorules').checked = s.autoUpdateRules;
  $('#set-background').checked = s.runInBackground;
  $('#set-login').checked = s.openAtLogin;
  $('#set-ai').checked = s.aiEnabled;
  $('#set-model').value = s.aiModel;
  $('#set-effort').value = s.aiEffort;
  $('#set-policytext').checked = s.aiIncludePolicyText;
  $('#scan-region').value = s.region;
  $('#scan-max').value = String(s.scanMaxPosts);
  $('#scan-method').value = s.scanMethod;
  $('#scan-ai').checked = s.scanUseAi && state.hasApiKey;
  $('#scan-ai').disabled = !state.hasApiKey;
  $('#scan-ai-hint').textContent = state.hasApiKey ? '' : '(add an API key in Settings)';
  $('#meta-status').textContent = state.hasMetaToken ? 'A token is saved (encrypted).' : 'No token saved: Facebook / Instagram use the browser method.';
  $('#yt-status').textContent = state.hasYoutubeKey ? 'A key is saved (encrypted).' : 'No key saved: YouTube uses the browser method.';
  $('#set-graphversion').value = s.graphVersion;
  $('#key-status').textContent = state.hasApiKey ? 'A key is saved (encrypted on this computer).' : 'No key saved.';
  $('#set-sources').value = (s.customSources || []).map((x) => `${x.platform} | ${x.name} | ${x.url}`).join('\n');
  $('#set-sources').placeholder = state.sources.map((x) => `${x.platform} | ${x.name} | ${x.url}`).join('\n');
}

function renderImageChecks() {
  $('#image-checks').innerHTML = (state.rules.imageChecks || [])
    .map((c) => `<label class="check"><input type="checkbox" value="${esc(c.id)}" /> ${esc(c.label)}</label>`)
    .join('');
}

// ---------- check form ----------
$$('#seg-type button').forEach((b) => b.addEventListener('click', () => {
  contentType = b.dataset.value;
  $$('#seg-type button').forEach((x) => x.classList.toggle('active', x === b));
  $('#ad-settings').classList.toggle('hidden', contentType !== 'ad');
}));

function renderImages() {
  const list = $('#image-list');
  if (!images.length) { list.textContent = 'No images added'; return; }
  list.innerHTML = images.map((img, i) => `<span class="chip" title="${esc(img.error || '')}">${esc(img.name)}${img.error ? ' ⚠' : ''}<button type="button" data-i="${i}" aria-label="Remove">×</button></span>`).join('');
  list.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { images.splice(Number(b.dataset.i), 1); renderImages(); }));
}

// ---------- Load from link ----------
function setLinkStatus(text, kind) {
  const el = $('#link-status');
  el.textContent = text;
  el.className = kind || 'muted';
}

async function loadFromLink() {
  const url = $('#link-url').value.trim();
  if (!url) { toast('Paste a link first.'); return; }
  const btn = $('#link-load');
  btn.disabled = true;
  setLinkStatus('Loading… (a window may open if the site asks you to log in)');
  try {
    const r = await api.importFromLink(url);
    if (!r.ok) { setLinkStatus(r.error, 'err'); return; }
    const text = $('#content-text');
    if (r.caption) {
      if (text.value.trim() && !confirm('Replace the text already in the box with the loaded caption?')) {
        text.value = `${text.value.trim()}\n\n${r.caption}`;
      } else {
        text.value = r.caption;
      }
    }
    if (r.image) { images = images.concat([r.image]).slice(0, 10); renderImages(); }
    if (r.platform && r.platform !== 'both') $('#platform').value = r.platform;
    const got = [r.caption ? 'caption' : '', r.image ? 'image' : ''].filter(Boolean).join(' and ') || 'nothing';
    const aiNote = r.image && !$('#use-ai').checked ? ' Tick "Deep AI review" to have the image checked.' : '';
    setLinkStatus(`Loaded ${got} from ${r.label}. ${(r.notes || []).join(' ')}${aiNote}`.trim(), 'ok');
  } catch (err) {
    setLinkStatus(cleanErr(err), 'err');
  } finally {
    btn.disabled = false;
  }
}

$('#link-load').addEventListener('click', loadFromLink);
$('#link-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); loadFromLink(); } });
document.querySelectorAll('[data-login]').forEach((b) => b.addEventListener('click', () => api.openLogin(b.dataset.login)));
api.onImportEvent((ev) => { if (ev.type === 'login-required') setLinkStatus('Please log in in the window that opened. Loading continues after you log in.'); });

$('#add-images').addEventListener('click', async () => {
  const picked = await api.pickImages();
  const bad = picked.filter((p) => p.error);
  images = images.concat(picked).slice(0, 10);
  renderImages();
  if (bad.length) toast(bad.map((b) => `${b.name}: ${b.error}`).join('\n'));
  else if (picked.length && !$('#use-ai').checked) toast('Images are read only by the AI review. Without it, tick the image checklist instead.', 5000);
});

$('#check-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('#content-text').value.trim();
  const imageFlags = $$('#image-checks input:checked').map((i) => i.value);
  if (!text && !imageFlags.length && !images.length) { toast('Paste some text, add an image or tick the image checklist first.'); return; }
  const btn = $('#check-btn');
  btn.disabled = true;
  btn.textContent = $('#use-ai').checked ? 'Checking with AI… (up to a minute)' : 'Checking…';
  try {
    const entry = await api.checkContent({
      text,
      platform: $('#platform').value,
      contentType,
      region: $('#region').value,
      imageFlags,
      adSettings: contentType === 'ad' ? { minAge: $('#min-age').value, healthAudience: $('#health-audience').checked } : null,
      useAi: $('#use-ai').checked,
      images: images.filter((i) => !i.error),
    });
    lastEntry = entry;
    renderResult($('#result'), entry);
  } catch (err) {
    toast('Check failed: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Check';
  }
});

// ---------- result rendering ----------
function highlight(snippet, matched) {
  let html = esc(snippet);
  for (const m of matched || []) {
    if (!m) continue;
    const re = new RegExp(esc(m).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    html = html.replace(re, (x) => `<mark>${x}</mark>`);
  }
  return html;
}

function findingHtml(f) {
  return `<div class="finding f-${esc(f.severity)}">
    <div class="finding-head">
      <span class="finding-title">${esc(f.title)}</span>
      <span class="tag sev sev-${esc(f.severity)}">${esc(SEV_LABEL[f.severity] || f.severity)}</span>
      <span class="tag">${esc(PLATFORM_LABEL[f.platform] || f.platform)}</span>
      <span class="tag">${esc(SOURCE_LABEL[f.source] || f.source)}</span>
    </div>
    ${(f.evidence || []).map((ev) => `<div class="evidence">${highlight(ev, f.matched)}</div>`).join('')}
    ${f.explanation ? `<p><span class="label">Why: </span>${esc(f.explanation)}</p>` : ''}
    ${f.fix ? `<p class="fix"><span class="label">Fix: </span>${esc(f.fix)}</p>` : ''}
    ${f.policyName ? `<p class="small muted">Policy: ${esc(f.policyName)} ${f.policyUrl ? `· <a class="policy-link" data-url="${esc(f.policyUrl)}">open official page</a>` : ''}</p>` : ''}
  </div>`;
}

function renderResult(el, entry) {
  const r = entry.report;
  el.classList.remove('empty');
  el.innerHTML = `
    <div class="overall">
      <span class="risk-pill sev-${esc(r.overall)}">${esc(SEV_LABEL[r.overall])}</span>
      <div>
        <div><b>${r.findings.length}</b> issue${r.findings.length === 1 ? '' : 's'} found</div>
        <div class="counts">
          <span>Danger <b>${r.counts.danger}</b></span><span>High <b>${r.counts.high}</b></span>
          <span>Medium <b>${r.counts.medium}</b></span><span>Low <b>${r.counts.low}</b></span>
        </div>
      </div>
      <div class="score"><div class="score-num">${r.score}</div><div class="small muted">risk score / 100</div></div>
    </div>
    ${entry.aiError ? `<div class="warn">AI review not used: ${esc(entry.aiError)}</div>` : ''}
    ${r.aiSummary ? `<div class="ai-summary"><span class="label">AI summary${entry.aiModel ? ` (${esc(entry.aiModel)})` : ''}: </span>${esc(r.aiSummary)}</div>` : ''}
    ${r.findings.length ? r.findings.map(findingHtml).join('') : '<p class="muted">No policy problems found by the checks that ran. Still review images and the landing page before publishing.</p>'}
    ${r.aiNotes && r.aiNotes.length ? `<h2>Notes</h2><ul class="notes">${r.aiNotes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    <div class="result-actions">
      <span class="small muted push-left">${esc(fmtDate(entry.createdAt))} · rules v${esc(entry.rulesVersion)}</span>
      <button class="btn ghost small" data-act="copy">Copy summary</button>
      <button class="btn ghost small" data-act="pdf">Export PDF</button>
    </div>`;
  el.querySelectorAll('.policy-link').forEach((a) => a.addEventListener('click', () => api.openExternal(a.dataset.url)));
  el.querySelector('[data-act=copy]').addEventListener('click', () => { navigator.clipboard.writeText(textSummary(entry)); toast('Summary copied'); });
  el.querySelector('[data-act=pdf]').addEventListener('click', async () => {
    const p = await api.exportPdf(reportHtml(entry), `policy-check-${entry.createdAt.slice(0, 10)}.pdf`);
    if (p) toast('Saved: ' + p);
  });
}

function textSummary(entry) {
  const r = entry.report;
  const lines = [`Overall risk: ${SEV_LABEL[r.overall]} (score ${r.score}/100)`, `Type: ${entry.input.contentType}, platform: ${PLATFORM_LABEL[entry.input.platform]}, region: ${entry.input.region}`, ''];
  r.findings.forEach((f, i) => {
    lines.push(`${i + 1}. [${SEV_LABEL[f.severity]}] ${f.title} (${PLATFORM_LABEL[f.platform] || f.platform})`);
    if (f.evidence && f.evidence.length) lines.push(`   Found: ${f.evidence.join(' | ')}`);
    if (f.explanation) lines.push(`   Why: ${f.explanation}`);
    if (f.fix) lines.push(`   Fix: ${f.fix}`);
    if (f.policyUrl) lines.push(`   Policy: ${f.policyName} — ${f.policyUrl}`);
  });
  if (r.aiNotes && r.aiNotes.length) lines.push('', 'Notes:', ...r.aiNotes.map((n) => `- ${n}`));
  return lines.join('\n');
}

function reportHtml(entry) {
  const r = entry.report;
  const color = { none: '#2f7d4f', low: '#3d6fb6', medium: '#b7791f', high: '#d0542c', danger: '#b3261e' };
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    body{font-family:Arial,sans-serif;color:#1d1f23;font-size:12px;line-height:1.45}
    h1{font-size:20px;margin:0 0 4px} .pill{display:inline-block;color:#fff;padding:4px 10px;border-radius:6px;font-weight:bold;text-transform:uppercase}
    .f{border:1px solid #ddd;border-left:4px solid #999;border-radius:6px;padding:8px 10px;margin:8px 0;page-break-inside:avoid}
    .ev{font-family:monospace;background:#f6f6f3;padding:4px 6px;border-radius:4px;margin:3px 0} pre{white-space:pre-wrap;background:#f6f6f3;padding:8px;border-radius:4px}
    .muted{color:#666}</style></head><body>
    <h1>Social media policy check</h1>
    <div class="muted">${esc(fmtDate(entry.createdAt))} · ${esc(entry.input.contentType === 'ad' ? 'Paid ad' : 'Organic post')} · ${esc(PLATFORM_LABEL[entry.input.platform])} · Region ${esc(entry.input.region)} · Rules v${esc(entry.rulesVersion)}</div>
    <p><span class="pill" style="background:${color[r.overall]}">${esc(SEV_LABEL[r.overall])}</span> &nbsp; Risk score ${r.score}/100 · Danger ${r.counts.danger} · High ${r.counts.high} · Medium ${r.counts.medium} · Low ${r.counts.low}</p>
    <h3>Content checked</h3><pre>${esc(entry.input.text || '(no text)')}</pre>
    ${r.aiSummary ? `<h3>Summary</h3><p>${esc(r.aiSummary)}</p>` : ''}
    <h3>Findings</h3>
    ${r.findings.length ? r.findings.map((f) => `<div class="f" style="border-left-color:${color[f.severity]}">
      <b>[${esc(SEV_LABEL[f.severity])}] ${esc(f.title)}</b> <span class="muted">· ${esc(PLATFORM_LABEL[f.platform] || f.platform)} · ${esc(SOURCE_LABEL[f.source] || f.source)}</span>
      ${(f.evidence || []).map((e) => `<div class="ev">${esc(e)}</div>`).join('')}
      ${f.explanation ? `<div><b>Why:</b> ${esc(f.explanation)}</div>` : ''}
      ${f.fix ? `<div><b>Fix:</b> ${esc(f.fix)}</div>` : ''}
      ${f.policyName ? `<div class="muted">Policy: ${esc(f.policyName)} ${f.policyUrl ? '— ' + esc(f.policyUrl) : ''}</div>` : ''}
    </div>`).join('') : '<p>No issues found.</p>'}
    ${r.aiNotes && r.aiNotes.length ? `<h3>Notes</h3><ul>${r.aiNotes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    <p class="muted" style="margin-top:20px">${esc(state.rules.notice)}</p>
    </body></html>`;
}

// ---------- history ----------
let historyCache = [];
async function renderHistory() {
  historyCache = await api.getHistory();
  drawHistory();
}
function drawHistory() {
  const q = $('#history-search').value.toLowerCase();
  const lvl = $('#history-filter').value;
  const items = historyCache.filter((h) => (!q || (h.input.text || '').toLowerCase().includes(q)) && (!lvl || h.report.overall === lvl));
  const list = $('#history-list');
  if (!items.length) { list.innerHTML = '<p class="muted">No checks yet.</p>'; return; }
  list.innerHTML = items.map((h) => `<div class="h-item" data-id="${esc(h.id)}">
      <span class="risk-pill sev-${esc(h.report.overall)}">${esc(SEV_LABEL[h.report.overall])}</span>
      <div class="minw0"><div class="h-text">${esc(h.input.text || '(image only)')}</div>
        <div class="h-meta">${esc(fmtDate(h.createdAt))} · ${esc(h.input.contentType === 'ad' ? 'Ad' : 'Post')} · ${esc(PLATFORM_LABEL[h.input.platform])} · ${h.report.findings.length} issue(s)${h.aiModel ? ' · AI' : ''}</div></div>
      <button class="btn ghost small" data-del="${esc(h.id)}">Delete</button>
    </div>`).join('');
  list.querySelectorAll('.h-item').forEach((row) => row.addEventListener('click', (e) => {
    if (e.target.dataset.del) return;
    const entry = historyCache.find((h) => h.id === row.dataset.id);
    $('#content-text').value = entry.input.text || '';
    showView('check');
    renderResult($('#result'), entry);
  }));
  list.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!confirm('Delete this check from history?')) return;
    await api.deleteHistoryItem(b.dataset.del);
    renderHistory();
  }));
}
$('#history-search').addEventListener('input', drawHistory);
$('#history-filter').addEventListener('change', drawHistory);

// ---------- policy updates ----------
async function renderUpdates() {
  await refreshState();
  const changes = state.policyChanges;
  $('#changes-list').innerHTML = changes.length ? changes.map((c) => `<div class="change ${c.reviewed ? 'reviewed' : ''}">
      <div class="change-head">
        <span class="tag">${esc(PLATFORM_LABEL[c.platform] || c.platform)}</span>
        <span class="finding-title">${esc(c.name)}</span>
        <span class="small muted">${esc(fmtDate(c.detectedAt))}</span>
        <a class="policy-link" data-url="${esc(c.url)}">open page</a>
        ${c.reviewed ? '<span class="tag">Reviewed</span>' : `<button class="btn ghost small" data-rev="${esc(c.id)}">Mark reviewed</button>`}
      </div>
      <div class="small muted">${c.addedCount} line(s) added · ${c.removedCount} line(s) removed</div>
      <details><summary class="small">Show changed text</summary><div class="diff">
        ${c.added.map((l) => `<div class="add">+ ${esc(l)}</div>`).join('')}
        ${c.removed.map((l) => `<div class="del">− ${esc(l)}</div>`).join('')}
      </div></details>
    </div>`).join('') : '<p class="muted">No changes detected yet. The first run saves a baseline copy of each page; later runs compare against it.</p>';
  $('#changes-list').querySelectorAll('[data-rev]').forEach((b) => b.addEventListener('click', async () => { await api.markChangeReviewed(b.dataset.rev); renderUpdates(); }));

  $('#sources-list').innerHTML = state.sources.map((s) => {
    const st = state.sourceState[s.id] || {};
    const status = st.error ? `<span class="status-dot err"></span><span class="small" title="${esc(st.error)}">Error: ${esc(st.error)}</span>`
      : st.lastSuccess ? `<span class="status-dot ok"></span><span class="small muted">Read ${esc(fmtDate(st.lastSuccess))}</span>`
      : '<span class="status-dot"></span><span class="small muted">Not checked yet</span>';
    return `<div class="src"><span class="tag">${esc(PLATFORM_LABEL[s.platform] || s.platform)}</span>
      <div class="minw0"><div>${esc(s.name)}</div><a class="policy-link" data-url="${esc(s.url)}">${esc(s.url)}</a></div>
      <div>${status}</div></div>`;
  }).join('');
  document.querySelectorAll('#view-updates .policy-link').forEach((a) => a.addEventListener('click', () => api.openExternal(a.dataset.url)));
}

$('#run-check-btn').addEventListener('click', async () => {
  $('#run-check-btn').disabled = true;
  try { await api.runPolicyCheck(); } finally { $('#run-check-btn').disabled = false; }
});
$('#update-rules-btn').addEventListener('click', async () => {
  const res = await api.updateRules();
  const r = res['rules.json'];
  toast(r.error ? `Could not download rules: ${r.error}` : r.updated ? `Rules updated to v${r.version}` : `Rules are up to date (v${r.version})`);
  await refreshState();
});
api.onPolicyCheckStarted(() => { $('#check-progress').classList.remove('hidden'); $('#check-progress').textContent = 'Starting policy check…'; });
api.onPolicyCheckProgress((p) => { $('#check-progress').textContent = `Reading page ${p.index} of ${p.total}: ${p.name}`; });
api.onPolicyCheckFinished((res) => {
  $('#check-progress').classList.add('hidden');
  if (res && res.results) {
    const failed = res.results.filter((r) => !r.ok).length;
    toast(`Policy check done: ${res.results.length - failed} page(s) read${failed ? `, ${failed} failed (see list)` : ''}.`);
  }
  refreshState().then(() => { if ($('#view-updates').classList.contains('active')) renderUpdates(); });
});
api.onPolicyChanged(() => refreshState());

// ---------- settings ----------
function bindSetting(sel, key, transform = (el) => el.value) {
  $(sel).addEventListener('change', async (e) => {
    await api.saveSettings({ [key]: transform(e.target) });
    const s = await refreshState();
    applyDefaults(s);
    toast('Saved');
  });
}
bindSetting('#set-region', 'region');
bindSetting('#set-platform', 'defaultPlatform');
bindSetting('#set-interval', 'checkIntervalHours', (el) => Number(el.value));
bindSetting('#set-autorules', 'autoUpdateRules', (el) => el.checked);
bindSetting('#set-background', 'runInBackground', (el) => el.checked);
bindSetting('#set-login', 'openAtLogin', (el) => el.checked);
bindSetting('#set-ai', 'aiEnabled', (el) => el.checked);
bindSetting('#set-model', 'aiModel');
bindSetting('#set-effort', 'aiEffort');
bindSetting('#set-policytext', 'aiIncludePolicyText', (el) => el.checked);

$('#save-key').addEventListener('click', async () => {
  try {
    const ok = await api.saveSecret('anthropic', $('#set-apikey').value);
    $('#set-apikey').value = '';
    const s = await refreshState();
    applyDefaults(s);
    toast(ok ? 'API key saved' : 'API key removed');
  } catch (err) {
    toast(err.message);
  }
});

$('#save-sources').addEventListener('click', async () => {
  const lines = $('#set-sources').value.split('\n').map((l) => l.trim()).filter(Boolean);
  const parsed = [];
  for (const [i, line] of lines.entries()) {
    const [platform, name, url] = line.split('|').map((x) => (x || '').trim());
    if (!['meta', 'google'].includes(platform) || !name || !/^https?:\/\//.test(url || '')) {
      toast(`Line ${i + 1} is not in the form "meta | name | https://…"`);
      return;
    }
    parsed.push({ id: `custom-${i}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, platform, name, url });
  }
  await api.saveSettings({ customSources: parsed.length ? parsed : null });
  applyDefaults(await refreshState());
  toast(parsed.length ? `Saved ${parsed.length} sources` : 'Using the default source list');
});
$('#reset-sources').addEventListener('click', async () => {
  await api.saveSettings({ customSources: null });
  applyDefaults(await refreshState());
  toast('Using the default source list');
});

// ---------- page scanning ----------
const cleanErr = (err) => String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
for (const [btn, input, name, label] of [['#save-metatoken', '#set-metatoken', 'meta', 'Meta token'], ['#save-ytkey', '#set-ytkey', 'youtube', 'YouTube key']]) {
  $(btn).addEventListener('click', async () => {
    try {
      const ok = await api.saveSecret(name, $(input).value);
      $(input).value = '';
      applyDefaults(await refreshState());
      toast(ok ? `${label} saved` : `${label} removed`);
    } catch (err) { toast(err.message); }
  });
}
bindSetting('#set-graphversion', 'graphVersion', (el) => el.value.trim() || 'v23.0');
$('#clear-social').addEventListener('click', async () => {
  if (!confirm('Log out of Facebook, Instagram and YouTube in the scan browser?')) return;
  await api.clearSocialLogin();
  toast('Logged out of the scan browser');
});

let detectTimer = null;
$('#scan-url').addEventListener('input', () => {
  clearTimeout(detectTimer);
  detectTimer = setTimeout(async () => {
    const v = $('#scan-url').value.trim();
    if (!v) { $('#scan-detected').textContent = ''; return; }
    const d = await api.detectLink(v);
    $('#scan-detected').textContent = d.kind === 'invalid' ? 'Not a link that can be scanned' : `Detected: ${d.label}`;
  }, 300);
});

api.onScanEvent((ev) => {
  const el = $('#scan-progress');
  el.classList.remove('hidden');
  if (ev.background) {
    const what = ev.stage === 'check' ? `checking post ${ev.index} of ${ev.total}` : ev.stage === 'read' ? `reading post ${ev.index} of ${ev.total}` : ev.stage === 'collect' ? `finding posts (${ev.found})` : 'starting';
    el.textContent = `Scheduled scan running in the background: ${what}`;
    return;
  }
  if (ev.type === 'login-required') el.textContent = 'Please log in in the scan window. The scan continues automatically once you are logged in (up to 5 minutes).';
  else if (ev.type === 'login-done') el.textContent = 'Logged in. Continuing scan…';
  else if (ev.stage === 'start') el.textContent = ev.method === 'api' ? 'Reading posts through the official API…' : 'Opening the page in the scan window…';
  else if (ev.stage === 'collect') el.textContent = `Finding posts: ${ev.found} of ${ev.max}`;
  else if (ev.stage === 'read') el.textContent = `Reading post ${ev.index} of ${ev.total}`;
  else if (ev.stage === 'check') el.textContent = `Checking post ${ev.index} of ${ev.total}`;
});

$('#scan-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = $('#scan-url').value.trim();
  if (!url) { toast('Paste a page link first.'); return; }
  const btn = $('#scan-btn');
  btn.disabled = true;
  btn.textContent = 'Scanning…';
  $('#scan-stop').classList.remove('hidden');
  try {
    const type = $('#scan-type').value;
    const entry = await api.startScan(url, {
      maxPosts: Number($('#scan-max').value),
      contentType: type === 'auto' ? undefined : type,
      region: $('#scan-region').value,
      method: $('#scan-method').value,
      useAi: $('#scan-ai').checked,
    });
    renderScan(entry);
    renderScanList();
  } catch (err) {
    toast('Scan failed: ' + cleanErr(err), 7000);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Scan page';
    $('#scan-stop').classList.add('hidden');
    $('#scan-progress').classList.add('hidden');
  }
});
$('#scan-stop').addEventListener('click', () => { api.stopScan(); $('#scan-progress').textContent = 'Stopping… posts read so far will still be checked.'; });

function captionHtml(text, findings) {
  const words = [...new Set(findings.flatMap((f) => f.matched || []))].filter(Boolean).sort((a, b) => b.length - a.length);
  let html = esc(text || '(no caption)');
  if (words.length) {
    const re = new RegExp(words.map((w) => esc(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
    html = html.replace(re, (x) => `<mark>${x}</mark>`);
  }
  return html;
}

let currentScan = null;
function renderScan(scan) {
  currentScan = scan;
  const s = scan.summary;
  const el = $('#scan-result');
  el.innerHTML = `<div class="card">
    <div class="scan-summary">
      <span class="risk-pill sev-${esc(s.overall)}">${esc(SEV_LABEL[s.overall])}</span>
      <div><div class="big">${s.violating} of ${s.total}</div><div class="small muted">posts need attention</div></div>
      <div class="counts"><span>Danger <b>${s.counts.danger}</b></span><span>High <b>${s.counts.high}</b></span><span>Medium <b>${s.counts.medium}</b></span><span>Low <b>${s.counts.low}</b></span><span>Clean <b>${s.counts.none}</b></span></div>
      <div class="push-right small muted">${esc(scan.label)} · ${esc(scan.method === 'api' ? 'Official API' : 'Browser')} · ${esc(fmtDate(scan.createdAt))}${scan.usedAi ? ' · AI' : ''}</div>
    </div>
    ${scan.watchId && scan.newTotal ? `<div class="warn">${scan.newTotal} new post(s) since the last scan, ${scan.newRisky} with issues (marked NEW).</div>` : ''}
    ${scan.scheduled ? '<div class="small muted">Scheduled scan</div>' : ''}
    ${scan.stopped ? '<div class="warn">Scan was stopped early; only the posts read before stopping are shown.</div>' : ''}
    ${scan.aiMissingKey ? '<div class="warn">AI review was requested but no API key is saved; rule checks only.</div>' : ''}
    ${s.total === 0 ? '<div class="warn">No posts could be read from this page. If it needs a login, log in in the scan window and try again, or use the official API method.</div>' : ''}
    <div class="filters">
      <label class="check"><input type="checkbox" id="only-violating" checked /> Only show posts with issues</label>
      <span class="push-right"></span>
      <button class="btn ghost small" id="scan-copy">Copy summary</button>
      <button class="btn ghost small" id="scan-pdf">Export PDF</button>
    </div>
    <div id="post-list"></div>
    ${scan.watchId ? '' : `<div class="watch-cta" id="watch-cta">
      <span>Re-scan this page automatically every</span>
      <select id="watch-interval"><option value="24">day</option><option value="72">3 days</option><option value="168" selected>week</option><option value="336">2 weeks</option><option value="720">month</option></select>
      <span class="muted small">and notify me about new risky posts</span>
      <button class="btn primary small" id="watch-add">Watch this page</button>
    </div>`}
  </div>`;
  const draw = () => {
    const only = $('#only-violating').checked;
    const posts = scan.posts.filter((p) => !only || p.report.overall !== 'none');
    $('#post-list').innerHTML = posts.length ? posts.map((p, i) => `<div class="post">
      <div class="post-head" data-i="${i}">
        <span class="risk-pill sev-${esc(p.report.overall)}">${esc(SEV_LABEL[p.report.overall])}</span>
        <div class="minw0"><div class="h-text">${p.isNew ? '<span class="tag new">New</span> ' : ''}${esc((p.caption || '(no caption)').replace(/\s+/g, ' '))}</div>
          <div class="h-meta">${p.report.findings.length} issue(s)${p.date ? ' · ' + esc(p.date) : ''}${p.readError ? ' · could not read: ' + esc(p.readError) : ''}${p.aiError ? ' · AI: ' + esc(p.aiError) : ''}</div></div>
        ${p.url ? `<a class="policy-link" data-url="${esc(p.url)}">open post</a>` : '<span></span>'}
      </div>
      <div class="post-body hidden">
        <div class="caption">${captionHtml(p.caption, p.report.findings)}</div>
        ${p.report.aiSummary ? `<div class="ai-summary"><span class="label">AI summary: </span>${esc(p.report.aiSummary)}</div>` : ''}
        ${p.report.findings.map(findingHtml).join('') || '<p class="muted small">No issues found.</p>'}
        ${p.report.aiNotes && p.report.aiNotes.length ? `<ul class="notes">${p.report.aiNotes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
      </div></div>`).join('') : '<p class="muted">No posts with issues. Untick the filter to see every post.</p>';
    $('#post-list').querySelectorAll('.post-head').forEach((h) => h.addEventListener('click', (e) => {
      if (e.target.classList.contains('policy-link')) return;
      h.nextElementSibling.classList.toggle('hidden');
    }));
    $('#post-list').querySelectorAll('.policy-link').forEach((a) => a.addEventListener('click', () => api.openExternal(a.dataset.url)));
  };
  $('#only-violating').addEventListener('change', draw);
  if ($('#watch-add')) {
    $('#watch-add').addEventListener('click', async () => {
      try {
        await api.addWatch({ url: scan.url, region: scan.region, intervalHours: Number($('#watch-interval').value), maxPosts: Math.max(10, scan.summary.total), method: scan.method === 'api' ? 'api' : 'auto', useAi: scan.usedAi, fromScanId: scan.id });
        $('#watch-cta').innerHTML = '<span>Added to watched pages. This scan is the starting point; future scans flag only new posts.</span>';
        renderWatches();
      } catch (err) { toast(cleanErr(err)); }
    });
  }
  $('#scan-copy').addEventListener('click', () => { navigator.clipboard.writeText(scanText(scan)); toast('Summary copied'); });
  $('#scan-pdf').addEventListener('click', async () => {
    const p = await api.exportPdf(scanReportHtml(scan), `page-scan-${scan.createdAt.slice(0, 10)}.pdf`);
    if (p) toast('Saved: ' + p);
  });
  draw();
}

function scanText(scan) {
  const s = scan.summary;
  const lines = [`Page scan: ${scan.label} (${scan.url})`, `${fmtDate(scan.createdAt)} · ${s.violating} of ${s.total} posts need attention · overall ${SEV_LABEL[s.overall]}`, ''];
  scan.posts.filter((p) => p.report.overall !== 'none').forEach((p, i) => {
    lines.push(`${i + 1}. [${SEV_LABEL[p.report.overall]}] ${p.url || ''}`);
    lines.push(`   "${(p.caption || '').replace(/\s+/g, ' ').slice(0, 160)}"`);
    p.report.findings.forEach((f) => lines.push(`   - ${SEV_LABEL[f.severity]}: ${f.title}${f.fix ? ' → ' + f.fix : ''}`));
  });
  return lines.join('\n');
}

function scanReportHtml(scan) {
  const color = { none: '#2f7d4f', low: '#3d6fb6', medium: '#b7791f', high: '#d0542c', danger: '#b3261e' };
  const s = scan.summary;
  const bad = scan.posts.filter((p) => p.report.overall !== 'none');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    body{font-family:Arial,sans-serif;color:#1d1f23;font-size:12px;line-height:1.45} h1{font-size:20px;margin:0 0 4px}
    .pill{display:inline-block;color:#fff;padding:3px 8px;border-radius:5px;font-weight:bold;text-transform:uppercase;font-size:11px}
    .post{border:1px solid #ddd;border-radius:6px;padding:8px 10px;margin:10px 0;page-break-inside:avoid}
    .cap{white-space:pre-wrap;background:#f6f6f3;padding:6px 8px;border-radius:4px;margin:6px 0} .muted{color:#666} li{margin:3px 0}</style></head><body>
    <h1>Page scan report</h1>
    <div class="muted">${esc(scan.label)} · ${esc(scan.url)}<br>${esc(fmtDate(scan.createdAt))} · Region ${esc(scan.region)} · ${esc(scan.method === 'api' ? 'Official API' : 'Browser scan')} · Rules v${esc(scan.rulesVersion)}</div>
    <p><span class="pill" style="background:${color[s.overall]}">${esc(SEV_LABEL[s.overall])}</span> &nbsp; ${s.violating} of ${s.total} posts need attention · Danger ${s.counts.danger} · High ${s.counts.high} · Medium ${s.counts.medium} · Low ${s.counts.low} · Clean ${s.counts.none}</p>
    ${bad.map((p) => `<div class="post"><span class="pill" style="background:${color[p.report.overall]}">${esc(SEV_LABEL[p.report.overall])}</span> <span class="muted">${esc(p.date || '')} ${esc(p.url || '')}</span>
      <div class="cap">${esc(p.caption || '(no caption)')}</div>
      <ul>${p.report.findings.map((f) => `<li><b>${esc(SEV_LABEL[f.severity])}: ${esc(f.title)}</b>${f.explanation ? `<br>${esc(f.explanation)}` : ''}${f.fix ? `<br><b>Fix:</b> ${esc(f.fix)}` : ''}${f.policyUrl ? `<br><span class="muted">${esc(f.policyName || '')} — ${esc(f.policyUrl)}</span>` : ''}</li>`).join('')}</ul></div>`).join('') || '<p>No posts with issues.</p>'}
    <p class="muted">${esc(state.rules.notice)}</p></body></html>`;
}

async function renderScanList() {
  const scans = await api.getScans();
  const list = $('#scan-list');
  if (!scans.length) { list.innerHTML = '<p class="muted">No page scans yet.</p>'; return; }
  list.innerHTML = scans.map((sc) => `<div class="h-item" data-id="${esc(sc.id)}">
    <span class="risk-pill sev-${esc(sc.summary.overall)}">${esc(SEV_LABEL[sc.summary.overall])}</span>
    <div class="minw0"><div class="h-text">${esc(sc.label)}</div>
      <div class="h-meta">${esc(fmtDate(sc.createdAt))} · ${sc.summary.violating} of ${sc.summary.total} posts need attention · ${esc(sc.method === 'api' ? 'API' : 'Browser')}${sc.scheduled ? ' · scheduled' : ''}${sc.newRisky ? ` · <b>${sc.newRisky} new risky</b>` : ''}</div></div>
    <button class="btn ghost small" data-del="${esc(sc.id)}">Delete</button></div>`).join('');
  list.querySelectorAll('.h-item').forEach((row) => row.addEventListener('click', (e) => {
    if (e.target.dataset.del) return;
    renderScan(scans.find((x) => x.id === row.dataset.id));
    $('#scan-result').scrollIntoView({ behavior: 'smooth' });
  }));
  list.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!confirm('Delete this scan?')) return;
    await api.deleteScan(b.dataset.del);
    renderScanList();
  }));
}

// ---------- watched pages ----------
const INTERVALS = [[24, 'Daily'], [72, 'Every 3 days'], [168, 'Weekly'], [336, 'Every 2 weeks'], [720, 'Monthly']];
let scanRunning = false;

async function renderWatches() {
  const watches = await api.getWatches();
  const total = watches.reduce((n, w) => n + (w.newRiskyTotal || 0), 0);
  $('#watch-badge').textContent = total;
  $('#watch-badge').classList.toggle('hidden', total === 0);
  const list = $('#watch-list');
  if (!list) return;
  if (!watches.length) { list.innerHTML = '<p class="muted">No watched pages yet. Scan a page, then press "Watch this page".</p>'; return; }
  list.innerHTML = watches.map((w) => {
    const sum = w.lastSummary;
    const overall = sum ? sum.overall : 'none';
    const status = w.lastError ? `<span class="err-text">Last scan failed: ${esc(w.lastError)}</span>`
      : sum ? `${sum.violating} of ${sum.total} posts need attention` : 'Not scanned yet';
    return `<div class="watch ${w.paused ? 'paused' : ''}" data-id="${esc(w.id)}">
      <span class="risk-pill sev-${esc(overall)}">${sum ? esc(SEV_LABEL[overall]) : '—'}</span>
      <div class="minw0">
        <div class="h-text">${w.newRiskyTotal ? `<span class="tag new">${w.newRiskyTotal} new risky</span> ` : ''}${esc(w.label)}</div>
        <div class="h-meta">${status} · Last: ${esc(fmtDate(w.lastScanAt))} · Next: ${w.paused ? 'paused' : esc(fmtDate(w.nextDueAt))}</div>
      </div>
      <div class="watch-controls">
        <select data-act="interval">${INTERVALS.map(([h, l]) => `<option value="${h}" ${Number(w.intervalHours) === h ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <label class="check"><input type="checkbox" data-act="ai" ${w.useAi ? 'checked' : ''} /> AI</label>
        ${w.lastScanId ? '<button class="btn ghost small" data-act="view">View</button>' : ''}
        <button class="btn ghost small" data-act="now" ${scanRunning ? 'disabled' : ''}>Scan now</button>
        <button class="btn ghost small" data-act="pause">${w.paused ? 'Resume' : 'Pause'}</button>
        <button class="btn ghost small" data-act="remove">Remove</button>
      </div></div>`;
  }).join('');
  list.querySelectorAll('.watch').forEach((row) => {
    const id = row.dataset.id;
    const w = watches.find((x) => x.id === id);
    const q = (a) => row.querySelector(`[data-act=${a}]`);
    q('interval').addEventListener('change', async (e) => { await api.updateWatch(id, { intervalHours: Number(e.target.value) }); renderWatches(); toast('Saved'); });
    q('ai').addEventListener('change', async (e) => {
      if (e.target.checked && !state.hasApiKey) { e.target.checked = false; toast('Add an API key in Settings to use AI review.'); return; }
      await api.updateWatch(id, { useAi: e.target.checked });
      toast(e.target.checked ? 'AI review on for this page (costs a few cents per post)' : 'AI review off for this page');
    });
    q('pause').addEventListener('click', async () => { await api.updateWatch(id, { paused: !w.paused }); renderWatches(); });
    q('remove').addEventListener('click', async () => {
      if (!confirm(`Stop watching ${w.label}? Past scans stay in Previous scans.`)) return;
      await api.removeWatch(id);
      renderWatches();
    });
    if (q('view')) q('view').addEventListener('click', () => openWatchScan(w));
    q('now').addEventListener('click', async () => {
      $('#scan-progress').classList.remove('hidden');
      $('#scan-progress').textContent = `Scanning ${w.label}…`;
      try {
        const entry = await api.scanWatchNow(id);
        await api.acknowledgeWatch(id);
        renderScan(entry);
        renderScanList();
      } catch (err) {
        toast('Scan failed: ' + cleanErr(err), 7000);
      } finally {
        $('#scan-progress').classList.add('hidden');
        renderWatches();
      }
    });
  });
}

async function openWatchScan(w) {
  const scans = await api.getScans();
  const sc = scans.find((x) => x.id === w.lastScanId);
  if (!sc) { toast('That scan is no longer in history.'); return; }
  await api.acknowledgeWatch(w.id);
  renderScan(sc);
  renderWatches();
  $('#scan-result').scrollIntoView({ behavior: 'smooth' });
}

api.onWatchesChanged(() => { renderWatches(); renderScanList(); });
api.onScanState((st) => {
  scanRunning = st.running;
  $('#scan-btn').disabled = st.running;
  if (st.running && st.background) {
    $('#scan-progress').classList.remove('hidden');
    $('#scan-progress').textContent = `Scheduled scan running in the background: ${st.label}`;
  } else if (!st.running) {
    $('#scan-btn').textContent = 'Scan page';
    if ($('#scan-progress').textContent.startsWith('Scheduled')) $('#scan-progress').classList.add('hidden');
  }
  renderWatches();
});

// ---------- start ----------
(async () => {
  const s = await refreshState();
  applyDefaults(s);
  renderImageChecks();
  renderWatches();
})();
