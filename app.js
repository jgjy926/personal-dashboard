/* Personal Dynamic Dashboard — tab router + six tab modules.
 * Each tab renders from a JSON feed and lazy-initialises on first view.
 * Zero dependencies; charts are hand-rolled inline SVG.
 *
 * The Macro tab is the front end for the sibling macro forecasting engine and
 * lives in macro-engine.js (ten sub-pages); this file keeps the original series
 * monitor, which the engine shows as its "Series Monitor" sub-page. */
'use strict';
const CFG = window.DASH_CONFIG;
const COLOR = getComputedStyle(document.documentElement);
const cv = n => COLOR.getPropertyValue(n).trim();

// ── shared utils ──────────────────────────────────────────────────────────
async function fetchJSON(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fmt(n) {
  if (n == null || !Number.isFinite(+n)) return '—';
  const a = Math.abs(n);
  const max = a !== 0 && a < 1 ? 6 : 4;
  return Number(n).toLocaleString(undefined, { maximumFractionDigits: max, minimumFractionDigits: 2 });
}
function fmtAmt(n) {
  if (n == null || !Number.isFinite(+n)) return '—';
  const a = Math.abs(n);
  const max = a >= 100 ? 2 : a >= 1 ? 3 : 6;
  return Number(n).toLocaleString(undefined, { maximumFractionDigits: max, minimumFractionDigits: 2 });
}
function num(n, d = 0) {
  return n == null || !Number.isFinite(+n) ? '—'
    : Number(n).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
}
function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}
function downloadJSON(obj, filename) {
  saveBlob(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }), filename);
}
/** Filename-safe slug: ASCII, lower case, dash-separated, length-capped. */
function slugify(s, max = 40) {
  return String(s == null ? '' : s).toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '') || 'promo';
}
function agoLabel(iso) {
  if (!iso) return 'unknown';
  const then = new Date(iso), now = new Date();
  const h = Math.round((now - then) / 36e5);
  if (h < 1) return 'just now';
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

/* Reusable multi-series line chart (inline SVG). series: [{name, values, color}].
 * opts.normalize scales EACH series independently to its own 0–100 range (min→0,
 * max→100), so shape/co-movement is comparable regardless of native units. This
 * is deliberately NOT "index to 100 at the first point ÷ first value" — that
 * ratio approach breaks (huge, sign-flipped swings) whenever a series' first
 * value is near zero or negative, e.g. a real yield that opens the window
 * negative. Min–max is robust to that and still shows the same co-movement. */
function lineChart(series, dates, opts = {}) {
  const W = opts.w || 860, H = opts.h || 220, padL = 46, padR = 12, padT = 10, padB = 22;
  const scaler = vals => {
    if (!opts.normalize) return x => x;
    const valid = vals.filter(v => v != null && Number.isFinite(v));
    if (!valid.length) return x => x;
    const lo = Math.min(...valid), hi = Math.max(...valid), rng = (hi - lo) || 1;
    return x => (x == null ? null : ((x - lo) / rng) * 100);
  };
  const prepped = series.filter(s => s.values && s.values.length).map(s => {
    const f = scaler(s.values);
    return { ...s, plot: s.values.map(v => (v == null ? null : f(v))) };
  });
  const all = prepped.flatMap(s => s.plot).filter(Number.isFinite);
  if (!all.length) return '<p class="muted">No data.</p>';
  const n = Math.max(...prepped.map(s => s.plot.length));
  const min = Math.min(...all), max = Math.max(...all), span = (max - min) || 1;
  const xFor = i => padL + (i / Math.max(1, n - 1)) * (W - padL - padR);
  const yFor = v => padT + (1 - (v - min) / span) * (H - padT - padB);
  const ticks = [min, min + span / 2, max].map(v =>
    `<line x1="${padL}" y1="${yFor(v).toFixed(1)}" x2="${W - padR}" y2="${yFor(v).toFixed(1)}" stroke="${cv('--line')}"/>
     <text x="4" y="${(yFor(v) + 3).toFixed(1)}" fill="${cv('--muted')}" font-size="10">${opts.normalize ? v.toFixed(0) : fmt(v)}</text>`).join('');
  const paths = prepped.map(s => {
    // Begin each subpath with M; a null breaks the line and the next point re-Ms
    // (so leading/interior gaps never produce an invalid "L…" path start).
    let pen = false;
    const d = s.plot.map((v, i) => {
      if (v == null) { pen = false; return ''; }
      const cmd = pen ? 'L' : 'M'; pen = true;
      return `${cmd}${xFor(i).toFixed(1)},${yFor(v).toFixed(1)}`;
    }).filter(Boolean).join(' ');
    // `dash` draws a reference line (a threshold, a policy rate) so it never
    // reads as a data series at a glance.
    return d ? `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.dash ? 1.5 : 2}"${
      s.dash ? ` stroke-dasharray="${s.dash}"` : ''}/>` : '';
  }).join('');
  // sparse x labels
  let xlabels = '';
  if (dates && dates.length) {
    const step = Math.ceil(dates.length / 6);
    for (let i = 0; i < dates.length; i += step) {
      xlabels += `<text x="${xFor(i).toFixed(1)}" y="${H - 6}" fill="${cv('--muted')}" font-size="9" text-anchor="middle">${esc(dates[i])}</text>`;
    }
  }
  const legend = prepped.map(s =>
    `<span class="k"><span class="swatch" style="background:${s.color}"></span>${esc(s.name)}</span>`).join('');
  return `<div class="macro-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="chart">${ticks}${paths}${xlabels}</svg></div>
          <div class="legend">${legend}</div>`;
}

// macro-engine.js reuses this chart so both the engine pages and the series
// monitor draw identically rather than each rolling their own axes.
window.lineChart = lineChart;

// ── tab controller ────────────────────────────────────────────────────────
const TABS = ['fx', 'macro', 'campaign', 'air', 'weather', 'status'];
const started = {};
const MODS = {}; // id -> init fn, registered below
function showTab(id) {
  if (!TABS.includes(id)) id = 'fx';
  TABS.forEach(t => {
    document.getElementById('panel-' + t).hidden = t !== id;
    document.getElementById('tab-' + t).classList.toggle('active', t === id);
  });
  // A hidden thumb never fires mouseleave, so the shared image-zoom overlay
  // (Card Promos) could otherwise be left showing over an unrelated tab.
  const zoom = document.getElementById('img-zoom-overlay');
  if (zoom) zoom.classList.remove('show');
  if (!started[id]) { started[id] = true; try { MODS[id](); } catch (e) { console.error(e); } }
  if (location.hash !== '#' + id) history.replaceState(null, '', '#' + id);
}
document.querySelectorAll('.tab').forEach(b =>
  b.addEventListener('click', () => showTab(b.dataset.tab)));

// Back-to-top: shown once the page is scrolled past roughly one screen.
(function () {
  const btn = document.getElementById('to-top');
  if (!btn) return;
  const sync = () => { btn.hidden = window.scrollY < window.innerHeight * 0.8; };
  window.addEventListener('scroll', sync, { passive: true });
  window.addEventListener('resize', sync);
  btn.addEventListener('click', () => {
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' });
  });
  sync();
})();

// ════════════════════════════════ TAB 1 · FX ══════════════════════════════
MODS.fx = function initFX() {
  const API = CFG.fxApi;
  const HOME = 'MYR';
  let CCYS = ['MYR', 'USD'];
  const SOURCES = ['market', 'visa', 'mastercard', 'wise'];
  const LABEL = { market: 'Market', visa: 'Visa', mastercard: 'Mastercard', wise: 'Wise' };
  let WISE_SEND = 0;
  let REFRESH = { utcHour: 1, utcMinute: 15, label: '9:15 AM', tz: 'MYT' };
  const TRAVEL_AMOUNTS = [1, 5, 20, 100, 200, 500, 1000, 5000];
  let lastBySrc = {}, lastCtx = null;
  const els = {};
  ['from', 'to', 'swap', 'refresh', 'cards', 'chart', 'legend', 'chartpair',
    'convAmount', 'convFrom', 'convResults', 'travelCcy', 'travelToggle', 'travelBody']
    .forEach(k => els[k] = document.getElementById(k));
  els.status = document.getElementById('fx-status');
  els.refreshbar = document.getElementById('fx-refreshbar');
  els.generated = document.getElementById('fx-generated');

  const fillSelect = (sel, list) => sel.innerHTML = list.map(c => `<option value="${c}">${c}</option>`).join('');
  const show = (stored, ctx) => (ctx.inverted ? 1 / stored : stored);
  const bySource = rows => { const m = {}; (rows || []).forEach(r => m[r.source] = r); return m; };

  (async function boot() {
    try {
      const r = await fetchJSON(`${API}/api/pairs`);
      if (r && Array.isArray(r.pairs) && r.pairs.length) {
        const spends = r.pairs.map(p => p.spend).filter(c => c !== HOME);
        CCYS = [HOME, ...spends];
        WISE_SEND = Number(r.wise_send_myr) || 0;
        if (r.refresh) REFRESH = r.refresh;
      }
    } catch { /* keep fallback list */ }

    fillSelect(els.from, CCYS); fillSelect(els.to, CCYS);
    els.from.value = HOME;
    els.to.value = CCYS.includes('USD') ? 'USD' : (CCYS[1] || HOME);
    els.from.addEventListener('change', () => { enforceOneHome('from'); load(); });
    els.to.addEventListener('change', () => { enforceOneHome('to'); load(); });
    els.swap.addEventListener('click', () => { const f = els.from.value; els.from.value = els.to.value; els.to.value = f; load(); });
    els.refresh.addEventListener('click', load);
    els.convAmount.addEventListener('input', renderConverter);

    const foreign = CCYS.filter(c => c !== HOME);
    fillSelect(els.travelCcy, foreign);
    els.travelCcy.value = foreign.includes(els.to.value) ? els.to.value : (foreign[0] || 'USD');
    els.travelToggle.addEventListener('click', () => {
      const openIt = els.travelBody.hidden;
      els.travelBody.hidden = !openIt;
      els.travelToggle.textContent = openIt ? 'Hide' : 'Show';
      els.travelToggle.setAttribute('aria-expanded', String(openIt));
      if (openIt) loadTravel();
    });
    els.travelCcy.addEventListener('change', () => { if (!els.travelBody.hidden) loadTravel(); });

    renderRefreshBar(); setInterval(renderRefreshBar, 60000);
    load();
  })();

  function renderRefreshBar() {
    if (!els.refreshbar) return;
    const now = new Date();
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), REFRESH.utcHour, REFRESH.utcMinute, 0));
    if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
    const mins = Math.max(0, Math.round((next - now) / 60000));
    const rel = mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
    const myt = `${REFRESH.label} ${REFRESH.tz}`;
    const viewerIsMYT = now.getTimezoneOffset() === -480;
    const localStr = next.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
    const when = viewerIsMYT ? `<b>${myt}</b> (your local time)` : `<b>${myt}</b> — that's <b>${localStr}</b> your time`;
    els.refreshbar.innerHTML = `🕘 Market, Visa &amp; Mastercard refresh daily at ${when} · next in <span class="next">${rel}</span> · Wise updates live`;
  }
  function enforceOneHome(changed) {
    const f = els.from.value, t = els.to.value;
    if (f !== HOME && t !== HOME) { if (changed === 'from') els.to.value = HOME; else els.from.value = HOME; }
    else if (f === HOME && t === HOME) { const def = CCYS.find(c => c !== HOME) || 'USD'; if (changed === 'from') els.to.value = def; else els.from.value = def; }
  }
  async function load() {
    const from = els.from.value, to = els.to.value;
    const foreign = from === HOME ? to : from;
    const ctx = { from, to, foreign, inverted: from === HOME };
    setStatus(''); renderCards({}, ctx);
    try {
      const [rates, history] = await Promise.all([
        fetchJSON(`${API}/api/rates?base=${HOME}&quote=${foreign}`),
        fetchJSON(`${API}/api/history?base=${HOME}&quote=${foreign}&days=30`).catch(() => null)
      ]);
      const bySrc = bySource(rates.rates);
      renderCards(bySrc, ctx);
      lastBySrc = bySrc; lastCtx = ctx; renderConverter();
      els.generated.textContent = rates.generated_at ? `Checked ${new Date(rates.generated_at).toLocaleTimeString()}` : '';
      if (history) renderChart(history, ctx);
    } catch (err) {
      setStatus(`Could not reach the FX API (${err.message}). Showing last view. Set a different Worker URL via localStorage 'fx_api' if needed.`);
    }
  }
  function renderCards(bySrc, ctx) { els.cards.innerHTML = SOURCES.map(src => card(src, bySrc[src], bySrc.market, ctx)).join(''); }
  function card(src, r, market, ctx) {
    const has = r && r.rate != null;
    const val = has ? fmt(show(r.rate, ctx)) : '—';
    const badge = staleBadge(r ? r.stale_days : null, has);
    const asOf = r && r.as_of ? `as of ${r.as_of}` : 'no data yet';
    const stale = !has || (r.stale_days != null && r.stale_days > 3);
    let spread = '';
    if (has && src !== 'market' && market && market.rate) {
      const pct = ((r.rate - market.rate) / market.rate) * 100;
      spread = `<div class="spread ${pct >= 0 ? 'up' : 'down'}">${pct >= 0 ? '+' : ''}${pct.toFixed(2)}% vs market</div>`;
    }
    const bench = has && r.benchmark != null ? `<div class="sub">benchmark ${fmt(show(r.benchmark, ctx))}</div>` : '';
    const note = src === 'wise' ? `<div class="sub">mid-market · Wise card</div>` : '';
    return `<div class="rate-card ${stale ? 'stale' : ''}">${badge}
      <div class="src ${src}"><span class="dot"></span>${LABEL[src]}</div>
      <div class="val ${has ? '' : 'missing'}">${val}</div>
      <div class="sub">${ctx.to} per 1 ${ctx.from}</div>${note}
      <div class="sub">${asOf}</div>${bench}${spread}</div>`;
  }
  function staleBadge(days, has) {
    if (!has) return `<span class="badge red">missing</span>`;
    if (days == null) return '';
    if (days <= 1) return `<span class="badge green">fresh</span>`;
    if (days <= 3) return `<span class="badge amber">${days}d old</span>`;
    return `<span class="badge red">${days}d stale</span>`;
  }
  function renderChart(history, ctx) {
    els.chartpair.textContent = `${ctx.from} → ${ctx.to}`;
    const g = { market: [], visa: [], mastercard: [], wise: [] };
    (history.series || []).forEach(r => { if (g[r.source]) g[r.source].push(r); });
    const dates = [...new Set((history.series || []).map(d => d.as_of))].sort();
    const tv = v => show(v, ctx);
    const colors = { market: cv('--market'), visa: cv('--visa'), mastercard: cv('--mc'), wise: cv('--wise') };
    const series = SOURCES.map(src => {
      const pts = (g[src] || []).slice().sort((a, b) => a.as_of.localeCompare(b.as_of));
      const values = dates.map(d => { const p = pts.find(x => x.as_of === d); return p ? tv(p.rate) : null; });
      return { name: LABEL[src], values, color: colors[src] };
    }).filter(s => s.values.some(v => v != null));
    els.chart.innerHTML = series.length ? lineChart(series, dates, { w: 820 }).replace(/<div class="legend">[\s\S]*<\/div>\s*$/, '') : '<p class="muted">No history yet.</p>';
    els.legend.innerHTML = series.map(s => `<span class="k"><span class="swatch" style="background:${s.color}"></span>${s.name}</span>`).join('');
  }
  function renderConverter() {
    if (!lastCtx) return;
    els.convFrom.textContent = lastCtx.from;
    const amt = Number(els.convAmount.value);
    if (!Number.isFinite(amt) || amt < 0) { els.convResults.innerHTML = ''; return; }
    els.convResults.innerHTML = SOURCES.map(src => {
      const r = lastBySrc[src], has = r && r.rate != null;
      const out = has ? amt * show(r.rate, lastCtx) : null;
      return `<div class="conv-row ${has ? '' : 'missing'}"><span class="src ${src}"><span class="dot"></span>${LABEL[src]}</span>
        <span class="camt">${has ? `${fmtAmt(out)} ${lastCtx.to}` : '—'}</span></div>`;
    }).join('');
  }
  async function loadTravel() {
    const ccy = els.travelCcy.value;
    els.travelBody.innerHTML = '<p class="muted">Loading…</p>';
    try { const data = await fetchJSON(`${API}/api/rates?base=${HOME}&quote=${ccy}`); renderTravel(bySource(data.rates), ccy); }
    catch { els.travelBody.innerHTML = `<p class="muted">Couldn't load ${ccy} rates.</p>`; }
  }
  function renderTravel(bySrc, ccy) {
    const cols = SOURCES.filter(s => bySrc[s] && bySrc[s].rate != null);
    if (!cols.length) { els.travelBody.innerHTML = `<p class="muted">No rates for ${ccy} yet.</p>`; return; }
    const head = `<tr><th class="l">${ccy}</th>${cols.map(s => `<th><span class="src ${s}"><span class="dot"></span>${LABEL[s]}</span></th>`).join('')}</tr>`;
    const body = TRAVEL_AMOUNTS.map(a => `<tr><td class="l">${a.toLocaleString()}</td>${cols.map(s => `<td>${fmtAmt(a * bySrc[s].rate)}</td>`).join('')}</tr>`).join('');
    els.travelBody.innerHTML = `<div class="table-scroll"><table class="data-table"><thead>${head}</thead><tbody>${body}</tbody></table></div>
      <p class="muted" style="margin-top:8px">Amounts in <b>${ccy}</b>, values in <b>MYR</b> — what each source charges.</p>`;
  }
  function setStatus(msg) { els.status.hidden = !msg; els.status.textContent = msg; }
};

// ════════════════════════════════ TAB 2 · MACRO ═══════════════════════════
/* The Macro tab is now the forecasting engine's shell. macro-engine.js renders
 * the ten spec pages from data/macro_engine.json; the original series monitor
 * below is handed to it as one more sub-page, so nothing that already worked
 * was thrown away — the overlay chart, the lagged-unemployment panel and the
 * Treasury supply panel all still render, one click away. */
MODS.macro = async function initMacro() {
  const root = document.getElementById('macro-body');
  if (!window.MACRO_ENGINE) {
    root.innerHTML = `<div class="errbox">macro-engine.js did not load — check the script tag order in index.html (it must come before app.js).</div>`;
    return;
  }
  // The Dalio Lens brings its own feed (tools/fetch_dalio.py); it is left off
  // the sub-nav if dalio-lens.js failed to load rather than shown broken.
  const extras = window.DALIO_LENS ? [{
    id: 'dalio', label: '🌀 Dalio Lens',
    fn: (host, engine) => window.DALIO_LENS.render(host, CFG.feeds.dalioLens, engine)
  }] : [];
  await window.MACRO_ENGINE.render(root, CFG.feeds.macroEngine, renderSeriesMonitor, extras);
  renderEngineAlerts(root);
};

/* Alerts that belong on every Macro page, not just the drill-down: today, the
 * Standing Repo Facility watch. Read from the series feed (data/macro.json),
 * which the engine itself never loads. A failure only hides the strip. */
async function renderEngineAlerts(root) {
  const slot = root.querySelector('#engine-alerts');
  if (!slot) return;
  let d;
  try { d = await fetchJSON(CFG.feeds.macro); } catch { return; }
  slot.innerHTML = srfAlertHtml(d);
  // The strip is a doorway to the SRF charts on the Series Monitor page.
  slot.querySelectorAll('[data-open-monitor]').forEach(el => el.addEventListener('click', () => {
    const tab = root.querySelector('.engine-nav .subtab[data-page="monitor"]');
    if (tab) tab.click();
  }));
}

const bnTxt = v => v == null ? '—' : `$${Number(v).toLocaleString(undefined, { maximumFractionDigits: 1 })}bn`;

/* SRF status, graded in fetch_macro.py (srf_alert) so the thresholds live in one
 * place; this only paints it. watch = 5-day peak inside the $50-100bn monitoring
 * range, breach = above it: a caution-tape banner. Otherwise a slim status line,
 * so a quiet facility still visibly reads as "checked, quiet" rather than absent. */
function srfAlertHtml(d) {
  const al = (d.funding || {}).alert;
  if (!al || al.level === 'unknown') return '';
  const spread = (d.snapshot || []).find(c => c.id === 'SOFR_SRF');
  const rateTxt = al.peak_rate == null ? '' : fmt(al.peak_rate) + '% ';
  const more = `<button type="button" class="linkish" data-open-monitor>View SRF charts →</button>`;

  if (al.level !== 'watch' && al.level !== 'breach') {
    return `<div class="srf-strip">
      <span class="chip ok">SRF normal</span>
      <span>Standing Repo Facility <b>${bnTxt(al.latest_bn)}</b> on ${esc(al.latest_date)}</span>
      <span class="muted">· 5-day peak ${bnTxt(al.peak_bn)}${al.calendar ? ` (${esc(al.calendar)})` : ''}${
        spread ? ` · SOFR ${spread.value > 0 ? '+' : ''}${spread.value} bp vs SRF rate` : ''}
        · watch range ${bnTxt(al.watch_bn)}–${bnTxt(al.breach_bn)}</span>
      ${more}
    </div>`;
  }
  const breach = al.level === 'breach';
  return `
    <div class="hazard hazard-${al.level}" role="alert">
      <div class="hazard-inner">
        <span class="b-ico">${breach ? '🚨' : '⚠️'}</span>
        <div>
          <div class="b-title">SRF ${breach ? 'BREACH' : 'WATCH'} — ${bnTxt(al.peak_bn)} drawn from the Fed's Standing Repo Facility on ${esc(al.peak_date)}${
            al.calendar ? ` <span class="chip">${esc(al.calendar)}</span>` : ''}</div>
          <div class="b-detail">${breach
            ? `Above the ${bnTxt(al.breach_bn)} ceiling of the monitoring range. Private overnight repo is short enough that dealers are paying the Fed's ${rateTxt}ceiling rate in size — treat as a funding-stress event.`
            : `Inside the ${bnTxt(al.watch_bn)}–${bnTxt(al.breach_bn)} monitoring range. Dealers are borrowing at the Fed's ${rateTxt}ceiling rate because private repo got more expensive.`}
            Latest day (${esc(al.latest_date)}): ${bnTxt(al.latest_bn)}. Peak taken over the last ${al.window_days} operation days.</div>
          <div class="b-caveat">${al.calendar
            ? `Lands on a ${esc(al.calendar)} — balance-sheet and settlement dates routinely pull take-up up; it matters more if the next ordinary day stays high.`
            : 'Not a calendar date — a spike on an ordinary day is the more meaningful kind.'}</div>
          <div style="margin-top:6px">${more}</div>
        </div>
      </div>
    </div>`;
}

/* The original Macro Monitor: raw series cards, the real-yield/gold/S&P overlay,
 * the lagged-unemployment panel and Treasury supply. Spec 27 says the main
 * dashboard should not be buried in raw economic series and that they belong in
 * a drill-down — this is that drill-down. */
async function renderSeriesMonitor(root) {
  root.innerHTML = '<p class="muted loading">Loading series monitor…</p>';
  let d;
  try { d = await fetchJSON(CFG.feeds.macro); }
  catch (e) { root.innerHTML = `<div class="errbox">Couldn't load the series feed (${esc(e.message)}). Expected at <code>${esc(CFG.feeds.macro)}</code>. Generate it with <code>python tools/fetch_macro.py</code>.</div>`; return; }

  const sample = d.meta && d.meta.sample;
  const rg = d.regime || {};

  // Age is computed HERE, against the reader's clock, never baked into the feed.
  // A baked "3 days old" would itself go stale the moment the refresh job stops
  // — which is precisely the failure this is meant to expose.
  const DAY = 86400000;
  const ageDays = iso => {
    const t = Date.parse(iso);
    return Number.isNaN(t) ? null : Math.floor((Date.now() - t) / DAY);
  };
  // What counts as "old" depends on the release cadence, and the cadence is a
  // property of the PUBLISHER, not of the word "daily". The Fed's broad dollar
  // index is a daily series shipped weekly in the H.10; Case-Shiller reports the
  // month before last. Both were being painted amber for running exactly on
  // schedule, which is how a staleness warning stops being believed. So the feed
  // now carries `stale_after` for any series whose cadence isn't the generic
  // case, and only falls back to the blanket rule when it doesn't: a daily
  // series more than ~4 days behind is worth a second look (a long weekend plus
  // a public holiday is 4), a monthly one only past ~45.
  const staleAfter = s => (s.stale_after != null ? s.stale_after : s.freq === 'monthly' ? 45 : 4);

  const cards = (d.snapshot || []).map(s => {
    const dir = s.change == null ? '' : (s.change >= 0 ? 'up' : 'down');
    const arrow = s.change == null ? '' : (s.change >= 0 ? '▲' : '▼');
    const unit = { '%': '%', '$bn': 'bn', bp: ' bp' }[s.unit] || '';
    const pre = (s.unit === '$' || s.unit === '¥' || s.unit === '$bn') ? s.unit[0] : '';
    const age = ageDays(s.as_of);
    const stale = age != null && age > staleAfter(s);
    const agoTxt = age == null ? '' : age <= 0 ? 'today' : age === 1 ? '1d ago' : `${age}d ago`;
    // The source is on the card, not just in the JSON: "why is this number from
    // last Friday" is only answerable if you can see which release produced it.
    const src = s.source ? ` · ${esc(s.source)}` : '';
    // …and for the series with no faster publisher, the schedule it runs on,
    // which is the actual answer to that question rather than a hint towards it.
    const rel = s.release ? ` · ${esc(s.release)}` : '';
    return `<div class="stat" title="${esc(s.label)} — latest observation ${esc(s.as_of)}${
        s.source ? `, from ${esc(s.source)}` : ''}${
        s.release ? `; published ${esc(s.release)}` : ''}">
      <span class="k">${esc(s.label)} <span class="chip freq">${esc(s.freq || '')}</span>${
        s.provisional ? ' <span class="chip ok">live</span>' : ''}</span>
      <div class="v">${pre}${fmt(s.value)}${unit}</div>
      <div class="d ${dir}">${arrow} ${s.change == null ? '' : fmt(Math.abs(s.change))}</div>
      <div class="meta${stale ? ' stale' : ''}">as of ${esc(s.as_of)}${
        agoTxt ? ` <span class="ago">(${agoTxt})</span>` : ''}${src}${rel}</div>
    </div>`;
  }).join('');

  // Daily series can legitimately show DIFFERENT "as of" dates — each is an
  // independent release (Treasury yields, breakeven, equities…) with its own
  // publish schedule, not all stamped by one clock. Surface that explicitly
  // whenever it's actually happening, so a 1-day gap between two "daily" cards
  // reads as expected, not as a stale-fetch bug.
  const dailyDates = [...new Set((d.snapshot || []).filter(s => s.freq === 'daily').map(s => s.as_of))];
  const dateSkewNote = dailyDates.length > 1
    ? `<p class="muted" style="margin:-4px 0 12px">ℹ️ Daily series don't all show the same date (${dailyDates.slice().sort().join(' vs ')}) — each is published independently by its own source on its own schedule (the Treasury curve posts the same afternoon, US equities settle overnight, and the Fed's H.10 broad dollar index is a daily series released <em>weekly</em>, on Mondays); not a stale fetch. Each card names its own cadence.</p>`
    : '';

  // The stale-card question the individual "as of" dates cannot answer: is the
  // FETCHER still running at all? An old observation on a feed rebuilt an hour
  // ago is an upstream publication lag; an old observation on a feed that itself
  // hasn't been rebuilt in days is a broken job. Separating those two is the
  // whole point, so the age of the feed is stated outright rather than inferred.
  const feedAgeH = d.meta && d.meta.generated_at
    ? Math.floor((Date.now() - Date.parse(d.meta.generated_at)) / 3600000) : null;
  const feedNote = feedAgeH == null ? ''
    : feedAgeH > 36
      ? `<div class="disclaimer">⚠ This feed was last rebuilt <b>${Math.floor(feedAgeH / 24)} days ago</b> (${esc(d.meta.generated_at)}). The daily refresh job looks like it has stopped — check the "Refresh feeds &amp; deploy" workflow in GitHub Actions. Every figure below is frozen at that date.</div>`
      : `<p class="muted" style="margin:-4px 0 12px">🔄 Feed rebuilt ${feedAgeH < 1 ? 'less than an hour' : feedAgeH === 1 ? '1 hour' : `${feedAgeH} hours`} ago${
          d.meta.latest_observation ? `; newest market observation ${esc(d.meta.latest_observation)}` : ''}. Cards dated further back are waiting on their publisher, not on this job.</p>`;

  const ov = d.overlay || {};
  const overlayChart = lineChart([
    { name: 'Real yield', values: ov.series && ov.series.real_yield, color: cv('--s1') },
    { name: 'Gold', values: ov.series && ov.series.gold, color: cv('--s2') },
    { name: 'S&P 500', values: ov.series && ov.series.sp500, color: cv('--s3') }
  ], ov.dates, { normalize: true, w: 860 });

  // Oil and FX get their own blocks rather than extra lines on the overlay above:
  // each block is single-unit, so it plots on a REAL axis (normalize:false) and the
  // actual $/bbl and yen levels stay readable — the overlay's 0-100 rescale exists
  // only because real yield / gold / S&P have no common scale.
  const has = o => o && o.series && Object.values(o.series).some(v => v && v.length);

  const oil = d.oil || {};
  const oilBlock = !has(oil) ? '' : `<div class="card-block">
    <h3>Crude oil <span class="muted">— Brent vs WTI, $/bbl</span></h3>
    ${lineChart([
      { name: 'Brent', values: oil.series.brent, color: cv('--s1') },
      { name: 'WTI', values: oil.series.wti, color: cv('--s2') }
    ], oil.dates, { w: 860, h: 190 })}
    <p class="muted" style="margin-top:6px">${esc(oil.note || '')}</p></div>`;

  const fx = d.fx || {};
  const fxBlock = !has(fx) ? '' : `<div class="card-block">
    <h3>USD/JPY <span class="muted">— yen per US dollar</span></h3>
    ${lineChart([
      { name: 'USD/JPY', values: fx.series.usdjpy, color: cv('--s3') }
    ], fx.dates, { w: 860, h: 190 })}
    <p class="muted" style="margin-top:6px">${esc(fx.note || '')}</p></div>`;

  const lag = d.lag || {};
  const lagChart = lineChart([
    { name: 'Unemployment', values: lag.unemployment, color: cv('--s1') },
    { name: `Real yield (led ${lag.lead_months || 15}m)`, values: lag.real_yield_lead, color: cv('--s2') }
  ], lag.dates, { normalize: true, w: 860, h: 190 });

  // Standing Repo Facility charts. The alert banner itself is drawn above the
  // engine's page nav (srfAlertHtml), so it is not repeated here.
  const fu = d.funding || {};
  const al = fu.alert || {};
  const fs = fu.series || {};
  const flat = v => (fu.dates || []).map(() => v);
  const fundingBlock = !(fu.dates && fu.dates.length) ? '' : `<div class="card-block">
    <div class="block-head"><h3>Standing Repo Facility <span class="muted">— daily take-up, $bn</span></h3>
      <span class="chip ${al.level === 'breach' ? 'bad' : al.level === 'watch' ? 'warn' : 'ok'}">${
        al.level === 'breach' ? 'breach' : al.level === 'watch' ? 'watch' : 'normal'} · ${bnTxt(al.peak_bn)} 5-day peak</span></div>
    ${lineChart([
      { name: 'SRF take-up', values: fs.srf_bn, color: cv('--s1') },
      { name: `Watch ${bnTxt(al.watch_bn || 50)}`, values: flat(al.watch_bn || 50), color: cv('--amber'), dash: '5 4' },
      { name: `Breach ${bnTxt(al.breach_bn || 100)}`, values: flat(al.breach_bn || 100), color: cv('--red'), dash: '5 4' }
    ], fu.dates, { w: 860, h: 170 })}
    <h3 style="margin-top:14px">Funding corridor <span class="muted">— %, daily</span></h3>
    ${lineChart([
      { name: 'SRF rate (ceiling)', values: fs.srf_rate, color: cv('--red'), dash: '5 4' },
      { name: 'SOFR 99th pct', values: fs.sofr_p99, color: cv('--s2') },
      { name: 'SOFR', values: fs.sofr, color: cv('--s1') },
      { name: 'ON RRP rate (floor)', values: fs.rrp_rate, color: cv('--green'), dash: '5 4' }
    ], fu.dates, { w: 860, h: 190 })}
    <p class="muted" style="margin-top:6px">${esc(fu.note || '')}</p></div>`;

  const missing = (d.meta && d.meta.missing_series) || [];
  root.innerHTML = `
    ${sample ?`<div class="disclaimer">⚠ Showing <b>sample</b> data for UI review — wire the FRED/Stooq feed (Phase B) to go live. ${esc(d.meta.data_note || '')}</div>` : ''}
    ${missing.length ? `<div class="disclaimer">⚠ Data source gap: <b>${esc(missing.join(', '))}</b> could not be fetched this run (e.g. the upstream series was renamed/discontinued) — shown as missing rather than guessed.</div>` : ''}
    <div class="banner regime-${esc(rg.label || 'Mixed')}">
      <span class="b-ico">🧭</span>
      <div><div class="b-title">Regime: ${esc(rg.label || '—')}</div>
        <div class="b-detail">${esc(rg.detail || '')}</div>
        <div class="b-caveat">${esc(rg.caveat || 'Heuristic, not a signal.')}</div></div>
    </div>
    ${feedNote}
    ${dateSkewNote}
    <div class="stat-grid">${cards}</div>
    <div class="card-block"><h3>Real yield · Gold · S&amp;P 500 <span class="muted">— each scaled to its own 0–100 range</span></h3>${overlayChart}
      <p class="muted" style="margin-top:6px">${esc(ov.note || '')}</p></div>
    ${fundingBlock}
    ${oilBlock}
    ${fxBlock}
    <div class="card-block"><h3>Unemployment vs lagged real yield</h3>${lagChart}
      <p class="muted" style="margin-top:6px">${esc(lag.note || '')}</p></div>
    <div id="treasury-panel"></div>
    <div class="freshline"><span>${esc((d.meta && d.meta.disclaimer) || '')}</span></div>`;

  renderTreasuryPanel(root.querySelector('#treasury-panel'));
}

/* US Treasury supply panel — upcoming auctions (new issuance / reopenings) and
 * recent buybacks. Loaded separately from the macro feed so a Treasury outage
 * can never blank the macro tab: on failure the panel just omits itself. */
async function renderTreasuryPanel(root) {
  if (!root) return;
  let t;
  try { t = await fetchJSON(CFG.feeds.treasury); }
  catch { return; }   // silently skip — macro cards/charts above still stand

  const fmtDay = s => {
    const dt = new Date(s + 'T00:00:00');
    return Number.isNaN(+dt) ? esc(s)
      : dt.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  };
  const daysAway = s => {
    const dt = new Date(s + 'T00:00:00');
    if (Number.isNaN(+dt)) return null;
    const now = new Date(); now.setHours(0, 0, 0, 0);
    return Math.round((dt - now) / 86400000);
  };
  const bn = v => v == null ? '—' : `$${(v / 1e9).toFixed(2)}B`;

  const auctions = t.upcoming_auctions || [];
  const buybacks = t.recent_buybacks || [];
  if (!auctions.length && !buybacks.length) return;

  const auctionRows = auctions.map((a, i) => {
    const d0 = daysAway(a.auction_date);
    const when = d0 === 0 ? 'today' : d0 === 1 ? 'tomorrow' : d0 > 1 ? `in ${d0}d` : '';
    return `<tr${i === 0 ? ' class="next-up"' : ''}>
      <td class="l"><b>${fmtDay(a.auction_date)}</b>${when ? ` <span class="muted">${when}</span>` : ''}</td>
      <td class="l">${esc(a.security_type)} · ${esc(a.term)}</td>
      <td class="l">${fmtDay(a.issue_date)}</td>
      <td>${a.rate ? Number(a.rate).toFixed(3) + '%' : '<span class="muted">at auction</span>'}</td>
    </tr>`;
  }).join('');

  // Auction RESULTS — what the rows in the table above became once they were
  // actually held. Two percentages, kept visually distinct because they answer
  // different questions and are easy to conflate (see the footnote).
  const results = t.recent_results || [];
  const pc = v => v == null ? '—' : `${v.toFixed(1)}%`;
  const rate = v => v == null ? '—' : `${v.toFixed(3)}%`;
  const share = (part, whole) => (part == null || !whole) ? '—'
    : `${Math.round(part / whole * 100)}%`;

  const resultRows = results.map(r => {
    // Bills clear on a discount rate; their comparable annualised figure is the
    // separate investment rate. Showing the headline alone would understate a
    // bill against a note sitting in the same column.
    const stop = rate(r.stop_rate) + (r.investment_rate != null
      ? ` <span class="muted">/ ${rate(r.investment_rate)}</span>` : '');
    return `<tr>
      <td class="l"><b>${fmtDay(r.auction_date)}</b></td>
      <td class="l">${esc(r.security_type)} · ${esc(r.term)}</td>
      <td class="num">${stop}</td>
      <td class="num">${r.bid_to_cover == null ? '—' : r.bid_to_cover.toFixed(2)}</td>
      <td class="num"><b>${pc(r.allotted_at_high)}</b></td>
      <td class="num">${bn(r.accepted)}<span class="muted"> / ${bn(r.tendered)}</span></td>
      <td class="num">${share(r.indirect_accepted, r.accepted)}<span class="muted"> · ${
        share(r.dealer_accepted, r.accepted)}</span></td>
    </tr>`;
  }).join('');

  const buybackRows = buybacks.map(b => {
    // A low hit rate against a filled cap is a CAPPED operation, not refused
    // offers. Marking the capped ones stops the two reading the same.
    const capped = b.par_cap != null && b.par_accepted != null
      && b.par_accepted >= b.par_cap - 1;
    return `<tr>
      <td class="l"><b>${fmtDay(b.operation_date)}</b></td>
      <td class="l">${esc(b.operation_type)}</td>
      <td class="l">${esc(b.maturity_bucket)}</td>
      <td class="num">${bn(b.par_offered)}</td>
      <td class="num">${bn(b.par_accepted)}${
        capped ? ' <span class="chip freq">at cap</span>' : ''}</td>
      <td class="num">${share(b.par_accepted, b.par_offered)}</td>
    </tr>`;
  }).join('');

  root.innerHTML = `
    ${auctions.length ? `<div class="card-block"><h3>🇺🇸 Upcoming Treasury auctions <span class="muted">— new issuance &amp; reopenings</span></h3>
      <div class="table-scroll"><table class="data-table">
        <thead><tr><th class="l">Auction</th><th class="l">Security</th><th class="l">Settles</th><th>Coupon</th></tr></thead>
        <tbody>${auctionRows}</tbody></table></div>
      <p class="muted small" style="margin-top:8px">Announced but not yet held. “At auction” = price/yield set on the day (bills and new issues); a coupon shown means it's a reopening of an existing bond.</p>
    </div>` : ''}
    ${results.length ? `<div class="card-block"><h3>📊 Recent auction results <span class="muted">— what they cleared at</span></h3>
      <div class="table-scroll"><table class="data-table">
        <thead><tr><th class="l">Auction</th><th class="l">Security</th>
          <th class="num">Stop-out<span class="muted"> / inv.</span></th>
          <th class="num">Bid/cover</th><th class="num">Allot @ high</th>
          <th class="num">Accepted<span class="muted"> / tendered</span></th>
          <th class="num">Indirect<span class="muted"> · dealer</span></th></tr></thead>
        <tbody>${resultRows}</tbody></table></div>
      <p class="muted small" style="margin-top:8px">Every winner pays the same <b>stop-out</b> rate (bills show discount rate / investment rate — the second is the comparable annualised figure). <b>Allot @ high</b> is the share of bids <em>at</em> that rate which were filled: the number that actually moves, and the one to read. <b>Accepted / tendered</b> sits near 35% by construction — Treasury fixes the size in advance and bidders over-bid about 3×, so it is not a demand signal. A rising <b>dealer</b> share means the auction had to be absorbed rather than bought. The <em>tail</em> (stop-out vs when-issued) isn't published in this feed and is deliberately not estimated.</p>
    </div>` : ''}
    ${buybacks.length ? `<div class="card-block"><h3>🔁 Recent Treasury buybacks <span class="muted">— completed operations</span></h3>
      <div class="table-scroll"><table class="data-table">
        <thead><tr><th class="l">Operation</th><th class="l">Purpose</th><th class="l">Maturity bucket</th>
          <th class="num">Offered</th><th class="num">Accepted</th><th class="num">Hit rate</th></tr></thead>
        <tbody>${buybackRows}</tbody></table></div>
      <p class="muted small" style="margin-top:8px">⚠ These are operations already <b>completed</b>, not a forward schedule — Treasury only publishes upcoming buyback calendars inside quarterly-refunding PDFs, not as a structured feed, so no “next buyback” date is claimed here.</p>
    </div>` : ''}
    <div class="freshline"><span>Sources: <b>TreasuryDirect</b> (auctions &amp; results) · <b>Treasury Fiscal Data</b> (buybacks)</span>
      <span>· fetched ${esc((t.meta && t.meta.generated_at || '').slice(0, 10))}</span></div>`;
}

// ════════════════════════════════ TAB 3 · CAMPAIGN ════════════════════════
// Full-size image preview: one reusable overlay, shared by every card. The
// card thumbnail is deliberately cropped (object-fit: cover, fixed height, for
// a uniform grid) — this overlay is what shows the COMPLETE, uncropped image.
// Fixed-position so it always escapes the card's own rounded-corner clipping,
// regardless of scroll position or which card triggered it.
//
// Two trigger paths, because "point at it" means different things on
// different devices: mouseenter/mouseleave give an instant hover preview on
// desktop, but never fire at all on touch (there is no hover state on a
// phone/tablet) — a touch-only user would otherwise NEVER see the full image,
// only the cropped thumbnail. click/tap opens it on every device (a tap
// synthesizes a click) and stays open until dismissed by tapping the overlay
// itself or pressing Escape, so it works as a real "view full image" action
// on mobile, not just a hover-only desktop nicety.
function ensureZoomOverlay() {
  let ov = document.getElementById('img-zoom-overlay');
  if (ov) return ov;
  ov = document.createElement('div');
  ov.id = 'img-zoom-overlay';
  ov.className = 'zoom-overlay';
  ov.innerHTML = '<img alt=""><span class="zoom-hint">Tap anywhere to close</span>';
  document.body.appendChild(ov);
  ov.addEventListener('click', () => ov.classList.remove('show'));       // tap/click anywhere to dismiss
  document.addEventListener('keydown', e => { if (e.key === 'Escape') ov.classList.remove('show'); });
  return ov;
}
function wireImageZoom(container) {
  const overlay = ensureZoomOverlay();
  const img = overlay.querySelector('img');
  const open = src => { img.src = src; overlay.classList.add('show'); };
  container.querySelectorAll('.thumb img').forEach(el => {
    el.addEventListener('mouseenter', () => open(el.src));
    el.addEventListener('mouseleave', () => overlay.classList.remove('show'));
    el.addEventListener('click', e => { e.preventDefault(); open(el.src); });
  });
}

MODS.campaign = async function initCampaign() {
  const root = document.getElementById('campaign-body');
  const consoleRoot = document.getElementById('campaign-console');

  // One feed per source (CFG.feeds.promos: Public Bank, HLB, UOB…), each with its
  // bank and kind in meta. A feed that fails to load drops out with a note
  // instead of blanking the tab. Which feed a promo came from is kept in a Map,
  // not on the promo, so it can never leak into the Console's exported JSON.
  const files = CFG.feeds.promos || [];
  const loaded = await Promise.allSettled(files.map(f => fetchJSON(f)));
  const feeds = [];
  const failed = [];
  const feedOf = new Map();
  loaded.forEach((r, i) => {
    if (r.status !== 'fulfilled') { failed.push(files[i]); return; }
    const meta = r.value.meta || {};
    const f = { file: files[i], doc: r.value, meta, kind: meta.kind === 'deal' ? 'deal' : 'campaign',
      bank: meta.bank || '', bankName: meta.bank_name || meta.bank || files[i].split('/').pop() };
    feeds.push(f);
    (r.value.promotions || []).forEach(p => feedOf.set(p, f));
  });
  if (!feeds.length) { root.innerHTML = `<div class="errbox">Couldn't load any promotions feed. Expected them at <code>${esc(files.join(', '))}</code>.</div>`; return; }

  const list = [...feedOf.keys()];
  if (!list.length) { root.innerHTML = `<div class="emptybox">No promotions yet. Run the scrapers in <code>tools/</code> (see README), then <code>tools/merge_campaign.py</code>.</div>`; return; }
  const campaigns = list.filter(p => feedOf.get(p).kind === 'campaign');
  const deals = list.filter(p => feedOf.get(p).kind === 'deal');
  const bankOf = p => p.bank || feedOf.get(p).bank;
  const bankNames = {};
  const bankOrder = [];
  feeds.forEach(f => { if (f.bank && !bankNames[f.bank]) { bankNames[f.bank] = f.bankName; bankOrder.push(f.bank); } });
  const bankLabel = b => ({ 'Hong Leong Bank': 'HLB' })[bankNames[b]] || bankNames[b] || b;

  // "New" = first detected on its bank's page on the day that feed was built
  // (each feed carries its own `today`), else the viewer's local date.
  const localToday = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD
  const fmtDate = s => { const t = new Date(s); return Number.isNaN(+t) ? esc(s) : t.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };
  const isNew = p => !!p.first_seen && p.first_seen === (feedOf.get(p).meta.today || localToday);

  // Expiry runs on the VIEWER's date, not the feed's `today`: a failed scrape leaves
  // an older feed up, and an offer that has ended should read as ended whatever day
  // the data was built. `end_date` (YYYY-MM-DD) is written with the summary or
  // derived from the period text by tools/merge_campaign.py; a promo without one
  // never gets a badge and is never hidden.
  const daysLeft = p => /^\d{4}-\d{2}-\d{2}$/.test(p.end_date || '')
    ? Math.round((Date.parse(p.end_date) - Date.parse(localToday)) / 864e5) : null;
  const isExpired = p => (daysLeft(p) ?? 0) < 0;
  const fmtIso = s => new Date(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const endNote = p => {
    const n = daysLeft(p);
    if (n === null || n > 7) return '';
    if (n < 0) return `<div class="ends expired">⌛ Ended ${fmtIso(p.end_date)}</div>`;
    return `<div class="ends soon">⏳ ${n === 0 ? 'Ends today' : n === 1 ? 'Ends tomorrow' : `Ends in ${n} days`}</div>`;
  };

  // The poster/banner is the star of a campaign card (the offer is printed on
  // it) and zooms to full size on hover. A written tnc_summary shows when there
  // is one; otherwise the bank's own listing line (`desc`). Deal cards carry the
  // bank's own offer text as their summary. old_summary is what merge_campaign.py
  // leaves when the bank replaced the poster or T&C and no new summary exists yet.
  const cardHTML = p => {
    const deal = feedOf.get(p).kind === 'deal';
    const nu = isNew(p);
    const cat = [p.category, p.subcategory].filter(Boolean).join(' · ');
    const tncBtn = p.tnc_link && p.tnc_link !== p.link
      ? `<a class="cta ghost" href="${esc(p.tnc_link)}" target="_blank" rel="noopener">📄 Official T&amp;C</a>` : '';
    return `
    <article class="promo${deal ? ' deal' : ''}${nu ? ' is-new' : ''}${isExpired(p) ? ' is-expired' : ''}">
      ${nu ? '<span class="new-badge">🆕 NEW</span>' : ''}
      <div class="thumb">${p.image ? `<img src="${esc(p.image)}" alt="" loading="lazy" onerror="this.parentNode.textContent='No image'">` : 'No image'}</div>
      <div class="body">
        <div class="meta-row"><span class="bank-tag"><span class="bank-dot" data-bank="${esc(bankOf(p))}"></span>${esc(bankLabel(bankOf(p)))}</span>${cat ? `<span class="cat">${esc(cat)}</span>` : ''}</div>
        <h3>${esc(p.title)}</h3>
        ${p.period ? `<div class="period">🗓 Valid: ${esc(p.period)}</div>` : ''}
        ${endNote(p)}
        ${p.tnc_summary ? `<div class="tnc">${esc(p.tnc_summary)}</div>`
          : p.old_summary ? `<div class="tnc outdated"><b>⚠ The bank has changed this promo since this was written. Check the poster.</b>${esc(p.old_summary)}</div>` : p.desc ? `<div class="desc">${esc(p.desc)}</div>` : ''}
        ${p.first_seen ? `<div class="seen${nu ? ' new' : ''}">${nu ? '🆕 Added today' : '👁 Listed since'} ${fmtDate(p.first_seen)}</div>` : ''}
        <div class="cta-row">
          ${p.link ? `<a class="cta" href="${esc(p.link)}" target="_blank" rel="noopener">${deal ? 'View deal' : 'View promotion'} ➔</a>` : ''}
          ${tncBtn}
        </div>
      </div>
    </article>`;
  };

  // Free-text search over what a card shows. Every term must match somewhere, so
  // "lazada rm25" narrows rather than widens. It composes with the bank and
  // category chips, whose counts follow it.
  let query = '';
  const hay = new Map(list.map(p => [p, [p.title, p.category, p.subcategory, p.period, p.tnc_summary, p.desc,
    bankNames[bankOf(p)], bankLabel(bankOf(p))].filter(Boolean).join(' ').toLowerCase()]));
  const matches = p => query.split(/\s+/).filter(Boolean).every(t => hay.get(p).includes(t));

  let view = 'campaign';
  let bank = 'All';
  let active = 'All';
  let showExpired = false;
  const DEAL_PAGE = 60;
  let dealLimit = DEAL_PAGE;

  // The shell (incl. the search box) renders once and only the results beneath it
  // re-render, so typing never loses focus or the caret.
  root.innerHTML = `
    <div class="disclaimer">⚠ Campaign terms mostly live in each bank's PDF — tap/hover a banner for the full picture, or use 📄 Official T&amp;C. Campaign summaries are AI-generated from the poster and T&amp;C; merchant-deal text is the bank's own. <b>Always verify on the bank's page.</b></div>
    ${failed.length ? `<div class="disclaimer">Couldn't load ${failed.map(f => `<code>${esc(f)}</code>`).join(', ')} — those promos are missing below.</div>` : ''}
    ${deals.length ? `<div class="seg" role="tablist" aria-label="Promotion type">
      <button class="seg-btn on" data-view="campaign" role="tab">🎟️ Campaigns <span class="fn">${campaigns.filter(p => !isExpired(p)).length}</span></button>
      <button class="seg-btn" data-view="deal" role="tab">🏷️ Merchant deals <span class="fn">${deals.filter(p => !isExpired(p)).length}</span></button>
    </div>` : ''}
    <div class="promo-search"><input type="search" id="promo-q" placeholder="Search promotions — bank, merchant, card, offer, RM amount…" aria-label="Search promotions" autocomplete="off" spellcheck="false"></div>
    <div id="promo-results"></div>`;
  const results = root.querySelector('#promo-results');
  const qEl = root.querySelector('#promo-q');

  function render() {
    const all = view === 'deal' ? deals : campaigns;
    const pool = showExpired ? all : all.filter(p => !isExpired(p));
    const hits = pool.filter(matches);
    const banks = bankOrder.filter(b => all.some(p => bankOf(p) === b));
    if (bank !== 'All' && !banks.includes(bank)) bank = 'All';
    // Everything the chosen bank has in this view, for its Type chips and the
    // expired toggle (not every bank's promos).
    const scope = bank === 'All' ? all : all.filter(p => bankOf(p) === bank);
    const expiredCount = scope.filter(isExpired).length;
    const inBank = bank === 'All' ? hits : hits.filter(p => bankOf(p) === bank);
    const cats = ['All', ...[...new Set(scope.map(p => p.category).filter(Boolean))].sort()];
    if (!cats.includes(active)) active = 'All';
    const filtered = active === 'All' ? inBank : inBank.filter(p => p.category === active);
    // The footer's "n/total shown" is out of what matches every active filter
    // (bank, type, search); so is its "expired hidden" note.
    const hiddenExpired = showExpired ? 0 : scope.filter(p => isExpired(p) && matches(p)
      && (active === 'All' || p.category === active)).length;
    // live before expired, then new first, then by first_seen desc
    filtered.sort((a, b) => (isExpired(a) - isExpired(b)) || (isNew(b) - isNew(a)) || String(b.first_seen || '').localeCompare(String(a.first_seen || '')));
    const shown = view === 'deal' ? filtered.slice(0, dealLimit) : filtered;

    const chip = (attr, val, label, n, newN, on) =>
      `<button class="fchip${on ? ' on' : ''}" ${attr}="${esc(val)}">${label} <span class="fn">${n}</span>${newN ? `<span class="fnew">${newN}</span>` : ''}</button>`;
    const bankChips = bankOrder.length > 1 ? `<div class="fchips" role="tablist" aria-label="Filter by bank"><span class="frow-label">Bank</span>${
      ['All', ...banks].map(b => {
        const inB = b === 'All' ? hits : hits.filter(p => bankOf(p) === b);
        return chip('data-bank', b, b === 'All' ? 'All banks' : `<span class="bank-dot" data-bank="${esc(b)}"></span>${esc(bankLabel(b))}`,
          inB.length, inB.filter(isNew).length, b === bank);
      }).join('')}</div>` : '';
    const expiredToggle = expiredCount
      ? `<button class="fchip toggle${showExpired ? ' on' : ''}" id="promo-expired" aria-pressed="${showExpired}">⌛ ${showExpired ? 'Hide' : 'Show'} expired <span class="fn">${expiredCount}</span></button>`
      : '';
    const catChips = cats.map(c => {
      const inCat = c === 'All' ? inBank : inBank.filter(p => p.category === c);
      return chip('data-cat', c, esc(c), inCat.length, inCat.filter(isNew).length, c === active);
    }).join('');
    const newN = filtered.filter(isNew).length;
    const empty = query
      ? `No promotions match “${esc(query)}”${active !== 'All' ? ` in ${esc(active)}` : ''}.`
      : 'No promotions in this category.';
    const srcFeeds = feeds.filter(f => f.kind === view && (bank === 'All' || f.bank === bank));
    results.innerHTML = `
      ${newN ? `<div class="banner new-banner"><span class="b-ico">🆕</span><div><div class="b-title">${newN} new ${view === 'deal' ? 'deal' : 'promotion'}${newN > 1 ? 's' : ''}</div><div class="b-detail">First detected on the bank's page in its latest refresh. Marked 🆕 below.</div></div></div>` : ''}
      ${bankChips}
      <div class="fchips" role="tablist" aria-label="Filter by category">${bankOrder.length > 1 ? '<span class="frow-label">Type</span>' : ''}${catChips}${expiredToggle}</div>
      <div class="promo-grid">${shown.map(cardHTML).join('') || `<div class="emptybox">${empty}</div>`}</div>
      ${shown.length < filtered.length ? `<div class="more-row"><button class="cta ghost" id="promo-more">Show more (${filtered.length - shown.length} left)</button></div>` : ''}
      <div class="freshline"><span>Sources:</span>${srcFeeds.map(f =>
        `<span><a href="${esc(f.meta.source || '#')}" target="_blank" rel="noopener">${esc(f.bankName)}</a> · updated <b>${esc((f.meta.generated_at || '').slice(0, 10))}</b></span>`).join('<span>·</span>')}
        <span>· ${shown.length}/${filtered.length} shown${!showExpired && hiddenExpired ? ` (${hiddenExpired} expired hidden)` : ''}</span></div>`;
    results.querySelectorAll('.fchip[data-bank]').forEach(b => b.addEventListener('click', () => { bank = b.dataset.bank; dealLimit = DEAL_PAGE; render(); }));
    results.querySelectorAll('.fchip[data-cat]').forEach(b => b.addEventListener('click', () => { active = b.dataset.cat; dealLimit = DEAL_PAGE; render(); }));
    const toggle = results.querySelector('#promo-expired');
    if (toggle) toggle.addEventListener('click', () => { showExpired = !showExpired; render(); });
    const more = results.querySelector('#promo-more');
    if (more) more.addEventListener('click', () => { dealLimit += DEAL_PAGE * 2; render(); });
    wireImageZoom(results);
  }
  root.querySelectorAll('.seg-btn').forEach(b => b.addEventListener('click', () => {
    view = b.dataset.view;
    active = 'All';
    dealLimit = DEAL_PAGE;
    root.querySelectorAll('.seg-btn').forEach(x => x.classList.toggle('on', x === b));
    render();
  }));
  qEl.addEventListener('input', () => { query = qEl.value.trim().toLowerCase(); dealLimit = DEAL_PAGE; render(); });
  render();

  // ── 🛠️ Console: export a bundle for AI enrichment, then import the reply ──
  // Static site, no backend: this is a fully client-side, in-browser workflow.
  // "Enrich by AI" for THIS site means VISION, not link-following: every promo's
  // `image` is the bank's own full campaign poster (not the small listing
  // thumbnail) with the offer, minimum spend, and campaign period printed
  // directly on it as a designed graphic — reading that image is far more
  // reliable than trying to fetch/parse the linked PDF, and works with any
  // vision-capable chat AI (no browsing needed, just an attached/pasted image).
  // tnc_link is still included as the authoritative legal document to verify
  // against — the poster is marketing copy, not the binding terms. The import
  // step re-implements tools/merge_campaign.py's merge rule in JS (fill
  // tnc_summary/period only where the upload provides them) to preview what
  // will change; Publish then sends the summaries to the promo-sync Worker,
  // which re-reads the live feed and commits it. The download remains as the
  // no-Worker fallback.
  function renderConsole() {
    const missing = campaigns.filter(p => !p.tnc_summary);

    // `posterNames` maps id -> the image filename saved next to the JSON, so the
    // AI can tie each attached picture to the id it must key its reply by. Empty
    // for the clipboard path, which can only hand over URLs.
    function bundleFor(posterNames) {
      const withFiles = posterNames && posterNames.size;
      return {
        instructions:
          "For each item below, view its campaign poster (the offer, minimum spend/criteria, and "
          + "campaign period are printed on it) and summarise it in <=60 words. "
          + (withFiles
            ? "The posters are attached as image files — match each one to its promo by `poster_file`. "
            : "Each promo's poster is at its `image` URL. ")
          + "Use tnc_link only to double-check anything unclear on the poster. "
          + "Reply with STRICT JSON only — an object mapping id -> "
          + '{"period":"<campaign period as printed, or \'\'>","end_date":"<last day the offer can be used, YYYY-MM-DD, or \'\'>","tnc_summary":"<your summary>"}. '
          + "For recurring windows (e.g. a monthly sale) end_date is the last day of the final window. "
          + "Do not invent details not visible on the poster or linked document.",
        promos: missing.map(p => {
          const item = { id: p.id, title: p.title, image: p.image, tnc_link: p.tnc_link || p.link };
          if (posterNames && posterNames.has(p.id)) item.poster_file = posterNames.get(p.id);
          return item;
        }),
      };
    }

    consoleRoot.innerHTML = `
      <div class="card-block">
        <h3>1 · Export for AI enrichment</h3>
        <p class="muted">${missing.length} of ${campaigns.length} campaigns have no summary yet. Download <code>card-promos-ai-bundle.json</code> plus each promo's poster as an image file, ready to attach to a chat.</p>
        <div class="console-actions">
          <button id="btn-dl-bundle" class="cta"${missing.length ? '' : ' disabled'}>📥 Download AI bundle (.json + ${missing.length} poster${missing.length === 1 ? '' : 's'})</button>
          <button id="btn-copy-prompt" class="cta ghost"${missing.length ? '' : ' disabled'}>📋 Copy prompt to clipboard</button>
        </div>
        <p class="muted small">${missing.length ? 'Saves the JSON and one .jpg per promo — attach them all to a vision-capable AI (e.g. Claude, ChatGPT) and ask for the JSON reply described in the instructions. Reading the poster is far more reliable than the linked PDF. Your browser may ask once to allow multiple downloads; the clipboard button is the URLs-only fallback.' : 'Every promo already has a summary — nothing to export.'}</p>
        <p id="copy-status" class="muted small" hidden></p>
      </div>
      <div class="card-block">
        <h3>2 · Import AI summaries</h3>
        <p class="muted">Paste the JSON the AI replied with — a map of <code>id → {tnc_summary, period}</code> — or upload it as a file.</p>
        <textarea id="console-paste" rows="6" spellcheck="false"
          placeholder='{&quot;0f12f47b3d&quot;: {&quot;period&quot;: &quot;8 September - 27 December 2026&quot;, &quot;tnc_summary&quot;: &quot;RM50 off with minimum spend RM500…&quot;}}'></textarea>
        <input type="file" id="console-upload" accept=".json,application/json" />
        <div id="console-preview"></div>
      </div>
      <div class="card-block" id="console-publish" hidden>
        <h3>3 · Publish</h3>
        <div class="console-actions">
          <button id="btn-publish" class="cta">🚀 Publish to the live site</button>
          <button id="btn-dl-merged" class="cta ghost">⬇ Download merged feed(s)</button>
        </div>
        <p id="publish-status" class="muted small" hidden></p>
        <p class="muted small">Publish sends just the summaries to your <code>promo-sync</code> Worker, which commits
          each bank's feed in <code>data/promos/</code> for you — the site redeploys on its own. It re-reads the live
          files first, so publishing from a tab you left open yesterday can't overwrite promos the daily scrape has added since.
          The download is the offline fallback: drop the file(s) into <code>data/promos/</code> and commit by hand.</p>
      </div>`;

    const dlBundleBtn = document.getElementById('btn-dl-bundle');
    const copyBtn = document.getElementById('btn-copy-prompt');
    const copyStatus = document.getElementById('copy-status');
    const say = (msg, kind) => {
      copyStatus.hidden = false;
      copyStatus.textContent = msg;
      copyStatus.style.color = kind === 'err' ? 'var(--red)' : kind === 'ok' ? 'var(--green)' : '';
    };
    const EXT_BY_TYPE = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

    if (missing.length) {
      // The posters come through the Worker's /poster route, not straight from the
      // bank: its image server sends no Access-Control-Allow-Origin, so a direct
      // fetch() here is blocked and the page can only ever <img> them. Each poster
      // is saved as its own .jpg rather than zipped, because a chat AI reads
      // attached images and is hit-and-miss with archives.
      dlBundleBtn.addEventListener('click', async () => {
        const base = ((window.DASH_CONFIG && window.DASH_CONFIG.promoSyncApi) || '').replace(/\/+$/, '');
        if (!base) {
          downloadJSON(bundleFor(null), 'card-promos-ai-bundle.json');
          say("Saved the JSON alone — posters need the promo-sync Worker's /poster route, because the "
            + "bank's image server refuses direct browser reads. Deploy worker/promo-sync, then run "
            + "localStorage.setItem('promo_sync_api','https://promo-sync.<you>.workers.dev') and reload.", 'err');
          return;
        }
        dlBundleBtn.disabled = true;
        const names = new Map();
        const failed = [];
        try {
          for (let i = 0; i < missing.length; i++) {
            const p = missing[i];
            say(`Fetching posters… ${i + 1}/${missing.length}`);
            try {
              if (!p.image) throw new Error('no poster image in the feed');
              const res = await fetch(base + '/poster?url=' + encodeURIComponent(p.image));
              if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                throw new Error(body.error || `HTTP ${res.status}`);
              }
              const blob = await res.blob();
              const urlExt = (String(p.image).match(/\.(jpe?g|png|webp|gif)(?:$|[?#])/i) || [, 'jpg'])[1];
              const ext = (EXT_BY_TYPE[blob.type] || urlExt).toLowerCase().replace('jpeg', 'jpg');
              // Numbered so the files sort in the JSON's order; id kept so a reply
              // can always be traced back to a promo.
              const name = `${String(i + 1).padStart(2, '0')}-${slugify(p.title)}-${p.id}.${ext}`;
              saveBlob(blob, name);
              names.set(p.id, name);
              // Saves fired back-to-back are dropped by some browsers.
              await new Promise(r => setTimeout(r, 150));
            } catch (err) {
              failed.push(`${p.id} (${err.message})`);
            }
          }
          downloadJSON(bundleFor(names), 'card-promos-ai-bundle.json');
          if (!names.size) {
            say(`Saved the JSON, but no poster could be fetched — ${failed[0]}. Check the Worker URL, `
              + 'that it has the /poster route deployed, and that this origin is in ALLOWED_ORIGINS.', 'err');
          } else if (failed.length) {
            say(`✅ Saved the JSON + ${names.size} poster(s). ${failed.length} failed: ${failed.join(', ')} `
              + '— for those, give the AI the image URL from the JSON instead.', '');
          } else {
            say(`✅ Saved card-promos-ai-bundle.json + ${names.size} poster(s) to your downloads. `
              + 'Attach the images and the JSON to your AI together.', 'ok');
          }
        } finally {
          dlBundleBtn.disabled = false;
        }
      });
      copyBtn.addEventListener('click', async () => {
        const bundle = bundleFor(null);
        const text = bundle.instructions + '\n\n' + JSON.stringify(bundle.promos, null, 2);
        try {
          await navigator.clipboard.writeText(text);
          say('✅ Copied to clipboard — this path hands over poster URLs, not the images themselves.', 'ok');
        } catch {
          say('⚠ Clipboard blocked by the browser — use Download instead.', 'err');
        }
      });
    }

    let mergedResult = null;      // the whole feed, for the download fallback
    let uploadedMap = null;       // just the summaries, for the Publish call
    const previewEl = document.getElementById('console-preview');
    const publishBlock = document.getElementById('console-publish');
    const dlMergedBtn = document.getElementById('btn-dl-merged');
    const publishBtn = document.getElementById('btn-publish');
    const publishStatus = document.getElementById('publish-status');

    // One ingest path for both the paste box and the file picker.
    function ingest(text, { quiet = false } = {}) {
      if (!text.trim()) {
        previewEl.innerHTML = '';
        publishBlock.hidden = true;
        mergedResult = uploadedMap = null;
        return;
      }
      let map;
      try {
        map = JSON.parse(text);
      } catch (err) {
        // While someone is still typing/pasting, half-written JSON isn't an
        // error worth shouting about — only the file picker reports it.
        if (!quiet) previewEl.innerHTML = `<div class="errbox">Couldn't read that as JSON: ${esc(err.message)}</div>`;
        publishBlock.hidden = true;
        mergedResult = uploadedMap = null;
        return;
      }
      if (!map || typeof map !== 'object' || Array.isArray(map)) {
        if (!quiet) previewEl.innerHTML = `<div class="errbox">Expected an object mapping id → {period, tnc_summary}.</div>`;
        publishBlock.hidden = true;
        return;
      }
      const ids = Object.keys(map);
      // The merged copy of each campaign feed the reply touches, for the download.
      const merged = new Map();
      feeds.filter(f => f.kind === 'campaign').forEach(f => {
        const promos = f.doc.promotions || [];
        if (!promos.some(p => map[p.id])) return;
        merged.set(f, promos.map(p => {
          const upd = map[p.id];
          if (!upd) return p;
          const end = /^\d{4}-\d{2}-\d{2}$/.test(upd.end_date || '') ? upd.end_date : (upd.period && upd.period !== p.period ? '' : p.end_date);
          return { ...p, tnc_summary: upd.tnc_summary || p.tnc_summary, period: upd.period || p.period, end_date: end || '' };
        }));
      });
      const matched = ids.filter(id => campaigns.some(p => p.id === id)).length;
      previewEl.innerHTML =
        `<div class="disclaimer" style="background:var(--green-bg);color:var(--green)">✅ Matched ${matched} of ${ids.length} id(s) in this feed.</div>` +
        `<div class="table-scroll"><table class="data-table"><thead><tr><th class="l">ID</th><th class="l">Title</th><th class="l">New summary</th></tr></thead><tbody>` +
        ids.map(id => {
          const p = campaigns.find(x => x.id === id);
          return `<tr><td class="l">${esc(id)}</td><td class="l">${esc(p ? p.title : '(unknown id)')}</td><td class="l">${esc((map[id] && map[id].tnc_summary || '').slice(0, 80))}</td></tr>`;
        }).join('') + `</tbody></table></div>`;
      mergedResult = merged;
      uploadedMap = map;
      publishBlock.hidden = false;
      publishStatus.hidden = true;
    }

    const pasteEl = document.getElementById('console-paste');
    pasteEl.addEventListener('input', () => ingest(pasteEl.value, { quiet: true }));
    // A finished paste deserves a real error if it's malformed.
    pasteEl.addEventListener('blur', () => ingest(pasteEl.value));
    document.getElementById('console-upload').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const text = await file.text();
      pasteEl.value = text;
      ingest(text);
    });

    // One file per bank feed the reply touched, named as it sits in data/promos/.
    dlMergedBtn.addEventListener('click', () => {
      if (!mergedResult) return;
      mergedResult.forEach((promotions, f) => downloadJSON({
        meta: { ...f.meta, generated_at: new Date().toISOString() },
        promotions,
      }, f.file.split('/').pop()));
    });

    // ── Publish: hand the summaries to the promo-sync Worker, which holds the
    // GitHub token and does the commit. The browser never sees that token; it
    // only holds the sync key, which is useless for anything but this one file.
    publishBtn.addEventListener('click', async () => {
      if (!uploadedMap) return;
      const base = ((window.DASH_CONFIG && window.DASH_CONFIG.promoSyncApi) || '').replace(/\/+$/, '');
      const say = (msg, kind) => {
        publishStatus.hidden = false;
        publishStatus.textContent = msg;
        publishStatus.style.color = kind === 'err' ? 'var(--red)' : kind === 'ok' ? 'var(--green)' : '';
      };
      if (!base) {
        say('No sync endpoint configured. Deploy worker/promo-sync, then run: '
          + "localStorage.setItem('promo_sync_api','https://promo-sync.<you>.workers.dev') and reload. "
          + 'Until then, use the download button.', 'err');
        return;
      }
      let key = localStorage.getItem('promo_sync_key');
      if (!key) {
        key = window.prompt('Sync key for promo-sync (stored in this browser for next time):');
        if (!key) return;
        localStorage.setItem('promo_sync_key', key);
      }
      publishBtn.disabled = true;
      say('Publishing…');
      try {
        const res = await fetch(base + '/publish', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Sync-Key': key },
          body: JSON.stringify({ summaries: uploadedMap }),
        });
        const out = await res.json().catch(() => ({}));
        if (res.status === 401) {
          // A wrong key shouldn't be sticky — clear it so the next click re-asks.
          localStorage.removeItem('promo_sync_key');
          say('Sync key rejected. Click Publish again to re-enter it.', 'err');
        } else if (!res.ok) {
          say('Publish failed: ' + (out.error || res.status), 'err');
        } else if (!out.committed) {
          say(out.message || 'Nothing to write — those promos already have summaries.', '');
        } else {
          say(`✅ Published ${out.applied.length} summary/ies — committed. The site rebuilds in a minute or two.`
            + (out.unknown && out.unknown.length ? ` (${out.unknown.length} unknown id(s) ignored.)` : ''), 'ok');
        }
      } catch (err) {
        say('Publish failed: ' + err.message + ' — check the Worker URL and that this origin is in ALLOWED_ORIGINS.', 'err');
      } finally {
        publishBtn.disabled = false;
      }
    });
  }

  // Sub-tab toggle between the promo grid and the Console (wired once; this
  // module only initialises the first time the Campaign tab is opened).
  function showSub(sub) {
    root.hidden = sub !== 'promos';
    consoleRoot.hidden = sub !== 'console';
    document.getElementById('csub-promos').classList.toggle('active', sub === 'promos');
    document.getElementById('csub-console').classList.toggle('active', sub === 'console');
    // A hidden thumb never fires mouseleave, so the zoom overlay can be left
    // showing a now-hidden image behind the Console panel — clear it explicitly.
    const overlay = document.getElementById('img-zoom-overlay');
    if (overlay) overlay.classList.remove('show');
    if (sub === 'console') renderConsole();
  }
  document.getElementById('csub-promos').addEventListener('click', () => showSub('promos'));
  document.getElementById('csub-console').addEventListener('click', () => showSub('console'));
};

// ════════════════════════════════ TAB 4 · AIR QUALITY ═════════════════════
/* Malaysia's Air Pollutant Index from DOE's APIMS, via data/apims.json (the
 * upstream API only answers CORS for DOE's own site, so it can't be called from
 * here — see tools/fetch_apims.py). Band colours are APIMS's own, so a reading
 * looks the same here as on the official map. */
const AQ_BANDS = [
  { max: 50, name: 'Good', cls: 'good' },
  { max: 100, name: 'Moderate', cls: 'moderate' },
  { max: 200, name: 'Unhealthy', cls: 'unhealthy' },
  { max: 300, name: 'Very Unhealthy', cls: 'very-unhealthy' },
  { max: Infinity, name: 'Hazardous', cls: 'hazardous' },
];
const AQ_NA = { name: 'N/A', cls: 'na' };
const aqBand = api => api == null ? AQ_NA : AQ_BANDS.find(b => api <= b.max);
// General guidance per band — a plain-language summary of the public DOE/MOH
// advice, not medical advice.
const AQ_ADVICE = {
  Good: 'Air quality is fine for everyone.',
  Moderate: 'Acceptable for most. Unusually sensitive people may want to ease off long, strenuous outdoor exercise.',
  Unhealthy: 'Cut down prolonged or strenuous outdoor activity — especially children, older adults and anyone with heart or lung conditions.',
  'Very Unhealthy': 'Avoid outdoor activity and keep windows closed. Sensitive groups should stay indoors.',
  Hazardous: 'Stay indoors and follow official instructions.',
  'N/A': 'This station has no current reading.',
};
const mytTime = (iso, withDay) => new Date(iso).toLocaleString('en-GB', {
  timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit', hour12: false,
  ...(withDay ? { weekday: 'short', day: 'numeric', month: 'short' } : {}) });
function agoMin(iso) {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  if (!Number.isFinite(m)) return 'unknown';
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
}

MODS.air = function initAir() {
  const body = document.getElementById('air-body');
  const sel = document.getElementById('air-station');
  const KEY = 'air_station';
  const DEFAULT_STATION = 'CA15W';          // Batu Muda, Kuala Lumpur
  const STALE_MIN = 3 * 60;                 // newest reading this old = refresh is behind
  let data = null, byId = {}, stateFilter = '', sort = { key: 'api', dir: -1 }, via = '';
  let fc = null;                            // data/aq_forecast.json (MyCMAQ), optional
  let mine = (() => { try { return localStorage.getItem(KEY); } catch { return null; } })() || DEFAULT_STATION;

  const chip = api => `<span class="aqi-chip aqi-${aqBand(api).cls}">${api == null ? '—' : api}</span>`;
  const valueAt = (s, hoursBack) => {
    if (!s.at) return null;
    const t = new Date(s.at).getTime() - hoursBack * 36e5;
    const h = (s.history || []).find(x => new Date(x.t).getTime() === t);
    return h ? h.api : null;
  };
  const delta = s => {
    const then = valueAt(s, 3);
    if (s.api == null || then == null) return '<span class="muted">—</span>';
    const d = s.api - then;
    if (d === 0) return '<span class="muted">±0</span>';
    // A rising index is worse air, so up is red.
    return `<span class="${d > 0 ? 'aq-worse' : 'aq-better'}">${d > 0 ? '▲' : '▼'} ${Math.abs(d)}</span>`;
  };
  const peak = s => {
    const v = (s.history || []).map(h => h.api).filter(v => v != null);
    return v.length ? Math.max(...v) : null;
  };
  // A station whose last reading is 3h+ behind the newest one anywhere.
  const lagging = x => x.at && data.meta.readings_as_of
    && (new Date(data.meta.readings_as_of) - new Date(x.at)) >= 3 * 36e5;

  // 24h hourly bars, each coloured by its own band, with the band edges drawn
  // in so "how close to Unhealthy" reads at a glance.
  function bars(hist) {
    const pts = (hist || []).slice(-25);
    if (!pts.length) return '<p class="muted">No 24-hour history for this station.</p>';
    const W = 860, H = 190, padL = 34, padR = 8, padT = 10, padB = 22;
    const vals = pts.map(p => p.api).filter(v => v != null);
    const top = Math.max(110, Math.ceil(Math.max(0, ...vals) * 1.12 / 10) * 10);
    const y = v => padT + (1 - v / top) * (H - padT - padB);
    const slot = (W - padL - padR) / pts.length, bw = Math.max(3, slot * 0.72);
    const grid = [50, 100, 200, 300].filter(v => v < top).map(v =>
      `<line x1="${padL}" x2="${W - padR}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="aq-edge"/>
       <text x="${padL - 5}" y="${(y(v) + 3).toFixed(1)}" text-anchor="end" class="aq-axis">${v}</text>`).join('');
    const rects = pts.map((p, i) => {
      const x = padL + i * slot + (slot - bw) / 2;
      const lbl = `${mytTime(p.t, true)} — ${p.api == null ? 'no reading' : `API ${p.api} (${aqBand(p.api).name})`}`;
      if (p.api == null) {
        return `<rect x="${x.toFixed(1)}" y="${(H - padB - 2).toFixed(1)}" width="${bw.toFixed(1)}" height="2" class="aqi-fill-na"><title>${esc(lbl)}</title></rect>`;
      }
      const yy = y(p.api);
      return `<rect x="${x.toFixed(1)}" y="${yy.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, H - padB - yy).toFixed(1)}" rx="2" class="aqi-fill-${aqBand(p.api).cls}"><title>${esc(lbl)}</title></rect>`;
    }).join('');
    // Every 3rd hour labelled, always including the newest.
    let xl = '';
    pts.forEach((p, i) => {
      if ((pts.length - 1 - i) % 3) return;
      xl += `<text x="${(padL + i * slot + slot / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" class="aq-axis">${mytTime(p.t)}</text>`;
    });
    return `<svg class="aq-bars" viewBox="0 0 ${W} ${H}" role="img" aria-label="Air Pollutant Index, last 24 hours">${grid}${rects}${xl}</svg>`;
  }

  function spark(hist) {
    const v = (hist || []).slice(-24).map(h => h.api);
    const ok = v.filter(x => x != null);
    if (ok.length < 2) return '';
    const W = 84, H = 22, lo = Math.min(...ok), hi = Math.max(...ok), rng = (hi - lo) || 1;
    let pen = false;
    const d = v.map((x, i) => {
      if (x == null) { pen = false; return ''; }
      const c = `${pen ? 'L' : 'M'}${(i / (v.length - 1) * (W - 2) + 1).toFixed(1)},${(H - 2 - (x - lo) / rng * (H - 4)).toFixed(1)}`;
      pen = true; return c;
    }).join('');
    return `<svg class="aq-spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true"><path d="${d}"/></svg>`;
  }

  // The station's forecast days from today (MYT) on; [] when there's no
  // forecast for it or the feed has aged past its last day.
  const fcDays = id => {
    const today = new Date(Date.now() + 8 * 36e5).toISOString().slice(0, 10);
    return ((fc && fc.stations && fc.stations[id] && fc.stations[id].days) || []).filter(d => d.date >= today);
  };
  const fcDay = (date, short) => {
    const today = new Date(Date.now() + 8 * 36e5).toISOString().slice(0, 10);
    if (!short && date === today) return 'Today';
    return new Date(`${date}T12:00:00+08:00`).toLocaleDateString('en-GB', {
      timeZone: 'Asia/Kuala_Lumpur', weekday: 'short', ...(short ? {} : { day: 'numeric', month: 'short' }) });
  };
  const fcTip = d => `${d.date} — forecast API ${d.api} (${aqBand(d.api).name}), mainly ${d.pollutant}. `
    + `PM2.5 ~${d.pm25 ?? '—'} µg/m³ (day mean) · PM10 ~${d.pm10 ?? '—'} µg/m³ · O3 peak ~${d.o3 ?? '—'} ppb`
    + (d.hours < 24 ? ` · from ${d.hours}h of forecast` : '');

  function outlook(id) {
    const days = fcDays(id);
    if (!days.length) return '';
    const m = fc.meta || {};
    return `
        <h3 class="aq-sub">Next ${days.length} days <span class="muted">— MyCMAQ model forecast</span></h3>
        <div class="aq-fc">${days.map(d => `<div class="aq-fc-day" title="${esc(fcTip(d))}">
            <span class="wx-when">${esc(fcDay(d.date))}</span>
            <span class="aq-fc-num aqi-${aqBand(d.api).cls}">${d.api}</span>
            <span class="aq-fc-cat">${esc(aqBand(d.api).name)}</span>
            <span class="muted">${esc(d.pollutant)}</span></div>`).join('')}</div>
        <p class="muted small">Forecast run ${m.run_init ? esc(mytTime(m.run_init, true)) + ' MYT' : '—'} by
          <a href="${esc(m.source_url)}" target="_blank" rel="noopener">MET Malaysia MyCMAQ</a>, read off its 9 km maps at this
          station — a model estimate in coarse bands, not a DOE reading. Day value: PM2.5/PM10 daily mean, O3 hourly peak.</p>`;
  }
  const outlookChips = id => {
    const days = fcDays(id).slice(0, 5);
    return days.length ? `<span class="aq-fc-mini">${days.map(d =>
      `<span class="aqi-${aqBand(d.api).cls}" title="${esc(fcTip(d))}">${d.api}</span>`).join('')}</span>` : '<span class="muted">—</span>';
  };

  function fillPicker() {
    const groups = {};
    data.stations.forEach(s => (groups[s.state] = groups[s.state] || []).push(s));
    if (!byId[mine]) mine = byId[DEFAULT_STATION] ? DEFAULT_STATION : data.stations[0].id;
    sel.innerHTML = Object.keys(groups).sort().map(st =>
      `<optgroup label="${esc(st)}">${groups[st].map(s =>
        `<option value="${esc(s.id)}"${s.id === mine ? ' selected' : ''}>${esc(s.location)}</option>`).join('')}</optgroup>`).join('');
  }
  function choose(id, scroll) {
    if (!byId[id]) return;
    mine = id; sel.value = id;
    try { localStorage.setItem(KEY, id); } catch { /* private mode: just not remembered */ }
    render();
    if (scroll) document.getElementById('panel-air').scrollIntoView({ behavior: 'smooth' });
  }
  sel.addEventListener('change', () => choose(sel.value));

  function render() {
    const m = data.meta || {};
    const all = data.stations;
    const s = byId[mine];
    const b = aqBand(s.api);
    // Updates rest 00:00-06:00 MYT (worker/apims-proxy), so overnight
    // the 11 PM readings are expected to age; only flag them past that.
    const mytHour = new Date(Date.now() + 8 * 36e5).getUTCHours();
    const resting = mytHour < 6;
    const allowMin = STALE_MIN + (resting ? (mytHour + 1) * 60 : 0);
    const stale = !m.readings_as_of || (Date.now() - new Date(m.readings_as_of)) / 60000 > allowMin;

    // Nationwide distribution, worst → cleanest.
    const live = all.filter(x => x.api != null);
    const counts = AQ_BANDS.map(bd => ({ ...bd, n: live.filter(x => aqBand(x.api) === bd).length }));
    const na = all.length - live.length;
    const ranked = [...live].sort((a, c) => c.api - a.api);
    const li = x => `<li><button type="button" class="linkish aq-pick" data-id="${esc(x.id)}">${esc(x.location)}</button>
      <span class="muted">${esc(x.state)}</span> ${chip(x.api)}</li>`;

    const states = [...new Set(all.map(x => x.state))].sort();
    const rows = all.filter(x => !stateFilter || x.state === stateFilter).sort((a, c) => {
      if (sort.key === 'api') return ((a.api ?? -1) - (c.api ?? -1)) * sort.dir;
      return String(a[sort.key]).localeCompare(String(c[sort.key])) * sort.dir;
    });
    const th = (k, label, cls = 'l') =>
      `<th class="${cls} aq-sort" data-k="${k}" aria-sort="${sort.key === k ? (sort.dir < 0 ? 'descending' : 'ascending') : 'none'}">${label}${sort.key === k ? (sort.dir < 0 ? ' ↓' : ' ↑') : ''}</th>`;
    const hasFc = all.some(x => fcDays(x.id).length);
    const behind = x => lagging(x) ?` <span class="chip warn" title="Last reading ${esc(mytTime(x.at, true))}">behind</span>` : '';

    body.innerHTML = `
      ${stale ? `<p class="status">⚠ The newest readings are ${m.readings_as_of ? esc(agoMin(m.readings_as_of)) : 'of unknown age'}. APIMS may not have published recently, or the live feed is down and this is the site's older snapshot — check <a href="${esc(m.source_url)}" target="_blank" rel="noopener">APIMS</a> for the current value.</p>` : ''}
      <div class="freshline">
        <span>Readings as of <b>${m.readings_as_of ? esc(mytTime(m.readings_as_of, true)) + ' MYT' : '—'}</b>
          (${m.readings_as_of ? esc(agoMin(m.readings_as_of)) : 'unknown'})</span>
        <span>· <b>${live.length}/${all.length}</b> stations reporting</span>
        ${resting ? '<span>· <b>🌙 overnight pause</b> — updates resume at 6 AM</span>' : ''}
        <span>· ${via === 'live'
          ? `<b>live</b>, fetched from APIMS ${m.generated_at ? esc(agoMin(m.generated_at)) : ''}`
          : `site snapshot from ${m.generated_at ? esc(agoMin(m.generated_at)) : '—'} <span title="The live feed (apims-proxy Worker) couldn't be reached or was older">(live feed unavailable)</span>`}</span>
      </div>

      <div class="card-block aq-hero">
        <div class="aq-hero-top">
          <div class="aq-big aqi-${b.cls}">
            <span class="aq-num">${s.api == null ? '—' : s.api}</span>
            <span class="aq-cat">${esc(b.name)}</span>
          </div>
          <div class="aq-hero-info">
            <h3>${esc(s.location)} <span class="muted">· ${esc(s.state)}</span></h3>
            <p class="aq-advice">${esc(AQ_ADVICE[b.name])}</p>
            <div class="aq-facts">
              <span><span class="muted">Reading at</span> <b>${s.at ? esc(mytTime(s.at, true)) : '—'}</b>${behind(s)}</span>
              <span><span class="muted">Main pollutant</span> <b>${esc(s.pollutant || '—')}</b></span>
              <span><span class="muted">vs 3h ago</span> <b>${delta(s)}</b></span>
              <span><span class="muted">24h peak</span> <b>${peak(s) ?? '—'}</b></span>
            </div>
          </div>
        </div>
        <h3 class="aq-sub">Last 24 hours</h3>
        ${bars(s.history)}
        ${outlook(s.id)}
      </div>

      <div class="aq-split">
        <div class="card-block">
          <h3>Across Malaysia</h3>
          <div class="aq-dist" role="img" aria-label="${esc(counts.map(c => `${c.n} ${c.name}`).join(', '))}">
            ${counts.filter(c => c.n).map(c => `<span class="aqi-${c.cls}" style="flex:${c.n}" title="${c.n} ${esc(c.name)}">${c.n}</span>`).join('')}
          </div>
          <div class="aq-legend">${counts.map(c =>
            `<span><span class="aq-sw aqi-${c.cls}"></span>${esc(c.name)} <b>${c.n}</b></span>`).join('')}
            ${na ? `<span><span class="aq-sw aqi-na"></span>No reading <b>${na}</b></span>` : ''}</div>
          <p class="muted small">Good 0–50 · Moderate 51–100 · Unhealthy 101–200 · Very Unhealthy 201–300 · Hazardous &gt;300</p>
        </div>
        <div class="card-block">
          <h3>Worst now</h3><ol class="aq-rank">${ranked.slice(0, 5).map(li).join('')}</ol>
          <h3 class="aq-sub">Cleanest now</h3><ol class="aq-rank">${ranked.slice(-5).reverse().map(li).join('')}</ol>
        </div>
      </div>

      <div class="card-block">
        <div class="block-head">
          <h3>All stations <span class="muted">— tap a row to make it your station</span></h3>
          <label class="ccy">State <select id="air-state"><option value="">All states</option>${states.map(st =>
            `<option${st === stateFilter ? ' selected' : ''}>${esc(st)}</option>`).join('')}</select></label>
        </div>
        <div class="table-scroll"><table class="data-table aq-table">
          <thead><tr>${th('location', 'Station')}${th('state', 'State')}${th('api', 'API', 'num')}
            <th class="l">Pollutant</th><th class="num">vs 3h</th><th class="num">24h peak</th><th class="l">24h</th>
            ${hasFc ? '<th class="l" title="MyCMAQ model forecast, daily API from today">Next 5 days</th>' : ''}</tr></thead>
          <tbody>${rows.map(x => `<tr data-id="${esc(x.id)}"${x.id === mine ? ' class="next-up"' : ''}>
            <td class="l"><b>${esc(x.location)}</b>${behind(x)}</td>
            <td class="l">${esc(x.state)}</td>
            <td class="num">${chip(x.api)}</td>
            <td class="l">${esc(x.pollutant || '—')}</td>
            <td class="num">${delta(x)}</td>
            <td class="num">${peak(x) ?? '—'}</td>
            <td class="l">${spark(x.history)}</td>
            ${hasFc ? `<td class="l">${outlookChips(x.id)}</td>` : ''}</tr>`).join('')}</tbody>
        </table></div>
      </div>

      <div class="freshline"><span>Source: <a href="${esc(m.source_url)}" target="_blank" rel="noopener">${esc(m.source || 'DOE APIMS')}</a>
        · The API is an hourly index (higher = worse) set by whichever pollutant is highest — usually PM2.5.
        Guidance is general, not medical advice.</span></div>`;

    body.querySelectorAll('.aq-pick').forEach(el => el.addEventListener('click', () => choose(el.dataset.id, true)));
    body.querySelectorAll('.aq-table tbody tr').forEach(tr => tr.addEventListener('click', () => choose(tr.dataset.id, true)));
    body.querySelectorAll('.aq-sort').forEach(el => el.addEventListener('click', () => {
      const k = el.dataset.k;
      sort = sort.key === k ? { key: k, dir: -sort.dir } : { key: k, dir: k === 'api' ? -1 : 1 };
      render();
    }));
    document.getElementById('air-state').addEventListener('change', e => { stateFilter = e.target.value; render(); });
  }

  // Live from the apims-proxy Worker; the snapshot deployed with the site is
  // the fallback, and whichever has the newer readings wins (so a Worker
  // serving an old cached copy can't hide a fresher snapshot).
  async function fetchFeed() {
    const asOf = x => (x && x.meta && x.meta.readings_as_of) || '';
    const timed = url => {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 15000);
      return fetch(url, { cache: 'no-store', signal: ctl.signal })
        .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
        .finally(() => clearTimeout(t));
    };
    const [live, snap] = await Promise.allSettled([
      CFG.apimsApi ? timed(CFG.apimsApi) : Promise.reject(new Error('no apimsApi')),
      fetchJSON(CFG.feeds.apims),
    ]);
    const ok = live.status === 'fulfilled' && Array.isArray(live.value.stations) ? live.value : null;
    const fb = snap.status === 'fulfilled' && Array.isArray(snap.value.stations) ? snap.value : null;
    if (ok && (!fb || asOf(ok) >= asOf(fb))) { via = 'live'; return ok; }
    if (fb) { via = 'snapshot'; return fb; }
    throw (live.reason || snap.reason || new Error('no feed'));
  }

  async function load(first) {
    let d;
    // The forecast is an extra: fetched alongside, never holding the readings up.
    const fcLoad = fetchJSON(CFG.feeds.aqForecast).then(x => { fc = x; }, () => {});
    try { d = await fetchFeed(); await fcLoad; }
    catch (e) {
      // A failed background refresh keeps the last good view on screen.
      if (first) body.innerHTML = `<div class="errbox">Couldn't load the air-quality feed (${esc(e.message)}). Expected at <code>${esc(CFG.feeds.apims)}</code> — generate it with <code>python tools/fetch_apims.py</code>, or see <a href="https://eqms.doe.gov.my/APIMS/main" target="_blank" rel="noopener">APIMS</a> directly.</div>`;
      return;
    }
    if (!d || !Array.isArray(d.stations) || !d.stations.length) {
      if (first) body.innerHTML = '<div class="emptybox">The air-quality feed has no stations in it.</div>';
      return;
    }
    data = d;
    byId = Object.fromEntries(d.stations.map(x => [x.id, x]));
    fillPicker();
    render();
  }
  load(true);
  // The live feed moves hourly; an open tab picks new readings up without a
  // reload (and without the page's version changing — that tracks code only).
  setInterval(() => {
    if (!document.hidden && !document.getElementById('panel-air').hidden) load(false);
  }, 10 * 60e3);
};

// ── Tab 5 · Weather ─────────────────────────────────────────────────────────
/* MET Malaysia's 7-day forecast and live warnings, read straight from
 * api.data.gov.my (it answers CORS for any origin, so unlike APIMS no proxy
 * Worker is needed). The forecast is NOT hourly: each day has a morning,
 * afternoon and night outlook in Malay plus a min/max temperature, so "the
 * next hours" here is the next few of those periods. Rain is a qualitative
 * how-widespread scale from MET's own wording, never a percentage. */
const WX_PERIODS = [
  { key: 'morning_forecast', name: 'Morning', from: 6, to: 12 },
  { key: 'afternoon_forecast', name: 'Afternoon', from: 12, to: 18 },
  { key: 'night_forecast', name: 'Night', from: 18, to: 30 },   // to 6 AM next day
];
const WX_WHEN = {
  'Sepanjang Hari': 'All day', Pagi: 'Morning', Petang: 'Afternoon', Malam: 'Night',
  'Pagi dan Petang': 'Morning & afternoon', 'Petang dan Malam': 'Afternoon & night',
  'Pagi dan Malam': 'Morning & night',
};
// How widespread the rain is: 0 none · 1 in places · 2 most places · 3 widespread.
const WX_RAIN = ['No rain', 'Isolated', 'Most places', 'Widespread'];
/** MET's Malay outlook → { icon, label (English), rain 0-3 }. Unknown wording
 *  falls through with the original text, so a new phrase is shown, not hidden. */
function wxParse(bm, night) {
  const t = String(bm || '').trim();
  const lo = t.toLowerCase();
  let icon, label, rain;
  if (!t) return { icon: '·', label: 'No forecast', rain: null, bm: t };
  if (lo.startsWith('tiada hujan')) { icon = night ? '🌙' : '☀️'; label = 'No rain'; rain = 0; }
  else if (lo.startsWith('mendung')) { icon = '☁️'; label = 'Cloudy'; rain = 0; }
  else if (lo.startsWith('jerebu')) { icon = '🌫️'; label = 'Haze'; rain = 0; }
  else if (lo.startsWith('ribut petir')) { icon = '⛈️'; label = 'Thunderstorms'; }
  else if (lo.startsWith('hujan')) { icon = '🌧️'; label = 'Rain'; }
  else return { icon: '❔', label: t, rain: null, bm: t };
  if (rain == null) {
    if (lo.includes('di beberapa tempat')) { rain = 1; label += ' in places'; }
    else if (lo.includes('di kebanyakan tempat')) { rain = 2; label += ' in most places'; }
    else { rain = 3; if (lo.includes('menyeluruh')) label = 'Widespread ' + label.toLowerCase(); }
    if (rain === 1 && icon === '🌧️') icon = night ? '🌧️' : '🌦️';
  }
  if (lo.includes('pedalaman')) label += ' (inland)';
  else if (lo.includes('pantai')) label += ' (coastal)';
  return { icon, label, rain, bm: t };
}
const wxPips = rain => rain == null ? '' :
  `<span class="wx-pips" title="Rain: ${esc(WX_RAIN[rain])}" aria-label="Rain: ${esc(WX_RAIN[rain])}">${
    [1, 2, 3].map(i => `<i class="${i <= rain ? 'on r' + rain : ''}"></i>`).join('')}</span>`;
// MYT wall-clock helpers. The API's dates and times are local (+08:00) with no offset.
const mytNow = () => new Date(Date.now() + 8 * 36e5);              // read with getUTC*
const mytDate = (d = mytNow()) => d.toISOString().slice(0, 10);
const wxDay = (ymd, today) => {
  const tmr = mytDate(new Date(Date.parse(today + 'T00:00:00Z') + 864e5));
  if (ymd === today) return 'Today';
  if (ymd === tmr) return 'Tomorrow';
  return new Date(ymd + 'T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
};
const wxLocal = s => s ? new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s + '+08:00') : null;

MODS.weather = function initWeather() {
  const API = CFG.weatherApi;
  const body = document.getElementById('wx-body');
  const sel = document.getElementById('wx-loc');
  const btn = document.getElementById('wx-refresh');
  const KEY = 'wx_loc', CACHE = 'wx_cache';
  const DEFAULT_LOC = 'Tn079';              // Kuala Lumpur (town)
  const GROUPS = [['Tn', 'Towns'], ['St', 'States'], ['Ds', 'Districts'],
    ['Dv', 'Sabah & Sarawak divisions'], ['Rc', 'Recreation spots']];
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  };
  let mine = (() => { try { return localStorage.getItem(KEY); } catch { return null; } })() || DEFAULT_LOC;
  // today: every location's forecast for today (fills the picker + the
  // nationwide strip); days: the chosen location's 7 days; warnings: MET's list.
  let today = [], days = [], warnings = [], fetchedAt = null, stale = null, timer = null, busy = false;

  const q = (path, params) => `${API}/${path}/${params ? '?' + params : ''}`;
  const timed = url => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 20000);
    return fetch(url, { cache: 'no-store', signal: ctl.signal })
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .finally(() => clearTimeout(t));
  };

  function fillPicker() {
    const locs = today.map(r => r.location);
    if (!locs.some(l => l.location_id === mine)) mine = locs.some(l => l.location_id === DEFAULT_LOC) ? DEFAULT_LOC : (locs[0] || {}).location_id;
    sel.innerHTML = GROUPS.map(([p, label]) => {
      const g = locs.filter(l => l.location_id.startsWith(p)).sort((a, b) => a.location_name.localeCompare(b.location_name));
      return g.length ? `<optgroup label="${esc(label)}">${g.map(l =>
        `<option value="${esc(l.location_id)}"${l.location_id === mine ? ' selected' : ''}>${esc(l.location_name)}</option>`).join('')}</optgroup>` : '';
    }).join('');
  }

  // The next n forecast periods from now, across days.
  function upcoming(n) {
    const now = mytNow(), ymd = mytDate(now), h = now.getUTCHours();
    const out = [];
    for (const d of days) {
      if (d.date < ymd) {
        // Yesterday's night runs until 6 AM today.
        if (h < 6 && d.date === mytDate(new Date(now - 864e5))) out.push({ d, p: WX_PERIODS[2], now: true });
        continue;
      }
      WX_PERIODS.forEach(p => {
        if (d.date === ymd && h >= p.to) return;
        out.push({ d, p, now: d.date === ymd && h >= p.from && h < p.to });
      });
    }
    return out.slice(0, n);
  }

  // Follow the API's own cadence: the forecast is reissued once a day and
  // warnings only "when required", so there's no clock to poll on. Reload
  // when the MYT date has moved on since the last load, or when what we hold
  // still starts before today (MET hadn't published today's run yet).
  // Anything in between is the ↻ button or a location change.
  const outdated = () => !fetchedAt || mytDate(new Date(Date.parse(fetchedAt) + 8 * 36e5)) < mytDate()
    || (days[0] && days[0].date < mytDate());
  function atMidnight() {
    clearTimeout(timer);
    const n = mytNow();
    const ms = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1) - n.getTime();
    timer = setTimeout(() => { if (!document.hidden) load(false); atMidnight(); }, ms + 60e3);
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !document.getElementById('panel-weather').hidden && outdated()) load(false);
  });

  function render() {
    const ymd = mytDate();
    const loc = (days[0] || {}).location || (today.find(r => r.location.location_id === mine) || {}).location || {};
    const td = days.find(d => d.date === ymd) || days[0];
    const active = warnings.filter(w => (w.warning_issue || {}).title_en !== 'No Advisory'
      && (!w.valid_to || wxLocal(w.valid_to) > new Date()));
    const strip = upcoming(6);
    const sum = td ? wxParse(td.summary_forecast) : null;
    const states = today.filter(r => r.location.location_id.startsWith('St'))
      .sort((a, b) => a.location.location_id.localeCompare(b.location.location_id));
    const wetStates = states.filter(r => (wxParse(r.summary_forecast).rain || 0) > 0).length;

    body.innerHTML = `
      ${stale ? `<p class="status">⚠ Couldn't reach data.gov.my (${esc(stale)}). Showing the last forecast this device loaded, from ${esc(agoMin(fetchedAt))}.</p>` : ''}
      <div class="freshline">
        <span>Loaded <b>${fetchedAt ? esc(mytTime(fetchedAt, true)) + ' MYT' : '—'}</b> (${fetchedAt ? esc(agoMin(fetchedAt)) : 'never'})</span>
        <span>· MET reissues the 7-day forecast <b>daily</b> — it reloads itself when the date changes</span>
        <span>· warnings are issued when required — press ↻ to check now</span>
      </div>

      ${active.length ? active.map(w => `
        <details class="banner wx-warn">
          <summary><span class="b-ico">⚠️</span><span>
            <span class="b-title">${esc((w.warning_issue || {}).title_en || w.heading_en)}</span>
            <span class="b-detail">${w.valid_from ? `Valid ${esc(mytTime(wxLocal(w.valid_from), true))}` : ''}${w.valid_to ? ` → ${esc(mytTime(wxLocal(w.valid_to), true))}` : ''}
              · issued ${esc(mytTime(wxLocal(w.warning_issue.issued), true))} · <span class="linkish">details</span></span></span></summary>
          <p class="wx-warn-text">${esc(w.text_en || '')}</p>
          ${w.instruction_en ? `<p class="b-caveat">${esc(w.instruction_en)}</p>` : ''}
        </details>`).join('')
        : `<div class="srf-strip"><span class="chip ok">No active warnings</span><span class="muted">MET Malaysia has no weather warning in force right now.</span></div>`}

      ${td ? `<div class="card-block wx-hero">
        <div class="wx-hero-top">
          <div class="wx-big"><span class="wx-ico">${sum.icon}</span>
            <span class="wx-temp">${td.max_temp}°<small> / ${td.min_temp}°</small></span></div>
          <div class="aq-hero-info">
            <h3>${esc(loc.location_name || '')} <span class="muted">· ${esc(wxDay(td.date, ymd))}</span></h3>
            <p class="aq-advice"><b>${esc(sum.label)}</b>${td.summary_when ? ` — ${esc((WX_WHEN[td.summary_when] || td.summary_when).toLowerCase())}` : ''} ${wxPips(sum.rain)}</p>
            <p class="muted">MET wording: “${esc(td.summary_forecast)}”</p>
          </div>
        </div>
        <h3 class="aq-sub">Next ${strip.length} periods <span class="muted">— about the next ${strip.length * 6} hours</span></h3>
        <div class="wx-strip">${strip.map(({ d, p, now }) => {
          const f = wxParse(d[p.key], p.key === 'night_forecast');
          return `<div class="wx-slot${now ? ' now' : ''}" title="${esc(f.bm)}">
            <span class="wx-when">${now ? 'Now' : esc(wxDay(d.date, ymd))}</span>
            <span class="wx-pname">${esc(p.name)} <span class="muted">${String(p.from).padStart(2, '0')}–${String(p.to % 24).padStart(2, '0')}</span></span>
            <span class="wx-ico">${f.icon}</span>
            <span class="wx-lbl">${esc(f.label)}</span>${wxPips(f.rain)}</div>`;
        }).join('')}</div>
      </div>` : '<div class="emptybox">No forecast for this location yet.</div>'}

      <div class="card-block">
        <h3>7-day outlook</h3>
        <div class="table-scroll"><table class="data-table wx-week">
          <thead><tr><th class="l">Day</th><th class="l">Overall</th><th class="num">Low / High</th>
            ${WX_PERIODS.map(p => `<th class="c">${p.name}</th>`).join('')}</tr></thead>
          <tbody>${days.filter(d => d.date >= ymd).map(d => {
            const s = wxParse(d.summary_forecast);
            return `<tr${d.date === ymd ? ' class="next-up"' : ''}>
              <td class="l"><b>${esc(wxDay(d.date, ymd))}</b></td>
              <td class="l" title="${esc(s.bm)}">${s.icon} ${esc(s.label)} ${wxPips(s.rain)}
                <div class="muted">${esc(WX_WHEN[d.summary_when] || d.summary_when || '')}</div></td>
              <td class="num">${d.min_temp}° / <b>${d.max_temp}°</b></td>
              ${WX_PERIODS.map(p => { const f = wxParse(d[p.key], p.key === 'night_forecast');
                return `<td class="c wx-cell" title="${esc(f.label)} — ${esc(f.bm)}">${f.icon}</td>`; }).join('')}</tr>`;
          }).join('')}</tbody>
        </table></div>
        <p class="muted small">Rain pips: ▮ isolated (in places) · ▮▮ most places · ▮▮▮ widespread — how widespread MET expects it, not a probability. Hover a cell for MET's original wording.</p>
      </div>

      ${states.length ? `<div class="card-block">
        <h3>Across Malaysia today <span class="muted">— rain expected in ${wetStates} of ${states.length} states; tap one to view it</span></h3>
        <div class="wx-states">${states.map(r => { const f = wxParse(r.summary_forecast);
          return `<button type="button" class="wx-state${r.location.location_id === mine ? ' mine' : ''}" data-id="${esc(r.location.location_id)}" title="${esc(f.label)}">
            <span class="wx-ico">${f.icon}</span><span><b>${esc(r.location.location_name.replace(/^WP /, ''))}</b>
            <span class="muted">${r.min_temp}–${r.max_temp}° · ${esc(f.label)}</span></span></button>`; }).join('')}</div>
      </div>` : ''}

      <div class="freshline"><span>Source: <a href="https://developer.data.gov.my/realtime-api/weather" target="_blank" rel="noopener">data.gov.my Weather API</a>,
        forecasts and warnings by <a href="https://www.met.gov.my/" target="_blank" rel="noopener">MET Malaysia</a>. English labels are translated from MET's Malay wording.</span></div>`;

    body.querySelectorAll('.wx-state').forEach(el => el.addEventListener('click', () => choose(el.dataset.id, true)));
  }

  async function loadDays() {
    const rows = await timed(q('forecast', `filter=${encodeURIComponent(mine)}@location__location_id`));
    return (Array.isArray(rows) ? rows : []).sort((a, b) => a.date.localeCompare(b.date));
  }
  function choose(id, scroll) {
    if (!id || id === mine) return;
    mine = id; sel.value = id;
    try { localStorage.setItem(KEY, id); } catch { /* private mode: just not remembered */ }
    load(false);
    if (scroll) document.getElementById('panel-weather').scrollIntoView({ behavior: 'smooth' });
  }
  sel.addEventListener('change', () => choose(sel.value));
  btn.addEventListener('click', () => load(false));

  async function load(first) {
    if (busy) return;
    busy = true; btn.disabled = true; btn.classList.add('spin');
    try {
      const ymd = mytDate();
      const [t, d, w] = await Promise.all([
        timed(q('forecast', `filter=${ymd}@date`)),
        loadDays(),
        timed(q('warning')).catch(() => warnings),   // warnings are a bonus; never block the forecast
      ]);
      // Just after midnight MET may not have published today's run yet: keep the picker we had.
      if (Array.isArray(t) && t.length) today = t;
      days = d; warnings = Array.isArray(w) ? w : [];
      fetchedAt = new Date().toISOString(); stale = null;
      store.set(CACHE, { fetchedAt, today, days, warnings, loc: mine });
    } catch (e) {
      stale = e.name === 'AbortError' ? 'timed out' : e.message;
      const c = store.get(CACHE);
      if (!days.length && c && c.loc === mine) ({ fetchedAt, today, days, warnings } = c);
      else if (!today.length && c) { today = c.today || []; }
      if (!days.length) {
        if (first || !today.length) body.innerHTML = `<div class="errbox">Couldn't load the forecast from data.gov.my (${esc(stale)}). Try ↻ in a minute, or see <a href="https://www.met.gov.my/" target="_blank" rel="noopener">MET Malaysia</a> directly.</div>`;
        if (today.length) fillPicker();
        return;
      }
    } finally {
      busy = false; btn.disabled = false; btn.classList.remove('spin');
    }
    if (today.length) fillPicker();
    render();
  }
  load(true);
  atMidnight();
};

// ═══════════════════════════════ TAB 6 · STATUS ═══════════════════════════
/* One card per data source, graded 正常-style into ok / warn / down — the same
 * idea as eny-reader's 状态 view. Freshness alone is not enough: every fetcher
 * refuses to overwrite its feed on failure, so a broken source keeps serving
 * yesterday's file and looks fine, and a limping one (Public Bank moving its
 * listings and dropping 31 promos) still produces a feed. So each card joins:
 *   - what CI did to that source on its last run (data/status.json, written by
 *     tools/write_status.py): result, error line, last success, fail streak;
 *   - the feed itself: age, item count, and source-specific quality checks;
 *   - for the browser-side sources (FX, APIMS, weather, promo-sync), a live probe.
 * Probes and feed reads run only when the tab is opened or refreshed, never on
 * a timer. At boot only status.json (a few hundred bytes) is read, to mark the
 * tab ⚠ when a CI source failed. */
const ST_LEVEL = { ok: 'OK', warn: 'Needs attention', down: 'Down' };
const ST_RANK = { ok: 0, warn: 1, down: 2 };
const FAIL_DOWN = 3;            // consecutive failed CI runs before a source is "down"
const DAY_H = 24;

function markStatusTab(level) {
  const t = document.getElementById('tab-status');
  if (!t) return;
  t.classList.toggle('alert', level === 'warn' || level === 'down');
  t.querySelector('.st-flag').textContent = level === 'down' ? ' ⛔' : level === 'warn' ? ' ⚠' : '';
}

async function checkStatusFlag() {
  try {
    const s = await fetchJSON('data/status.json');
    const recs = Object.values(s.sources || {});
    markStatusTab(recs.some(r => r.result !== 'ok' && r.fail_streak >= FAIL_DOWN) ? 'down'
      : recs.some(r => r.result !== 'ok') ? 'warn' : 'ok');
  } catch { /* no record yet (local dev / first deploy): leave the tab unmarked */ }
}

/* "Worker refresh": asks the promo-sync Worker to start the full GitHub run, then
 * follows it. Separate from ↻, which only re-reads what is already published. The
 * key is the one Publish uses; the press survives a reload via localStorage. */
function initWorkerRefresh(recheck) {
  const btn = document.getElementById('st-worker-refresh');
  const bar = document.getElementById('st-worker-status');
  const base = (CFG.promoSyncApi || '').replace(/\/+$/, '');
  const SINCE_KEY = 'worker_refresh_since';
  const POLL_MS = 15000;
  const NOT_SEEN_MS = 3 * 60000;    // a dispatch normally shows up within seconds
  const GIVE_UP_MS = 30 * 60000;    // the engine step alone is capped at 20 min
  const say = (html, kind = '') => {
    bar.hidden = false;
    bar.className = `st-worker-status ${kind}`;
    bar.innerHTML = html;
  };
  const logLink = run => run && run.url ? ` <a href="${esc(run.url)}" target="_blank" rel="noopener">View the run</a>` : '';
  const finish = () => { localStorage.removeItem(SINCE_KEY); btn.disabled = false; };

  // Resolves to the Worker's JSON, or null once it has told the user what went wrong.
  async function call(method, path) {
    const res = await fetch(base + path, { method, cache: 'no-store', headers: { 'X-Sync-Key': localStorage.getItem('promo_sync_key') || '' } });
    const out = await res.json().catch(() => ({}));
    if (res.ok) return out;
    if (res.status === 401) {
      // As in Publish: a wrong key shouldn't be sticky, so the next press re-asks.
      localStorage.removeItem('promo_sync_key');
      say('Sync key rejected. Press Worker refresh again to re-enter it.', 'err');
    } else if (res.status === 404) {
      say('The promo-sync Worker has no refresh route yet. Deploy worker/promo-sync first.', 'err');
    } else {
      say(`Worker refresh failed: ${esc(out.error || `HTTP ${res.status}`)}`, 'err');
    }
    finish();
    return null;
  }

  async function watch(since) {
    const age = Date.now() - Date.parse(since);
    if (age > GIVE_UP_MS) {
      say('No result after 30 minutes, so this page stopped following the run. Check the Actions tab on GitHub.', 'err');
      finish();
      return;
    }
    let out;
    try {
      out = await call('GET', `/refresh?since=${encodeURIComponent(since)}`);
      if (!out) return;
    } catch {
      // One failed poll says nothing about the run itself: keep following it.
      setTimeout(() => watch(since), POLL_MS);
      return;
    }
    const run = out.run;
    if (run && run.status === 'completed') {
      finish();
      if (run.conclusion === 'success') {
        say('Refresh finished: the new data is live. <button type="button" class="st-worker-reload">Reload page</button>', 'ok');
        bar.querySelector('button').addEventListener('click', () => location.reload());
        recheck();
      } else if (run.conclusion === 'cancelled') {
        say(`The refresh was cancelled on GitHub, usually because a newer push replaced it in the queue. Press Worker refresh to run it again.${logLink(run)}`, 'err');
      } else {
        say(`The refresh ended with “${esc(run.conclusion || 'unknown')}”.${logLink(run)}`, 'err');
      }
      return;
    }
    if (!run) {
      say(age > NOT_SEEN_MS
        ? 'GitHub accepted the request but the run has not appeared yet. Still waiting…'
        : 'Waiting for GitHub to start the run…');
    } else if (run.status === 'in_progress') {
      const min = Math.floor((Date.now() - Date.parse(run.created_at)) / 60000);
      say(`Running${min ? `: ${min} min so far` : ''}. It usually takes about 4 minutes.${logLink(run)}`);
    } else {
      say(`Queued on GitHub.${logLink(run)}`);
    }
    setTimeout(() => watch(since), POLL_MS);
  }

  btn.addEventListener('click', async () => {
    if (!base) { say('No promoSyncApi configured, so this page cannot reach the Worker.', 'err'); return; }
    if (!localStorage.getItem('promo_sync_key')) {
      const key = window.prompt('Sync key for promo-sync (stored in this browser for next time):');
      if (!key) return;
      localStorage.setItem('promo_sync_key', key);
    }
    btn.disabled = true;
    say('Asking GitHub to start the run…');
    try {
      const out = await call('POST', '/refresh');
      if (!out) return;
      // Already running: follow that run rather than starting another.
      const since = out.started ? out.since : out.run.created_at;
      localStorage.setItem(SINCE_KEY, since);
      watch(since);
    } catch (e) {
      say(`Worker refresh failed: ${esc(e.message)}. Check the Worker URL and that this site is in ALLOWED_ORIGINS.`, 'err');
      finish();
    }
  });

  const pending = localStorage.getItem(SINCE_KEY);
  if (pending && localStorage.getItem('promo_sync_key')) { btn.disabled = true; watch(pending); }
}

MODS.status = function initStatus() {
  const body = document.getElementById('st-body');
  const btn = document.getElementById('st-refresh');
  const hours = iso => (Date.now() - new Date(iso)) / 36e5;
  const when = iso => iso ? `${esc(agoMin(iso))} <span class="muted">· ${esc(mytTime(iso, true))}</span>` : '—';
  const timed = (url, ms = 15000) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    return fetch(url, { cache: 'no-store', signal: ctl.signal })
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .finally(() => clearTimeout(t));
  };
  const errMsg = e => e && e.name === 'AbortError' ? 'timed out' : String(e && e.message || e);

  // Each grader returns { level, reasons: [..], facts: [[label, html], ..] } given
  // its CI record (or undefined) and whatever it fetched. g() starts one.
  const g = () => ({ level: 'ok', reasons: [], facts: [] });
  const raise = (r, level, why) => {
    if (ST_RANK[level] > ST_RANK[r.level]) r.level = level;
    if (why) r.reasons.push({ level, why });
  };
  function gradeCI(r, rec) {
    const who = rec && rec.via === 'local' ? 'local' : 'CI';   // tools/refresh_local.py, or GitHub Actions
    if (!rec) { r.facts.push(['Last CI run', '<span class="muted">none recorded yet</span>']); return; }
    const chip = { ok: '<span class="chip ok">ok</span>', degraded: '<span class="chip warn">degraded</span>' }[rec.result] || '<span class="chip bad">failed</span>';
    r.facts.push([`Last ${who} run`, `${chip} ${when(rec.at)}`]);
    if (rec.result !== 'ok') {
      r.facts.push([`Last ${who} success`, when(rec.last_ok_at)]);
      const verb = rec.result === 'degraded' ? 'degraded' : 'failed';
      raise(r, rec.fail_streak >= FAIL_DOWN ? 'down' : 'warn',
        `${who === 'local' ? 'The local run' : 'CI'} ${rec.fail_streak > 1 ? `${verb} ${rec.fail_streak} runs in a row` : `${verb} on its last run`} — ${rec.result === 'degraded' ? 'the feed was rebuilt on stale data' : 'the page is serving the previous feed'}. ${rec.error || ''}`);
    }
    if (rec.note) r.facts.push(['Last run said', `<code class="st-note">${esc(rec.note)}</code>`]);
  }
  // Feeds stamped with the real build time; CI runs daily (06:20 UTC, often hours late).
  function gradeAge(r, iso, label = 'Feed rebuilt') {
    if (!iso) { raise(r, 'warn', 'Feed carries no build time.'); return; }
    const h = hours(iso);
    r.facts.push([label, when(iso)]);
    if (h > 54) raise(r, 'down', `Not rebuilt for ${Math.round(h / DAY_H)} days — the daily run has missed at least two days.`);
    else if (h > 30) raise(r, 'warn', `Rebuilt ${Math.round(h)}h ago — the last daily run did not refresh it.`);
  }

  const SOURCES = [
    { key: 'fx', name: 'FX rates', tab: 'fx', via: 'FX Worker (live)', async grade(r) {
      const d = await timed(`${CFG.fxApi}/api/rates?base=MYR&quote=USD`);
      const rates = d.rates || [];
      // Markets close at weekends, so the market rate may be 3 days old on a Monday.
      const limit = { market: 4, visa: 2, mastercard: 2, wise: 2 };
      Object.keys(limit).forEach(s => {
        const x = rates.find(q => q.source === s);
        if (!x) raise(r, 'warn', `No ${s} rate in the latest MYR/USD answer.`);
        else if (x.stale_days >= limit[s]) raise(r, 'warn', `${s} rate is ${x.stale_days} days old (as of ${x.as_of}).`);
      });
      r.facts.push(['Rates as of', rates.map(q => `${esc(q.source)} ${esc(q.as_of)}`).join(' · ') || '—']);
      r.facts.push(['Worker answered', when(d.generated_at)]);
    } },
    { key: 'macro', name: 'Macro series monitor', tab: 'macro', ci: 'macro', via: 'tools/fetch_macro.py', async grade(r, rec) {
      gradeCI(r, rec);
      const d = await fetchJSON(CFG.feeds.macro);
      gradeAge(r, d.meta.generated_at);
      r.facts.push(['Latest observation', esc(d.meta.latest_observation || '—')]);
      const miss = d.meta.missing_series || [];
      if (miss.length) raise(r, 'warn', `${miss.length} series missing: ${miss.join(', ')}.`);
    } },
    { key: 'engine', name: 'Macro forecasting engine', tab: 'macro', ci: 'engine', via: 'macro engine · main.py daily', async grade(r, rec) {
      gradeCI(r, rec);
      const d = await fetchJSON(CFG.feeds.macroEngine);
      gradeAge(r, d.meta.generated_at);
      const h = d.health || {};
      r.facts.push(['Data health', h.n ? `${Math.round((h.health || 0) * 100)}% · ${h.n} series` : '—']);
      if (h.stale) raise(r, 'warn', `${h.stale} stale series: ${(h.stale_series || []).slice(0, 6).join(', ')}.`);
      if (h.critical) raise(r, 'warn', `${h.critical} series graded critical.`);
      if (d.meta.model_stale_from) raise(r, 'warn', `Scoring with last month's model (since ${d.meta.model_stale_from}); the retrain job refits it.`);
    } },
    { key: 'dalio', name: 'Macro Dalio lens', tab: 'macro', ci: 'dalio', via: 'tools/fetch_dalio.py', async grade(r, rec) {
      gradeCI(r, rec);
      const d = await fetchJSON(CFG.feeds.dalioLens);
      gradeAge(r, d.meta.generated_at);
      r.facts.push(['Data to', esc(d.meta.as_of || '—')]);
      const miss = d.meta.missing_series || [];
      if (miss.length) raise(r, 'warn', `${miss.length} series missing: ${miss.join(', ')}.`);
    } },
    { key: 'treasury', name: 'US Treasury supply', tab: 'macro', ci: 'treasury', via: 'tools/fetch_treasury.py', async grade(r, rec) {
      gradeCI(r, rec);
      const d = await fetchJSON(CFG.feeds.treasury);
      gradeAge(r, d.meta.generated_at);
      const n = k => (d[k] || []).length;
      r.facts.push(['Rows', `${n('upcoming_auctions')} upcoming · ${n('recent_results')} results · ${n('recent_buybacks')} buybacks`]);
      if (!n('upcoming_auctions') && !n('recent_results')) raise(r, 'down', 'No auctions or results in the feed.');
    } },
    ...[['pbb', 'Public Bank promos', 'pbb', 'tools/refresh_local.py (run on your PC)'],
        ['hlb', 'Hong Leong Bank promos', 'hlb', 'updated by hand (/update-hlb)', 30],   // days before a reminder
        ['uob', 'UOB campaigns', 'uob', 'tools/scrape_uob.py'],
        ['uob-deals', 'UOB merchant deals', 'uob-deals', 'tools/scrape_uob.py']].map(([feed, name, ci, via, remindDays]) => ({
      key: feed, name, tab: 'campaign', ci, via, async grade(r, rec) {
        gradeCI(r, rec);
        const d = await fetchJSON(`data/promos/${feed}.json`);
        const ps = d.promotions || [];
        const today = new Date().toISOString().slice(0, 10);
        // Promo feeds are stamped with the run's date only, so grade by days.
        const days = d.meta.today ? Math.round((Date.parse(today) - Date.parse(d.meta.today)) / 864e5) : null;
        r.facts.push(['Feed date', d.meta.today ? `${esc(d.meta.today)}${days ? ` <span class="muted">· ${days}d ago</span>` : ''}` : '—']);
        if (days == null) raise(r, 'warn', 'Feed carries no date.');
        else if (remindDays) {
          // The bank blocks scripts, so a person updates this feed: old is a reminder, not an outage.
          if (days > remindDays) raise(r, 'warn', `Last updated ${days} days ago — time for the next one: /update-hlb in Claude Code.`);
        }
        else if (days >= 3) raise(r, 'down', `Not rebuilt for ${days} days.`);
        else if (days >= 2) raise(r, 'warn', `Not rebuilt for ${days} days — the last daily run did not refresh it.`);
        if (!ps.length) { raise(r, 'down', 'Feed is empty — the scraper found no promos.'); return; }
        const live = ps.filter(p => !(p.end_date && p.end_date < today));
        const noSum = ps.filter(p => !p.tnc_summary);
        const changed = noSum.filter(p => p.old_summary).length;
        const noTnc = ps.filter(p => !p.tnc_link);
        const noImg = ps.filter(p => !p.image);
        r.facts.push(['Promos', `${ps.length} <span class="muted">· ${live.length} live · ${ps.length - live.length} expired</span>`]);
        r.facts.push(['Summarised', `${ps.length - noSum.length}/${ps.length}`]);
        r.facts.push(['T&amp;C link / poster', `${ps.length - noTnc.length}/${ps.length} · ${ps.length - noImg.length}/${ps.length}`]);
        // Deals carry the bank's own offer text (summary_source "bank"), which the
        // Console does not edit, so only campaigns are asked to be summarised.
        if (noSum.length && d.meta.kind !== 'deal') raise(r, 'warn', `${noSum.length} promo${noSum.length > 1 ? 's' : ''} without a summary${changed ? ` (${changed} because the bank changed the poster or T&C)` : ''} — read ${noSum.length > 1 ? 'their posters' : 'its poster'} in Card Promos → Console: `
          + noSum.slice(0, 4).map(p => `“${p.title}”`).join(', ') + (noSum.length > 4 ? ` and ${noSum.length - 4} more` : '') + '.');
        if (noImg.length) raise(r, 'warn', `${noImg.length} promo${noImg.length > 1 ? 's have' : ' has'} no poster image.`);
      } })),
    { key: 'summarize', name: 'Promo summariser', tab: 'campaign', ci: 'summarize', via: 'tools/summarize_campaign.py (needs ANTHROPIC_API_KEY)', async grade(r, rec) {
      gradeCI(r, rec);
    } },
    { key: 'sync', name: 'Promo publish Worker', tab: 'campaign', via: 'promo-sync Worker (Console → Publish)', async grade(r) {
      if (!CFG.promoSyncApi) { raise(r, 'warn', 'No promoSyncApi configured — Publish falls back to download-and-commit.'); return; }
      const d = await timed(`${CFG.promoSyncApi.replace(/\/$/, '')}/health`);
      if (!d.ok) raise(r, 'down', 'Worker answered but did not report ok.');
      r.facts.push(['Commits to', `<code>${esc(d.repo || '?')}</code>`]);
      r.facts.push(['Feeds it can write', esc((d.files || []).map(f => f.split('/').pop()).join(', ') || '—')]);
    } },
    { key: 'air', name: 'Air quality (APIMS)', tab: 'air', ci: 'apims', via: 'apims-proxy Worker (live) · snapshot fallback', async grade(r, rec) {
      gradeCI(r, rec);
      const [live, snap] = await Promise.allSettled([timed(CFG.apimsApi), fetchJSON(CFG.feeds.apims)]);
      const asOf = x => x && x.meta && x.meta.readings_as_of;
      if (live.status !== 'fulfilled') {
        raise(r, 'warn', `Live Worker unreachable (${errMsg(live.reason)}) — the tab falls back to the deployed snapshot.`);
        if (snap.status !== 'fulfilled') { raise(r, 'down', 'No snapshot either — the tab has nothing to show.'); return; }
      }
      // Same rule as the Air tab: whichever has the newer readings is what it shows.
      const lv = live.status === 'fulfilled' ? live.value : null;
      const sv = snap.status === 'fulfilled' ? snap.value : null;
      const d = lv && (!sv || asOf(lv) >= asOf(sv)) ? lv : sv;
      if (lv && sv && hours(asOf(lv)) - hours(asOf(sv)) > 3)
        raise(r, 'warn', `Live Worker is serving readings ${Math.round(hours(asOf(lv)) - hours(asOf(sv)))}h behind the deployed snapshot (as of ${mytTime(asOf(lv), true)}) — the tab shows the snapshot; check apims-proxy's cache/cron.`);
      if (lv) r.facts.push(['Live Worker as of', when(asOf(lv))]);
      const h = hours(asOf(d));
      r.facts.push(['Readings as of', when(asOf(d))]);
      if (snap.status === 'fulfilled') r.facts.push(['Snapshot as of', when(asOf(snap.value))]);
      const m = d.meta || {};
      r.facts.push(['Stations reporting', `${m.reporting ?? '—'}/${m.station_count ?? '—'}`]);
      if (h > 12) raise(r, 'down', `Newest readings are ${Math.round(h)}h old.`);
      else if (h > 3) raise(r, 'warn', `Newest readings are ${Math.round(h)}h old (DOE publishes hourly).`);
      if (m.station_count && m.reporting < m.station_count * 0.8) raise(r, 'warn', `Only ${m.reporting} of ${m.station_count} stations reporting.`);
    } },
    { key: 'aqforecast', name: 'Air-quality forecast (MyCMAQ)', tab: 'air', ci: 'aqforecast', via: 'tools/fetch_aq_forecast.py (daily run)', async grade(r, rec) {
      gradeCI(r, rec);
      const d = await fetchJSON(CFG.feeds.aqForecast);
      const m = d.meta || {};
      const ids = Object.keys(d.stations || {});
      const today = new Date(Date.now() + 8 * 36e5).toISOString().slice(0, 10);
      const ahead = Math.max(0, ...ids.map(id => d.stations[id].days.filter(x => x.date >= today).length));
      r.facts.push(['Model run', when(m.run_init)]);
      r.facts.push(['Stations', `${ids.length}`]);
      r.facts.push(['Days ahead from today', String(ahead)]);
      if (!ahead) raise(r, 'down', 'Every forecast day is in the past — the tab hides the outlook.');
      else if (hours(m.run_init) > 48) raise(r, 'warn', `Model run is ${Math.round(hours(m.run_init))}h old (MyCMAQ runs every 12h).`);
    } },
    { key: 'weather', name: 'Weather (MET Malaysia)', tab: 'weather', via: 'api.data.gov.my (live)', async grade(r) {
      const ymd = new Date(Date.now() + 8 * 36e5).toISOString().slice(0, 10);
      const rows = await timed(`${CFG.weatherApi}/forecast/?filter=${ymd}@date&limit=500`, 20000);
      r.facts.push(['Locations with a forecast today', String(rows.length)]);
      if (!rows.length) raise(r, 'down', `No forecast published for today (${ymd}).`);
      const last = rows.map(x => x.date).sort().pop();
      if (last) r.facts.push(['Forecast date', esc(last)]);
    } },
  ];

  async function gradeOne(src, ci) {
    const r = g();
    try { await src.grade(r, src.ci ? ci[src.ci] : undefined); }
    catch (e) { raise(r, 'down', `Could not read it: ${errMsg(e)}.`); }
    return r;
  }

  const cardHTML = (src, r) => `
    <article class="st-card ${r.level}">
      <div class="st-title">
        <h3>${esc(src.name)}</h3><span class="st-badge">${ST_LEVEL[r.level]}</span>
        <a class="st-route" href="#${src.tab}">${esc(src.via)} →</a>
      </div>
      ${r.reasons.length ? `<ul class="st-reasons">${r.reasons.map(x => `<li class="${x.level}">${esc(x.why)}</li>`).join('')}</ul>` : ''}
      ${r.facts.length ? `<div class="st-grid">${r.facts.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('')}</div>` : ''}
    </article>`;

  let busy = false;
  async function load() {
    if (busy) return;
    busy = true; btn.disabled = true; btn.classList.add('spin');
    if (!body.querySelector('.st-card')) body.innerHTML = '<p class="muted loading">Checking every source…</p>';
    let st = null;
    try { st = await fetchJSON('data/status.json'); } catch { /* none yet */ }
    const ci = (st && st.sources) || {};
    const graded = await Promise.all(SOURCES.map(s => gradeOne(s, ci)));
    const worst = graded.reduce((w, r) => ST_RANK[r.level] > ST_RANK[w] ? r.level : w, 'ok');
    const n = l => graded.filter(r => r.level === l).length;
    // Worst first, so whatever needs attention is at the top.
    const order = SOURCES.map((s, i) => i).sort((a, b) => ST_RANK[graded[b].level] - ST_RANK[graded[a].level]);
    body.innerHTML = `
      <div class="st-head">
        <span class="st-sum"><span class="chip ok">${n('ok')} OK</span> <span class="chip warn">${n('warn')} need attention</span> <span class="chip bad">${n('down')} down</span></span>
        <span class="muted">Checked ${esc(mytTime(new Date().toISOString(), true))} MYT · ${st
          ? `last run ${esc(agoMin(st.generated_at))} (${esc(st.run.trigger || '?')})${st.run.url ? ` · <a href="${esc(st.run.url)}" target="_blank" rel="noopener">log</a>` : ''}`
          : 'no CI status recorded yet (local build, or before the first run)'}</span>
      </div>
      ${order.map(i => cardHTML(SOURCES[i], graded[i])).join('')}
      <p class="muted st-foot">“Down”: unreadable, empty, ${FAIL_DOWN}+ failed or degraded CI runs in a row, or well past its refresh. “Needs attention”: one failed or degraded run, stale for a day, missing items, or work waiting (a promo without a summary). Only opening this tab or ↻ runs these checks.</p>`;
    markStatusTab(worst);
    busy = false; btn.disabled = false; btn.classList.remove('spin');
  }
  btn.addEventListener('click', load);
  load();
  initWorkerRefresh(load);
};

// ── version badge ───────────────────────────────────────────────────────────
/* Two lines: the CODE version and the DATA version, each "<MYT date>-<n>" where
 * n counts that kind of commit on that day. version.json is written by
 * tools/stamp_version.py on every deploy; the page's own code build is stamped
 * into <meta name="build-id">. When that differs from the live one, newer code
 * has gone out since this tab was loaded, and the badge says so. New data alone
 * never asks for a reload — each tab fetches its feeds itself. */
function initBuildBadge() {
  const btn = document.getElementById('build-badge');
  const pop = document.getElementById('build-pop');
  if (!btn || !pop) return;
  const mine = (document.querySelector('meta[name="build-id"]') || {}).content || 'dev';
  let live = null;

  function paint() {
    const outdated = !!live && mine !== 'dev' && live.build_id !== mine;
    btn.classList.toggle('outdated', outdated);
    if (!live) {
      btn.textContent = mine === 'dev' ? 'local dev build' : 'version unknown';
      pop.innerHTML = mine === 'dev'
        ? '<p class="small">Served locally, so there is no <code>version.json</code>. Deployed builds show their version here.</p>'
        : `<p class="small">This page is build <code>${esc(mine)}</code>; the live version couldn't be checked.</p>`;
      return;
    }
    const c = live.commit || {};
    const dv = live.data || {};
    btn.innerHTML = outdated ? '↻ New version — reload'
      : `<span class="bl">Code v${esc(live.version)}</span>${dv.version ? `<span class="bl">Data ${esc(dv.version)}</span>` : ''}`;
    btn.title = outdated ? 'Newer code has been deployed since this page loaded'
      : `Code last changed ${c.date ? agoMin(c.date) : 'unknown'}${dv.date ? ` · data ${agoMin(dv.date)}` : ''}`;
    const commitCell = x => `${x.date ? `${esc(mytTime(x.date, true))} MYT · ${esc(agoMin(x.date))}` : '—'}
          <br>${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener"><code>${esc(x.short)}</code></a>` : `<code>${esc(x.short || '?')}</code>`}
          <span class="small">${esc(x.subject || '')}</span>`;
    pop.innerHTML = `
      <table class="data-table kv"><tbody>
        <tr><td>Code</td><td class="l"><b>v${esc(live.version)}</b> <span class="muted small">· change #${esc(c.seq || '?')} that day</span><br>${commitCell(c)}</td></tr>
        ${dv.version ? `<tr><td>Data</td><td class="l"><b>${esc(dv.version)}</b> <span class="muted small">· update #${esc(dv.seq || '?')} that day</span><br>${commitCell(dv)}</td></tr>` : ''}
        <tr><td>Last deploy</td><td class="l"><span class="muted">${esc(mytTime(live.deployed_at, true))} MYT · ${esc(live.trigger || '')}${
          live.run_url ? ` · <a href="${esc(live.run_url)}" target="_blank" rel="noopener">run</a>` : ''}<br>
          Only a code change asks you to reload; new data shows up on its own.</span></td></tr>
        <tr><td>This page</td><td class="l">${outdated
          ? `<span class="chip warn">older build</span> <code>${esc(mine)}</code>`
          : '<span class="chip ok">up to date</span>'}</td></tr>
      </tbody></table>
      ${outdated ? '<button type="button" class="build-reload">↻ Reload to the new version</button>' : ''}`;
    const r = pop.querySelector('.build-reload');
    if (r) r.addEventListener('click', () => location.reload());
  }
  async function check() {
    try { live = await fetchJSON('version.json'); } catch { /* keep the last known */ }
    paint();
  }
  const setOpen = open => { pop.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
  btn.addEventListener('click', e => { e.stopPropagation(); setOpen(pop.hidden); });
  document.addEventListener('click', e => { if (!pop.hidden && !pop.contains(e.target)) setOpen(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') setOpen(false); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  setInterval(() => { if (!document.hidden) check(); }, 5 * 60e3);
  check();
}

/* The KLSE Monitor tab was removed when the Macro tab became the full
 * forecasting engine. AlphaSpike keeps its own Streamlit dashboard; its
 * exporter (tools/export_klse.py) and data/klse.json are left in place so the
 * tab can be restored by re-adding the panel to index.html and the module here. */

// ── boot ────────────────────────────────────────────────────────────────────
initBuildBadge();
checkStatusFlag();
showTab((location.hash || '#fx').slice(1));
window.addEventListener('hashchange', () => showTab((location.hash || '#fx').slice(1)));
