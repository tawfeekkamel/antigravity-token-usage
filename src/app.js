import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

let DATA = null;
let convById = {};
let reloadCountdownTimer = null;
let autoReloadNotifiedVersion = null;
let triggerAutoReloadFn = null;

const state = {
  range: 'all',
  session: 'all',
  project: 'all',
  model: 'all',
  conversationId: null,
  includeLegacy: true,
  selectedPeriod: null,
  granularity: 'month',
  chartMode: 'all',
  search: '',
  sort: 'total',
  showAllProjects: false,
  showAllConvs: false,
};

const fmtInt = (n) => Math.round(n || 0).toLocaleString('en-US');
const fmtCompact = (n) => {
  const v = n || 0;
  if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K';
  return String(Math.round(v));
};
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));

const SERIES_COLORS = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)', 'var(--c5)', 'var(--c6)'];

const prettyModel = (m) => {
  if (m === 'legacy-pb-estimated') return 'Legacy .pb (Estimated from UI steps)';
  if (m === 'unknown') return 'Unrecorded model';
  if (m.startsWith('model-id-')) return `Earlier Model (${m.replace('model-id-', 'ID ')})`;
  return m;
};

let allDays = [];
let maxDay = '';
let minDay = '';

function shiftDays(isoDate, delta) {
  const dt = new Date(isoDate + 'T00:00:00Z');
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function dayInRange(day) {
  if (!day || day === 'unknown') return state.range === 'all';
  if (state.range === 'all') return true;
  if (state.range === '7d') return day >= shiftDays(maxDay, -6);
  if (state.range === '30d') return day >= shiftDays(maxDay, -29);
  if (state.range === '2026-H2') return day >= '2026-06-01';
  if (state.range === 'legacy') return day < '2026-06-01';
  return day.startsWith(state.range);
}

function matchesPeriod(day) {
  if (!state.selectedPeriod) return true;
  return Boolean(day && day.startsWith(state.selectedPeriod));
}

function matchesConvFocus(c) {
  if (!state.conversationId) return true;
  const target = state.conversationId.toLowerCase();
  const id = (c[0] || '').toLowerCase();
  const parentId = (c[13] || '').toLowerCase();
  return id === target || parentId === target;
}

// Bucket tuple: [0:convIdx, 1:day, 2:model, 3:in, 4:cr, 5:out, 6:think, 7:steps]
// Conv tuple:   [0:id, 1:title, 2:sub, 3:first, 4:last, 5:steps, 6:in, 7:cr, 8:out, 9:think, 10:models, 11:isEst, 12:project, 13:parentId, 14?:uiSteps]
function getFilteredBuckets(opts = {}) {
  const { ignorePeriod = false, ignoreModel = false, ignoreProject = false, ignoreConv = false } = opts;
  if (!DATA) return [];
  const projTarget = state.project !== 'all' ? state.project.toLowerCase() : null;

  return DATA.buckets.filter((b) => {
    const [convIdx, day, model] = b;
    const c = DATA.convs[convIdx];
    if (!c) return false;
    const sub = c[2];
    const isEst = c[11];
    const proj = c[12] || 'No Project / General';

    if (!state.includeLegacy && isEst === 1) return false;
    if (!dayInRange(day)) return false;
    if (!ignorePeriod && !matchesPeriod(day)) return false;
    if (state.session === 'main' && sub === 1) return false;
    if (state.session === 'sub' && sub === 0) return false;
    if (!ignoreProject && projTarget && proj.toLowerCase() !== projTarget) return false;
    if (!ignoreModel && state.model !== 'all' && model !== state.model) return false;
    if (!ignoreConv && !matchesConvFocus(c)) return false;
    return true;
  });
}

function getFilteredConvs(ignoreConv = false) {
  if (!DATA) return [];
  const q = state.search.trim().toLowerCase();
  const projTarget = state.project !== 'all' ? state.project.toLowerCase() : null;

  return DATA.convs.filter((c) => {
    const [id, title, sub, first, last, , , , , , models, isEst, proj] = c;
    if (!state.includeLegacy && isEst === 1) return false;
    if (state.session === 'main' && sub === 1) return false;
    if (state.session === 'sub' && sub === 0) return false;
    if (projTarget && (proj || 'No Project / General').toLowerCase() !== projTarget) return false;
    if (state.model !== 'all' && !models.includes(state.model)) return false;
    if (!ignoreConv && !matchesConvFocus(c)) return false;
    if (state.selectedPeriod) {
      const p = state.selectedPeriod;
      if (p.length === 7) {
        const mf = (first || '').slice(0, 7);
        const ml = (last || '').slice(0, 7);
        if (!(mf <= p && ml >= p)) return false;
      } else if (!(first <= p && last >= p)) {
        return false;
      }
    } else if (state.range !== 'all') {
      if (!dayInRange(last) && !dayInRange(first)) return false;
    }
    if (
      q &&
      !title.toLowerCase().includes(q) &&
      !id.toLowerCase().includes(q) &&
      !(proj || '').toLowerCase().includes(q)
    ) {
      return false;
    }
    return true;
  });
}

function applyData(payload) {
  if (!payload || !Array.isArray(payload.buckets)) return;
  DATA = payload;
  convById = Object.fromEntries(DATA.convs.map((c) => [c[0], c]));

  if (payload.initialFilters) {
    state.range = payload.initialFilters.range || 'all';
    state.includeLegacy = payload.initialFilters.includeLegacy !== false;
    state.session = payload.initialFilters.sessionType || 'all';
    state.model = payload.initialFilters.model || 'all';
    state.project = payload.initialFilters.project || 'all';
    state.conversationId = payload.initialFilters.conversationId || null;
    state.granularity = state.range === '7d' || state.range === '30d' ? 'day' : 'month';
  }

  allDays = [...new Set(DATA.buckets.map((b) => b[1]).filter((d) => d && d !== 'unknown'))].sort();
  maxDay = allDays[allDays.length - 1] || new Date().toISOString().slice(0, 10);
  minDay = allDays[0] || '';

  // Populate project dropdown sorted by total tokens
  const ps = document.getElementById('projectSelect');
  const projTotals = {};
  for (const c of DATA.convs) {
    const p = c[12] || 'No Project / General';
    projTotals[p] = (projTotals[p] || 0) + c[6] + c[7] + c[8];
  }
  const sortedProjs = Object.keys(projTotals).sort((a, b) => projTotals[b] - projTotals[a]);
  ps.innerHTML =
    '<option value="all">All Projects</option>' +
    sortedProjs.map((p) => `<option value="${esc(p)}">${esc(p)} (${fmtCompact(projTotals[p])})</option>`).join('');

  // Match initial project case-insensitively if passed by model
  if (state.project !== 'all') {
    const match = sortedProjs.find((p) => p.toLowerCase() === state.project.toLowerCase());
    if (match) state.project = match;
  }

  // Populate model dropdown
  const ms = document.getElementById('modelSelect');
  const modelTotals = {};
  for (const b of DATA.buckets) {
    modelTotals[b[2]] = (modelTotals[b[2]] || 0) + b[3] + b[4] + b[5];
  }
  const sortedModels = Object.keys(modelTotals).sort((a, b) => modelTotals[b] - modelTotals[a]);
  ms.innerHTML =
    '<option value="all">All Models</option>' +
    sortedModels.map((m) => `<option value="${esc(m)}">${esc(prettyModel(m))}</option>`).join('');

  document.getElementById('legacyToggle').checked = state.includeLegacy;
  document.getElementById('legacyToggleLabel').textContent =
    `Include Legacy .pb Est. (${DATA.meta.legacyPbSessions} older chats)`;

  if (payload.version) {
    document.getElementById('versionBadge').textContent = `v${payload.version}`;
  }
  if (
    payload.reloadRequired &&
    payload.diskVersion &&
    autoReloadNotifiedVersion !== payload.diskVersion &&
    typeof triggerAutoReloadFn === 'function'
  ) {
    autoReloadNotifiedVersion = payload.diskVersion;
    triggerAutoReloadFn({
      targetVersion: payload.diskVersion,
      currentVersion: payload.version || '1.2.2',
      titleHtml: `<strong style="color:var(--accent);">Update v${esc(payload.diskVersion)} is already installed on disk</strong> <span class="label-muted">(running v${esc(payload.version || '1.2.2')})</span>`,
      releaseUrl: `${payload.repoUrl || 'https://github.com/tawfeekkamel/antigravity-token-usage'}/releases`,
    });
  }

  document.getElementById('subtitle').textContent =
    `${minDay} to ${maxDay} · ${DATA.meta.projectCount || sortedProjs.length} projects · ${DATA.meta.exactSessions} exact sessions (${fmtInt(DATA.meta.uniqueExactCalls)} deduplicated calls) + ${DATA.meta.legacyPbSessions} legacy .pb chats`;

  const fallbackNote = DATA.meta.transcriptFallbackSessions > 0
    ? ` (${DATA.meta.transcriptFallbackSessions} via transcript.jsonl fallback)`
    : '';
  document.getElementById('footerNote').innerHTML = `
    <div><strong>Sources (100% local, read-only):</strong> <span class="mono">conversations/*.db</span> + <span class="mono">transcript.jsonl</span> fallback${fallbackNote} across <span class="mono">~/.gemini/antigravity</span> &amp; <span class="mono">antigravity-cli</span> (${fmtInt(DATA.meta.dedupedCalls)} forked duplicate calls removed by API response ID).</div>
    <div><strong>Legacy chats:</strong> ${DATA.meta.legacyPbSessions} encrypted <span class="mono">.pb</span> chats (${fmtInt(DATA.meta.legacyPbUiSteps)} UI steps) estimated at ~${fmtInt(DATA.meta.calibTokensPerUiStep)} tokens/UI step from your own exact chats. Scanned: ${DATA.generatedAt ? DATA.generatedAt.replace('T', ' ').slice(0, 19) + ' UTC' : '—'}.</div>
  `;

  document.getElementById('loadingBox').classList.add('hidden');
  document.getElementById('mainContent').classList.remove('hidden');
  render();
}

function updateControlStyles() {
  document.querySelectorAll('.range-pill').forEach((el) => {
    el.classList.toggle('active', el.dataset.range === state.range);
  });
  document.querySelectorAll('.session-pill').forEach((el) => {
    el.classList.toggle('active', el.dataset.session === state.session);
  });
  document.querySelectorAll('.gran-pill').forEach((el) => {
    el.classList.toggle('active', el.dataset.gran === state.granularity);
  });
  document.querySelectorAll('.mode-pill').forEach((el) => {
    el.classList.toggle('active', el.dataset.mode === state.chartMode);
  });
  document.getElementById('projectSelect').value = state.project;
  document.getElementById('modelSelect').value = state.model;

  const hasFilter =
    state.range !== 'all' ||
    state.session !== 'all' ||
    state.project !== 'all' ||
    state.model !== 'all' ||
    state.conversationId !== null ||
    state.selectedPeriod !== null ||
    !state.includeLegacy;
  document.getElementById('resetBtn').classList.toggle('hidden', !hasFilter);

  const chip = document.getElementById('activePeriodChip');
  if (state.selectedPeriod) {
    chip.classList.remove('hidden');
    document.getElementById('activePeriodLabel').textContent = `Period: ${state.selectedPeriod}`;
  } else {
    chip.classList.add('hidden');
  }

  const cChip = document.getElementById('activeConvChip');
  if (state.conversationId) {
    const c = convById[state.conversationId];
    cChip.classList.remove('hidden');
    document.getElementById('activeConvLabel').textContent =
      `Chat: ${c ? c[1] : state.conversationId.slice(0, 8)}`;
  } else {
    cChip.classList.add('hidden');
  }
}

function renderKPIs(buckets, convs) {
  let inp = 0, cr = 0, out = 0, think = 0, steps = 0, exactTot = 0, estTot = 0;
  for (const b of buckets) {
    const c = DATA.convs[b[0]];
    inp += b[3]; cr += b[4]; out += b[5]; think += b[6]; steps += b[7];
    if (c && c[11] === 1) estTot += b[3] + b[4] + b[5];
    else exactTot += b[3] + b[4] + b[5];
  }
  const totalIn = inp + cr;
  const total = totalIn + out;
  const cacheRate = totalIn > 0 ? ((cr / totalIn) * 100).toFixed(1) : '0.0';
  const thinkPct = out > 0 ? ((think / out) * 100).toFixed(0) : '0';
  const exactConvs = convs.filter((c) => c[11] === 0).length;
  const estConvs = convs.filter((c) => c[11] === 1).length;

  const cards = [
    {
      label: estTot > 0 ? 'Total (Exact + Est.)' : 'Total (Exact)',
      value: fmtCompact(total),
      sub: estTot > 0 ? `${fmtCompact(exactTot)} exact + ~${fmtCompact(estTot)} est.` : `${fmtInt(total)} exact`,
      foot: steps > 0 ? `~${fmtCompact(total / steps)} / model call` : '—',
      dot: 'var(--accent)',
    },
    {
      label: 'Uncached Input',
      value: fmtCompact(inp),
      sub: `${totalIn > 0 ? ((inp / totalIn) * 100).toFixed(1) : '0.0'}% of input`,
      foot: `${fmtInt(inp)} tokens`,
      dot: 'var(--c2)',
    },
    {
      label: 'Cache Read',
      value: fmtCompact(cr),
      sub: `${cacheRate}% cache hit rate`,
      foot: `${fmtInt(cr)} tokens`,
      dot: 'var(--c1)',
      subColor: 'var(--success)',
    },
    {
      label: 'Output Tokens',
      value: fmtCompact(out),
      sub: `${fmtCompact(think)} thinking (${thinkPct}%)`,
      foot: `${fmtCompact(Math.max(0, out - think))} visible response`,
      dot: 'var(--c3)',
    },
    {
      label: 'Activity',
      value: fmtInt(steps),
      sub: 'model calls',
      foot: estConvs > 0 ? `${exactConvs} exact · ${estConvs} legacy est.` : `${exactConvs} exact sessions`,
      dot: 'var(--c4)',
    },
  ];

  document.getElementById('kpiGrid').innerHTML = cards
    .map(
      (c) => `
      <div class="kpi">
        <div class="kpi-top">
          <span>${c.label}</span>
          <span class="dot" style="background:${c.dot}"></span>
        </div>
        <div class="kpi-val tnum">${c.value}</div>
        <div class="kpi-sub tnum" style="${c.subColor ? `color:${c.subColor}` : ''}">${c.sub}</div>
        <div class="kpi-foot tnum">${c.foot}</div>
      </div>
    `
    )
    .join('');
}

function renderTimeline(buckets) {
  const isMonthly = state.granularity === 'month';
  document.getElementById('timelineHeading').textContent = isMonthly
    ? 'Monthly Usage Timeline'
    : 'Daily Usage Timeline';

  const map = {};
  for (const b of buckets) {
    const c = DATA.convs[b[0]];
    const d = b[1];
    if (!d || d === 'unknown') continue;
    const key = isMonthly ? d.slice(0, 7) : d;
    if (!map[key]) map[key] = { key, inp: 0, cr: 0, out: 0, think: 0, steps: 0, exactTot: 0, estTot: 0 };
    const tot = b[3] + b[4] + b[5];
    map[key].inp += b[3];
    map[key].cr += b[4];
    map[key].out += b[5];
    map[key].think += b[6];
    map[key].steps += b[7];
    if (c && c[11] === 1) map[key].estTot += tot;
    else map[key].exactTot += tot;
  }

  const rows = Object.values(map).sort((a, b) => a.key.localeCompare(b.key));
  const container = document.getElementById('timelineContainer');

  const estSwatch = state.includeLegacy
    ? `<span class="legend-item"><span class="swatch" style="border:1px solid var(--fg-3);background:repeating-linear-gradient(45deg,var(--c1),var(--c1) 2px,transparent 2px,transparent 5px)"></span>Legacy .pb Est.</span>`
    : '';
  const legend = document.getElementById('timelineLegend');
  if (state.chartMode === 'all') {
    legend.innerHTML = `
      <span class="legend-item"><span class="swatch" style="background:var(--c1)"></span>Cache Read</span>
      <span class="legend-item"><span class="swatch" style="background:var(--c2)"></span>Uncached Input</span>
      <span class="legend-item"><span class="swatch" style="background:var(--c3)"></span>Output</span>
      ${estSwatch}
    `;
  } else if (state.chartMode === 'noncached') {
    legend.innerHTML = `
      <span class="legend-item"><span class="swatch" style="background:var(--c2)"></span>Uncached Input</span>
      <span class="legend-item"><span class="swatch" style="background:var(--c3)"></span>Output</span>
      ${estSwatch}
    `;
  } else {
    legend.innerHTML = `
      <span class="legend-item"><span class="swatch" style="background:var(--c4)"></span>Model Calls</span>
      ${estSwatch}
    `;
  }

  if (rows.length === 0) {
    container.innerHTML = '<div class="empty-state">No activity for the selected filters.</div>';
    return;
  }

  const metricVal = (r) =>
    state.chartMode === 'all' ? r.inp + r.cr + r.out : state.chartMode === 'noncached' ? r.inp + r.out : r.steps;
  const maxVal = Math.max(...rows.map(metricVal), 1);

  const padL = 56, padR = 14, padT = 14, padB = 38, plotH = 195;
  const minSlot = isMonthly ? 42 : 24;
  const width = Math.max(container.clientWidth || 560, padL + padR + rows.length * minSlot);
  const height = padT + plotH + padB;
  const plotW = width - padL - padR;
  const slotW = plotW / rows.length;
  const barW = Math.max(10, Math.min(36, slotW * 0.68));

  const gridLines = [0, 0.25, 0.5, 0.75, 1]
    .map((frac) => {
      const y = padT + plotH * (1 - frac);
      const val = maxVal * frac;
      const lbl = state.chartMode === 'steps' ? fmtInt(val) : fmtCompact(val);
      return `
        <line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="var(--bd-2)" stroke-dasharray="${frac === 0 ? '' : '3 3'}" />
        <text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-size="12" fill="var(--fg-3)" class="tnum">${lbl}</text>
      `;
    })
    .join('');

  const labelStep = Math.max(1, Math.ceil(rows.length / Math.floor(plotW / (isMonthly ? 54 : 64))));

  const bars = rows
    .map((r, i) => {
      const cx = padL + i * slotW + slotW / 2;
      const x = cx - barW / 2;
      const isSelected = state.selectedPeriod === r.key;
      const isMostlyEst = r.estTot > 0 && r.exactTot === 0;
      const op = state.selectedPeriod && !isSelected ? 0.32 : isMostlyEst ? 0.75 : 1;

      let rects = '';
      if (state.chartMode === 'all') {
        const hCr = (r.cr / maxVal) * plotH;
        const hIn = (r.inp / maxVal) * plotH;
        const hOut = (r.out / maxVal) * plotH;
        const yCr = padT + plotH - hCr;
        const yIn = yCr - hIn;
        const yOut = yIn - hOut;
        rects = `
          <rect x="${x}" y="${yCr}" width="${barW}" height="${Math.max(0, hCr)}" fill="var(--c1)" rx="1" />
          <rect x="${x}" y="${yIn}" width="${barW}" height="${Math.max(0, hIn)}" fill="var(--c2)" rx="1" />
          <rect x="${x}" y="${yOut}" width="${barW}" height="${Math.max(0, hOut)}" fill="var(--c3)" rx="2" />
          ${isMostlyEst ? `<rect x="${x}" y="${yOut}" width="${barW}" height="${Math.max(0, hCr + hIn + hOut)}" fill="url(#estHatch)" rx="2" />` : ''}
        `;
      } else if (state.chartMode === 'noncached') {
        const hIn = (r.inp / maxVal) * plotH;
        const hOut = (r.out / maxVal) * plotH;
        const yIn = padT + plotH - hIn;
        const yOut = yIn - hOut;
        rects = `
          <rect x="${x}" y="${yIn}" width="${barW}" height="${Math.max(0, hIn)}" fill="var(--c2)" rx="1" />
          <rect x="${x}" y="${yOut}" width="${barW}" height="${Math.max(0, hOut)}" fill="var(--c3)" rx="2" />
          ${isMostlyEst ? `<rect x="${x}" y="${yOut}" width="${barW}" height="${Math.max(0, hIn + hOut)}" fill="url(#estHatch)" rx="2" />` : ''}
        `;
      } else {
        const hS = (r.steps / maxVal) * plotH;
        const yS = padT + plotH - hS;
        rects = `
          <rect x="${x}" y="${yS}" width="${barW}" height="${Math.max(0, hS)}" fill="var(--c4)" rx="2" />
          ${isMostlyEst ? `<rect x="${x}" y="${yS}" width="${barW}" height="${Math.max(0, hS)}" fill="url(#estHatch)" rx="2" />` : ''}
        `;
      }

      const outline = isSelected
        ? `<rect x="${x - 2}" y="${padT}" width="${barW + 4}" height="${plotH}" fill="none" stroke="var(--accent)" stroke-width="1.5" rx="3" />`
        : '';

      const showLbl = i % labelStep === 0 || i === rows.length - 1;
      const lblText = isMonthly ? r.key.slice(2) : r.key.slice(5);
      const xLbl = showLbl
        ? `<text x="${cx}" y="${padT + plotH + 22}" text-anchor="middle" font-size="12" fill="${isSelected ? 'var(--fg-1)' : 'var(--fg-3)'}" font-weight="${isSelected ? '600' : '400'}">${lblText}</text>`
        : '';

      return `
        <g class="period-bar bar-hover" data-key="${r.key}" opacity="${op}">
          <rect x="${padL + i * slotW}" y="${padT}" width="${slotW}" height="${plotH}" fill="transparent" />
          ${rects}
          ${outline}
          ${xLbl}
        </g>
      `;
    })
    .join('');

  container.innerHTML = `
    <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" style="display:block;">
      <defs>
        <pattern id="estHatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="6" stroke="var(--bg-2)" stroke-width="2" stroke-opacity="0.6" />
        </pattern>
      </defs>
      ${gridLines}
      ${bars}
    </svg>
  `;

  const tooltip = document.getElementById('tooltip');
  container.querySelectorAll('.period-bar').forEach((g) => {
    const r = map[g.dataset.key];
    g.addEventListener('mouseenter', (e) => {
      const totIn = r.inp + r.cr;
      const tot = totIn + r.out;
      const hit = totIn > 0 ? ((r.cr / totIn) * 100).toFixed(1) : '0.0';
      const note =
        r.estTot > 0 && r.exactTot === 0
          ? ' <span style="color:var(--warning)">(Legacy Est.)</span>'
          : r.estTot > 0
            ? ' <span style="color:var(--fg-3)">(Exact + Est.)</span>'
            : '';
      tooltip.innerHTML = `
        <div style="font-weight:600;">${r.key}${note}</div>
        <div class="tooltip-grid tnum">
          <span class="label-muted">Total:</span><span class="r" style="font-weight:600;">${fmtCompact(tot)}</span>
          <span class="label-muted">Cache Read:</span><span class="r">${fmtCompact(r.cr)} (${hit}%)</span>
          <span class="label-muted">Uncached In:</span><span class="r">${fmtCompact(r.inp)}</span>
          <span class="label-muted">Output:</span><span class="r">${fmtCompact(r.out)}</span>
          <span class="label-muted">Thinking:</span><span class="r">${fmtCompact(r.think)}</span>
          <span class="label-muted">Model Calls:</span><span class="r">${fmtInt(r.steps)}</span>
        </div>
      `;
      tooltip.classList.remove('hidden');
      moveTooltip(e);
    });
    g.addEventListener('mousemove', moveTooltip);
    g.addEventListener('mouseleave', () => tooltip.classList.add('hidden'));
    g.addEventListener('click', () => {
      state.selectedPeriod = state.selectedPeriod === r.key ? null : r.key;
      state.showAllConvs = false;
      render();
    });
  });
}

function moveTooltip(e) {
  const tooltip = document.getElementById('tooltip');
  const pad = 14;
  let x = e.clientX + pad;
  let y = e.clientY + pad;
  const rect = tooltip.getBoundingClientRect();
  if (x + rect.width > window.innerWidth - 8) x = e.clientX - rect.width - pad;
  if (y + rect.height > window.innerHeight - 8) y = e.clientY - rect.height - pad;
  tooltip.style.left = Math.max(8, x) + 'px';
  tooltip.style.top = Math.max(8, y) + 'px';
}

function renderComposition(buckets) {
  let inp = 0, cr = 0, out = 0, think = 0, mainTok = 0, subTok = 0, exactTot = 0, estTot = 0;
  const projTotals = {};
  for (const b of buckets) {
    const c = DATA.convs[b[0]];
    const tot = b[3] + b[4] + b[5];
    inp += b[3]; cr += b[4]; out += b[5]; think += b[6];
    if (c && c[2] === 1) subTok += tot; else mainTok += tot;
    if (c && c[11] === 1) estTot += tot; else exactTot += tot;
    if (c) {
      const p = c[12] || 'No Project / General';
      projTotals[p] = (projTotals[p] || 0) + tot;
    }
  }
  const total = inp + cr + out;
  const totalIn = inp + cr;
  const hitPct = totalIn > 0 ? ((cr / totalIn) * 100).toFixed(1) : '0.0';

  const size = 168, r = 60, cx = size / 2, cy = size / 2, circ = 2 * Math.PI * r;
  const segs = [
    { val: cr, color: 'var(--c1)' },
    { val: inp, color: 'var(--c2)' },
    { val: out, color: 'var(--c3)' },
  ];
  let offset = 0;
  const arcs = total > 0
    ? segs
        .map((s) => {
          const len = (s.val / total) * circ;
          const arc = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${s.color}" stroke-width="20" stroke-dasharray="${len} ${circ - len}" stroke-dashoffset="${-offset}" transform="rotate(-90 ${cx} ${cy})" />`;
          offset += len;
          return arc;
        })
        .join('')
    : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--bd-1)" stroke-width="20" />`;

  document.getElementById('donutContainer').innerHTML = `
    <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      ${arcs}
      <text x="${cx}" y="${cy - 4}" text-anchor="middle" font-size="20" font-weight="700" fill="var(--fg-1)" class="tnum">${hitPct}%</text>
      <text x="${cx}" y="${cy + 16}" text-anchor="middle" font-size="12" fill="var(--fg-3)">Cache Hit</text>
    </svg>
  `;

  const mainPct = total > 0 ? ((mainTok / total) * 100).toFixed(1) : '0.0';
  const subPct = total > 0 ? ((subTok / total) * 100).toFixed(1) : '0.0';
  const topProj = Object.entries(projTotals).sort((a, b) => b[1] - a[1])[0];

  document.getElementById('compositionStats').innerHTML = `
    <div>
      <div class="stat-row">
        <span class="label-muted">Main Chats vs Subagents</span>
        <span class="tnum">${mainPct}% / ${subPct}%</span>
      </div>
      <div class="split-bar">
        <div style="width:${mainPct}%;background:var(--c2)"></div>
        <div style="width:${subPct}%;background:var(--c5)"></div>
      </div>
      <div class="stat-row label-muted tnum">
        <span>Main: ${fmtCompact(mainTok)}</span>
        <span>Sub: ${fmtCompact(subTok)}</span>
      </div>
    </div>
    <div class="stat-row">
      <span class="label-muted">Top Project</span>
      <span class="tnum" style="font-weight:500;max-width:62%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${topProj ? `${esc(topProj[0])} (${fmtCompact(topProj[1])})` : '—'}</span>
    </div>
    <div class="stat-row">
      <span class="label-muted">Exact vs Legacy Est.</span>
      <span class="tnum" style="font-weight:500;">${fmtCompact(exactTot)} / ${fmtCompact(estTot)}</span>
    </div>
    <div class="stat-row">
      <span class="label-muted">Thinking Share of Output</span>
      <span class="tnum" style="font-weight:500;">${out > 0 ? `${((think / out) * 100).toFixed(1)}%` : '—'}</span>
    </div>
  `;
}

function renderProjectBreakdown() {
  const scoped = getFilteredBuckets({ ignoreProject: true, ignoreConv: true });
  const map = {};
  let grand = 0;

  for (const b of scoped) {
    const c = DATA.convs[b[0]];
    if (!c) continue;
    const p = c[12] || 'No Project / General';
    if (!map[p]) {
      map[p] = { project: p, inp: 0, cr: 0, out: 0, steps: 0, total: 0, mainIds: new Set(), subIds: new Set(), exactTot: 0, estTot: 0 };
    }
    const tot = b[3] + b[4] + b[5];
    map[p].inp += b[3];
    map[p].cr += b[4];
    map[p].out += b[5];
    map[p].steps += b[7];
    map[p].total += tot;
    if (c[2] === 1) map[p].subIds.add(c[0]);
    else map[p].mainIds.add(c[0]);
    if (c[11] === 1) map[p].estTot += tot;
    else map[p].exactTot += tot;
    grand += tot;
  }

  const allRows = Object.values(map).sort((a, b) => b.total - a.total);
  document.getElementById('projectCountBadge').textContent = `${allRows.length} projects`;

  const toggleBtn = document.getElementById('toggleAllProjectsBtn');
  if (allRows.length > 10) {
    toggleBtn.classList.remove('hidden');
    toggleBtn.textContent = state.showAllProjects ? 'Show Top 10' : `Show All (${allRows.length})`;
  } else {
    toggleBtn.classList.add('hidden');
  }

  const rows = state.showAllProjects ? allRows : allRows.slice(0, 10);
  const container = document.getElementById('projectBreakdown');
  if (rows.length === 0) {
    container.innerHTML = '<div class="empty-state">No project usage in this filter window.</div>';
    return;
  }

  const maxTotal = rows[0].total || 1;
  container.innerHTML = rows
    .map((r, idx) => {
      const sel = state.project !== 'all' && state.project.toLowerCase() === r.project.toLowerCase();
      const dim = state.project !== 'all' && !sel;
      const pct = grand > 0 ? ((r.total / grand) * 100).toFixed(1) : '0.0';
      const hit = r.inp + r.cr > 0 ? ((r.cr / (r.inp + r.cr)) * 100).toFixed(0) : '0';
      const wCr = (r.cr / maxTotal) * 100;
      const wIn = (r.inp / maxTotal) * 100;
      const wOut = (r.out / maxTotal) * 100;
      const dot = SERIES_COLORS[idx % SERIES_COLORS.length];
      const sessLbl = r.subIds.size > 0
        ? `${r.mainIds.size} chats · ${r.subIds.size} sub`
        : `${r.mainIds.size} chats`;
      const estOnly = r.estTot > 0 && r.exactTot === 0;

      return `
        <div class="model-row ${sel ? 'selected' : ''} ${dim ? 'dimmed' : ''}" data-project="${esc(r.project)}">
          <div class="model-row-top">
            <span class="model-name">
              <span class="label-muted tnum" style="min-width:22px;">#${idx + 1}</span>
              <span class="dot" style="background:${dot}"></span>
              <span>${esc(r.project)}</span>
              ${estOnly ? '<span class="badge badge-warn">Est.</span>' : ''}
              <span class="label-muted tnum">(${sessLbl} · ${fmtInt(r.steps)} calls)</span>
            </span>
            <span class="model-nums tnum">
              <span class="hide-sm">In: ${fmtCompact(r.inp)}</span>
              <span class="hide-sm">Cache: ${fmtCompact(r.cr)} (${hit}%)</span>
              <span class="hide-sm">Out: ${fmtCompact(r.out)}</span>
              <span style="color:var(--fg-1);font-weight:600;">${estOnly ? '~' : ''}${fmtCompact(r.total)} <span class="label-muted" style="font-weight:400;">(${pct}%)</span></span>
            </span>
          </div>
          <div class="model-bar" style="${estOnly ? 'opacity:0.7;' : ''}">
            <div style="width:${wCr}%;background:var(--c1)"></div>
            <div style="width:${wIn}%;background:var(--c2)"></div>
            <div style="width:${wOut}%;background:var(--c3)"></div>
          </div>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('.model-row').forEach((row) => {
    row.addEventListener('click', () => {
      const p = row.dataset.project;
      state.project = state.project === p ? 'all' : p;
      state.conversationId = null;
      state.showAllConvs = false;
      render();
    });
  });
}

function renderModelBreakdown() {
  const scoped = getFilteredBuckets({ ignoreModel: true });
  const map = {};
  let grand = 0;
  for (const b of scoped) {
    const c = DATA.convs[b[0]];
    const m = b[2];
    if (!map[m]) map[m] = { model: m, inp: 0, cr: 0, out: 0, steps: 0, total: 0, isEst: c ? c[11] : 0 };
    map[m].inp += b[3];
    map[m].cr += b[4];
    map[m].out += b[5];
    map[m].steps += b[7];
    map[m].total += b[3] + b[4] + b[5];
    grand += b[3] + b[4] + b[5];
  }
  const rows = Object.values(map).sort((a, b) => b.total - a.total);
  document.getElementById('modelCountBadge').textContent = `${rows.length} entries`;

  const container = document.getElementById('modelBreakdown');
  if (rows.length === 0) {
    container.innerHTML = '<div class="empty-state">No model usage in this filter window.</div>';
    return;
  }

  const maxTotal = rows[0].total || 1;
  container.innerHTML = rows
    .map((r, idx) => {
      const sel = state.model === r.model;
      const dim = state.model !== 'all' && !sel;
      const pct = grand > 0 ? ((r.total / grand) * 100).toFixed(1) : '0.0';
      const hit = r.inp + r.cr > 0 ? ((r.cr / (r.inp + r.cr)) * 100).toFixed(0) : '0';
      const wCr = (r.cr / maxTotal) * 100;
      const wIn = (r.inp / maxTotal) * 100;
      const wOut = (r.out / maxTotal) * 100;
      const dot = SERIES_COLORS[idx % SERIES_COLORS.length];

      return `
        <div class="model-row ${sel ? 'selected' : ''} ${dim ? 'dimmed' : ''}" data-model="${esc(r.model)}">
          <div class="model-row-top">
            <span class="model-name">
              <span class="dot" style="background:${dot}"></span>
              <span>${esc(prettyModel(r.model))}</span>
              ${r.isEst ? '<span class="badge badge-warn">Est.</span>' : ''}
              <span class="label-muted tnum">(${fmtInt(r.steps)} calls)</span>
            </span>
            <span class="model-nums tnum">
              <span class="hide-sm">In: ${fmtCompact(r.inp)}</span>
              <span class="hide-sm">Cache: ${fmtCompact(r.cr)} (${hit}%)</span>
              <span class="hide-sm">Out: ${fmtCompact(r.out)}</span>
              <span style="color:var(--fg-1);font-weight:600;">${r.isEst ? '~' : ''}${fmtCompact(r.total)} <span class="label-muted" style="font-weight:400;">(${pct}%)</span></span>
            </span>
          </div>
          <div class="model-bar" style="${r.isEst ? 'opacity:0.7;' : ''}">
            <div style="width:${wCr}%;background:var(--c1)"></div>
            <div style="width:${wIn}%;background:var(--c2)"></div>
            <div style="width:${wOut}%;background:var(--c3)"></div>
          </div>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('.model-row').forEach((row) => {
    row.addEventListener('click', () => {
      const m = row.dataset.model;
      state.model = state.model === m ? 'all' : m;
      render();
    });
  });
}

function renderConversations() {
  const filtered = getFilteredConvs(false);
  filtered.sort((a, b) => {
    switch (state.sort) {
      case 'uncached': return b[6] - a[6];
      case 'cache': return b[7] - a[7];
      case 'output': return b[8] - a[8];
      case 'steps': return b[5] - a[5];
      case 'recent': return (b[4] || '').localeCompare(a[4] || '');
      case 'oldest': return (a[3] || '9999').localeCompare(b[3] || '9999');
      default: return b[6] + b[7] + b[8] - (a[6] + a[7] + a[8]);
    }
  });

  const limit = state.showAllConvs ? filtered.length : 30;
  const visible = filtered.slice(0, limit);
  document.getElementById('convCountSubtitle').textContent =
    `Showing ${visible.length} of ${filtered.length} matching sessions (click row for details, or Focus to filter entire dashboard)`;
  document.getElementById('loadMoreWrap').classList.toggle('hidden', filtered.length <= limit);

  const tbody = document.getElementById('convTableBody');
  if (visible.length === 0) {
    tbody.innerHTML = '<tr><td colspan="9" class="empty-state">No conversations match your filters.</td></tr>';
    return;
  }

  tbody.innerHTML = visible
    .map((c) => {
      const [id, title, sub, , last, steps, inp, cr, out, , models, isEst, proj] = c;
      const tot = inp + cr + out;
      const t = isEst ? '~' : '';
      const isFocused = state.conversationId === id;
      return `
        <tr data-id="${esc(id)}">
          <td>
            <div style="display:flex;align-items:center;gap:6px;">
              ${isEst ? '<span class="badge badge-warn">Est.</span>' : ''}
              ${sub ? '<span class="badge">Sub</span>' : ''}
              <span class="conv-title">${esc(title)}</span>
            </div>
            <div class="conv-meta mono">${esc(id.slice(0, 8))} · ${esc(models.slice(0, 2).map(prettyModel).join(', '))}${models.length > 2 ? ` +${models.length - 2}` : ''}</div>
          </td>
          <td style="max-width:150px;">
            <span class="badge proj-chip" data-proj="${esc(proj || 'No Project / General')}" style="max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;" title="Filter by project: ${esc(proj || 'No Project / General')}">${esc(proj || 'No Project / General')}</span>
          </td>
          <td class="tnum" style="color:var(--fg-2);white-space:nowrap;">${esc(last || '—')}</td>
          <td class="num tnum" style="color:var(--fg-2);">${t}${fmtInt(steps)}</td>
          <td class="num tnum">${t}${fmtCompact(inp)}</td>
          <td class="num tnum" style="color:var(--fg-2);">${t}${fmtCompact(cr)}</td>
          <td class="num tnum">${t}${fmtCompact(out)}</td>
          <td class="num tnum" style="font-weight:600;">${t}${fmtCompact(tot)}</td>
          <td class="num">
            <button class="btn focus-conv-btn ${isFocused ? 'btn-primary' : ''}" data-focus-id="${esc(id)}" style="padding:3px 8px;">${isFocused ? 'Focused' : 'Focus'}</button>
          </td>
        </tr>
      `;
    })
    .join('');

  tbody.querySelectorAll('.proj-chip').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const p = el.dataset.proj;
      state.project = state.project === p ? 'all' : p;
      state.conversationId = null;
      state.showAllConvs = false;
      render();
    });
  });

  tbody.querySelectorAll('.focus-conv-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.focusId;
      state.conversationId = state.conversationId === id ? null : id;
      state.granularity = state.conversationId ? 'day' : 'month';
      state.selectedPeriod = null;
      render();
    });
  });

  tbody.querySelectorAll('tr[data-id]').forEach((tr) => {
    tr.addEventListener('click', () => openDetailModal(convById[tr.dataset.id]));
  });
}

function openDetailModal(c) {
  if (!c) return;
  const [id, title, sub, first, last, steps, inp, cr, out, think, models, isEst, proj, parentId, uiSteps] = c;
  const totalIn = inp + cr;
  const tot = totalIn + out;
  const hit = totalIn > 0 ? ((cr / totalIn) * 100).toFixed(1) : '0.0';
  const t = isEst ? '~' : '';
  const isFocused = state.conversationId === id;

  document.getElementById('modalBadges').innerHTML = `
    <span class="badge">${sub ? 'Subagent Session' : 'Main Conversation'}</span>
    <span class="badge">${esc(proj || 'No Project / General')}</span>
    ${isEst
      ? `<span class="badge badge-warn">Legacy .pb Estimate (${fmtInt(uiSteps || 0)} UI steps)</span>`
      : '<span class="badge badge-ok">Exact Log</span>'}
  `;
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalBody').innerHTML = `
    <div style="display:flex;flex-wrap:wrap;gap:8px;">
      <button id="modalFocusChatBtn" class="btn btn-primary">${isFocused ? 'Unfocus This Chat' : 'Focus Dashboard on This Chat'}</button>
      <button id="modalFilterProjBtn" class="btn">Filter by Project: ${esc(proj || 'No Project / General')}</button>
    </div>
    ${isEst ? `<div class="modal-box" style="border-color:var(--warning);color:var(--fg-2);">Encrypted pre-June-2026 <span class="mono">.pb</span> chat. Estimated at ~${fmtInt(DATA.meta.calibTokensPerUiStep)} tokens/UI step across its ${fmtInt(uiSteps || 0)} recorded steps.</div>` : ''}
    <div class="modal-grid tnum">
      <div class="modal-box"><div class="label-muted">Total Tokens</div><div style="font-size:16px;font-weight:700;margin-top:2px;">${t}${fmtInt(tot)}</div></div>
      <div class="modal-box"><div class="label-muted">Model Calls</div><div style="font-size:16px;font-weight:700;margin-top:2px;">${t}${fmtInt(steps)}</div></div>
      <div class="modal-box"><div class="label-muted">Uncached Input</div><div style="font-weight:600;margin-top:2px;">${t}${fmtInt(inp)}</div></div>
      <div class="modal-box"><div class="label-muted">Cache Read (${hit}%)</div><div style="font-weight:600;margin-top:2px;">${t}${fmtInt(cr)}</div></div>
      <div class="modal-box"><div class="label-muted">Output (Think / Visible)</div><div style="font-weight:600;margin-top:2px;">${t}${fmtInt(out)} <span class="label-muted" style="font-weight:400;">(${t}${fmtCompact(think)} / ${t}${fmtCompact(Math.max(0, out - think))})</span></div></div>
      <div class="modal-box"><div class="label-muted">Active Dates</div><div style="font-weight:600;margin-top:2px;">${esc(first === last ? first : `${first} → ${last}`)}</div></div>
    </div>
    <div>
      <div class="label-muted" style="margin-bottom:5px;">Models Used</div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;">
        ${models.map((m) => `<span class="badge mono">${esc(prettyModel(m))}</span>`).join('')}
      </div>
    </div>
    ${parentId ? `<div><div class="label-muted" style="margin-bottom:5px;">Parent Conversation</div><div class="modal-box mono">${esc(parentId)}</div></div>` : ''}
    <div>
      <div class="label-muted" style="margin-bottom:5px;">Conversation ID</div>
      <div class="modal-box" style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <span class="mono" style="overflow:hidden;text-overflow:ellipsis;">${esc(id)}</span>
        <button id="copyIdBtn" class="btn" style="padding:3px 8px;">Copy</button>
      </div>
    </div>
  `;

  const close = () => document.getElementById('detailModal').classList.add('hidden');
  document.getElementById('modalFocusChatBtn').addEventListener('click', () => {
    state.conversationId = isFocused ? null : id;
    state.granularity = state.conversationId ? 'day' : 'month';
    state.selectedPeriod = null;
    close();
    render();
  });
  document.getElementById('modalFilterProjBtn').addEventListener('click', () => {
    state.project = proj || 'No Project / General';
    state.conversationId = null;
    state.showAllConvs = false;
    close();
    render();
  });
  document.getElementById('copyIdBtn').addEventListener('click', (e) => {
    navigator.clipboard?.writeText(id);
    e.target.textContent = 'Copied!';
    setTimeout(() => { e.target.textContent = 'Copy'; }, 1200);
  });
  document.getElementById('detailModal').classList.remove('hidden');
}

function exportCsv() {
  const rows = getFilteredConvs(false);
  const header = ['conversation_id', 'project', 'data_source', 'type', 'first_date', 'last_date', 'model_calls', 'uncached_input', 'cache_read', 'output', 'thinking', 'total', 'models', 'title'];
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [
    header.join(','),
    ...rows.map((c) =>
      [c[0], c[12] || 'No Project / General', c[11] ? 'legacy_pb_estimated' : 'exact', c[2] ? 'subagent' : 'main', c[3], c[4], c[5], c[6], c[7], c[8], c[9], c[6] + c[7] + c[8], c[10].join('; '), c[1]]
        .map(q)
        .join(',')
    ),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `antigravity-token-usage-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function render() {
  if (!DATA) return;
  updateControlStyles();
  const scoped = getFilteredBuckets();
  const timelineBuckets = getFilteredBuckets({ ignorePeriod: true });
  const convs = getFilteredConvs(false);
  renderKPIs(scoped, convs);
  renderTimeline(timelineBuckets);
  renderComposition(scoped);
  renderProjectBreakdown();
  renderModelBreakdown();
  renderConversations();
}

function initStaticControls(app) {
  const ranges = [
    { id: 'all', label: "All Time (Nov '25–Dec '26)" },
    { id: '2026-H2', label: "Jun–Dec '26 (Exact)" },
    { id: 'legacy', label: "Nov '25–May '26 (Legacy)" },
    { id: '30d', label: 'Last 30d' },
    { id: '7d', label: 'Last 7d' },
  ];
  const rp = document.getElementById('rangePills');
  rp.innerHTML = ranges.map((r) => `<button class="pill range-pill" data-range="${r.id}">${r.label}</button>`).join('');
  rp.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-range]');
    if (!btn) return;
    state.range = btn.dataset.range;
    state.selectedPeriod = null;
    state.granularity = state.range === '7d' || state.range === '30d' ? 'day' : 'month';
    if (state.range === 'legacy' && !state.includeLegacy) {
      state.includeLegacy = true;
      document.getElementById('legacyToggle').checked = true;
    }
    render();
  });

  const sp = document.getElementById('sessionPills');
  sp.innerHTML = [
    { id: 'all', label: 'All' },
    { id: 'main', label: 'Main' },
    { id: 'sub', label: 'Subagents' },
  ]
    .map((s) => `<button class="pill session-pill" data-session="${s.id}">${s.label}</button>`)
    .join('');
  sp.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-session]');
    if (!btn) return;
    state.session = btn.dataset.session;
    render();
  });

  const gp = document.getElementById('granularityPills');
  gp.innerHTML = [
    { id: 'month', label: 'Monthly' },
    { id: 'day', label: 'Daily' },
  ]
    .map((g) => `<button class="pill gran-pill" data-gran="${g.id}">${g.label}</button>`)
    .join('');
  gp.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-gran]');
    if (!btn) return;
    state.granularity = btn.dataset.gran;
    state.selectedPeriod = null;
    render();
  });

  const cmp = document.getElementById('chartModePills');
  cmp.innerHTML = [
    { id: 'all', label: 'All Tokens' },
    { id: 'noncached', label: 'Uncached + Out' },
    { id: 'steps', label: 'Calls' },
  ]
    .map((m) => `<button class="pill mode-pill" data-mode="${m.id}">${m.label}</button>`)
    .join('');
  cmp.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mode]');
    if (!btn) return;
    state.chartMode = btn.dataset.mode;
    render();
  });

  document.getElementById('projectSelect').addEventListener('change', (e) => {
    state.project = e.target.value;
    state.conversationId = null;
    state.showAllConvs = false;
    render();
  });
  document.getElementById('modelSelect').addEventListener('change', (e) => {
    state.model = e.target.value;
    render();
  });
  document.getElementById('legacyToggle').addEventListener('change', (e) => {
    state.includeLegacy = e.target.checked;
    if (!state.includeLegacy && state.model === 'legacy-pb-estimated') state.model = 'all';
    render();
  });
  document.getElementById('searchInput').addEventListener('input', (e) => {
    state.search = e.target.value;
    state.showAllConvs = false;
    renderConversations();
  });
  document.getElementById('sortSelect').addEventListener('change', (e) => {
    state.sort = e.target.value;
    renderConversations();
  });
  document.getElementById('resetBtn').addEventListener('click', () => {
    state.range = 'all';
    state.session = 'all';
    state.project = 'all';
    state.model = 'all';
    state.conversationId = null;
    state.selectedPeriod = null;
    state.granularity = 'month';
    state.includeLegacy = true;
    document.getElementById('legacyToggle').checked = true;
    state.search = '';
    document.getElementById('searchInput').value = '';
    render();
  });
  document.getElementById('clearPeriodBtn').addEventListener('click', () => {
    state.selectedPeriod = null;
    render();
  });
  document.getElementById('clearConvBtn').addEventListener('click', () => {
    state.conversationId = null;
    state.granularity = state.range === '7d' || state.range === '30d' ? 'day' : 'month';
    render();
  });
  document.getElementById('toggleAllProjectsBtn').addEventListener('click', () => {
    state.showAllProjects = !state.showAllProjects;
    renderProjectBreakdown();
  });
  document.getElementById('loadMoreBtn').addEventListener('click', () => {
    state.showAllConvs = true;
    renderConversations();
  });
  document.getElementById('exportCsvBtn').addEventListener('click', exportCsv);

  const modal = document.getElementById('detailModal');
  document.getElementById('closeModalBtn').addEventListener('click', () => modal.classList.add('hidden'));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.classList.add('hidden');
  });

  const refreshBtn = document.getElementById('refreshBtn');
  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    refreshBtn.textContent = 'Scanning...';
    try {
      const res = await app.callServerTool({ name: 'refresh_token_usage', arguments: {} });
      if (res?.structuredContent) applyData(res.structuredContent);
    } catch (err) {
      document.getElementById('subtitle').textContent = `Refresh failed: ${err?.message || err}`;
    } finally {
      refreshBtn.disabled = false;
      refreshBtn.textContent = 'Refresh Live';
    }
  });

  const wireBannerLinks = (banner, relUrl) => {
    const openRelBtn = document.getElementById('openRelBtn');
    if (openRelBtn) {
      const canOpen = Boolean(app.getHostCapabilities()?.openLinks);
      if (!canOpen) {
        openRelBtn.classList.add('hidden');
      } else {
        openRelBtn.addEventListener('click', () => app.openLink({ url: relUrl }));
      }
    }
    document.getElementById('closeBannerBtn')?.addEventListener('click', () => {
      if (reloadCountdownTimer) {
        clearInterval(reloadCountdownTimer);
        reloadCountdownTimer = null;
      }
      banner.classList.add('hidden');
    });
  };

  triggerAutoReloadFn = ({ targetVersion, currentVersion, titleHtml, releaseUrl }) => {
    const banner = document.getElementById('updateBanner');
    const relUrl = releaseUrl || 'https://github.com/tawfeekkamel/antigravity-token-usage/releases';
    if (reloadCountdownTimer) {
      clearInterval(reloadCountdownTimer);
      reloadCountdownTimer = null;
    }

    let secondsLeft = 3;
    banner.style.borderColor = 'var(--accent)';
    banner.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:3px;min-width:0;">
        <div>${titleHtml}</div>
        <div id="reloadStatusMsg" class="label-muted">Restarting plugin server automatically in <strong>${secondsLeft}s</strong> to load v${esc(targetVersion)}...</div>
      </div>
      <div style="display:flex;gap:6px;align-items:center;flex-shrink:0;">
        <button id="reloadNowBtn" class="btn btn-primary">Restart Now</button>
        <button id="cancelReloadBtn" class="btn">Cancel</button>
        <button id="openRelBtn" class="btn">Release Notes</button>
        <button id="closeBannerBtn" class="btn">&times;</button>
      </div>
    `;
    banner.classList.remove('hidden');
    wireBannerLinks(banner, relUrl);

    let reloading = false;
    const performReload = async () => {
      if (reloading) return;
      reloading = true;
      if (reloadCountdownTimer) {
        clearInterval(reloadCountdownTimer);
        reloadCountdownTimer = null;
      }
      const reloadNowBtn = document.getElementById('reloadNowBtn');
      const cancelBtn = document.getElementById('cancelReloadBtn');
      const msgEl = document.getElementById('reloadStatusMsg');
      if (reloadNowBtn) {
        reloadNowBtn.disabled = true;
        reloadNowBtn.textContent = 'Restarting...';
      }
      if (cancelBtn) cancelBtn.disabled = true;
      if (msgEl) msgEl.textContent = `Restarting plugin server to load v${targetVersion}...`;

      try {
        const res = await app.callServerTool({ name: 'reload_plugin', arguments: {} });
        const rl = res?.structuredContent || {};
        if (!rl.ok) {
          throw new Error(rl.error || 'Server hot-reload unavailable');
        }
        const ver = rl.runningVersion || targetVersion || currentVersion;
        document.getElementById('versionBadge').textContent = `v${ver}`;

        // Refresh dashboard data from the newly reloaded server module
        try {
          const refRes = await app.callServerTool({ name: 'refresh_token_usage', arguments: {} });
          if (refRes?.structuredContent?.convs) {
            ingestData(refRes.structuredContent);
          }
        } catch {}

        banner.style.borderColor = 'var(--success)';
        const detail = rl.routerRestartRequired
          ? 'New server tools were added — restart <strong>token-usage_token-usage</strong> in MCP Servers settings to expose them.'
          : rl.uiChanged
          ? 'Server reloaded live! Close and reopen the <strong>Token Usage</strong> tab to load the updated UI.'
          : 'Plugin server restarted live — you are now running the latest version.';
        banner.innerHTML = `
          <div style="display:flex;flex-direction:column;gap:3px;min-width:0;">
            <div><strong style="color:var(--success);">Loaded v${esc(ver)}!</strong></div>
            <div class="label-muted">${detail}</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;flex-shrink:0;">
            <button id="openRelBtn" class="btn">Release Notes</button>
            <button id="closeBannerBtn" class="btn">&times;</button>
          </div>
        `;
        wireBannerLinks(banner, relUrl);
      } catch (err) {
        banner.style.borderColor = 'var(--warning)';
        banner.innerHTML = `
          <div style="display:flex;flex-direction:column;gap:3px;min-width:0;">
            <div><strong style="color:var(--warning);">v${esc(targetVersion)} is installed on disk</strong></div>
            <div class="label-muted">Auto-restart isn't supported by the currently running server (${esc(err?.message || 'restart required')}). Restart <strong>token-usage_token-usage</strong> in MCP Servers settings (or reopen Antigravity) to finish activating.</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;flex-shrink:0;">
            <button id="openRelBtn" class="btn">Release Notes</button>
            <button id="closeBannerBtn" class="btn">&times;</button>
          </div>
        `;
        wireBannerLinks(banner, relUrl);
      }
    };

    document.getElementById('reloadNowBtn')?.addEventListener('click', performReload);
    document.getElementById('cancelReloadBtn')?.addEventListener('click', () => {
      if (reloadCountdownTimer) {
        clearInterval(reloadCountdownTimer);
        reloadCountdownTimer = null;
      }
      const msgEl = document.getElementById('reloadStatusMsg');
      if (msgEl) {
        msgEl.textContent = `Auto-restart cancelled. Click Restart Now anytime to load v${targetVersion}.`;
      }
      const cancelBtn = document.getElementById('cancelReloadBtn');
      if (cancelBtn) cancelBtn.classList.add('hidden');
    });

    reloadCountdownTimer = setInterval(() => {
      secondsLeft -= 1;
      if (secondsLeft <= 0) {
        performReload();
      } else {
        const msgEl = document.getElementById('reloadStatusMsg');
        if (msgEl) {
          msgEl.innerHTML = `Restarting plugin server automatically in <strong>${secondsLeft}s</strong> to load v${esc(targetVersion)}...`;
        }
      }
    }, 1000);
  };

  const checkUpdateBtn = document.getElementById('checkUpdateBtn');
  checkUpdateBtn.addEventListener('click', async () => {
    checkUpdateBtn.disabled = true;
    checkUpdateBtn.textContent = 'Checking...';
    const banner = document.getElementById('updateBanner');
    try {
      const res = await app.callServerTool({ name: 'check_for_updates', arguments: {} });
      const info = res?.structuredContent || {};
      const relUrl = info.releaseUrl || 'https://github.com/tawfeekkamel/antigravity-token-usage/releases';
      const targetTag = info.latestVersion ? `v${info.latestVersion}` : '';

      if (info.error && !info.reloadRequired) {
        banner.style.borderColor = 'var(--warning)';
        banner.innerHTML = `
          <span>Could not check GitHub Releases: ${esc(info.error)}</span>
          <div style="display:flex;gap:6px;align-items:center;">
            <button id="openRelBtn" class="btn">Open Releases</button>
            <button id="closeBannerBtn" class="btn">&times;</button>
          </div>
        `;
        wireBannerLinks(banner, relUrl);
        banner.classList.remove('hidden');
      } else if (info.reloadRequired) {
        const pendingVer = info.pendingVersion || info.diskVersion || info.latestVersion || 'latest';
        triggerAutoReloadFn({
          targetVersion: pendingVer,
          currentVersion: info.currentVersion || '1.2.2',
          titleHtml: `<strong style="color:var(--accent);">Update v${esc(pendingVer)} is already installed</strong> <span class="label-muted">(running v${esc(info.currentVersion)})</span>`,
          releaseUrl: relUrl,
        });
      } else if (info.updateAvailable) {
        banner.style.borderColor = 'var(--accent)';
        banner.innerHTML = `
          <div style="display:flex;flex-direction:column;gap:3px;min-width:0;">
            <div><strong style="color:var(--accent);">Update available: v${esc(info.latestVersion)}</strong> <span class="label-muted">(installed: v${esc(info.currentVersion)})</span></div>
            <div class="label-muted">Click <strong>Update Now</strong> to download and install the latest version automatically.</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;flex-shrink:0;">
            <button id="installUpdateBtn" class="btn btn-primary">Update Now</button>
            <button id="openRelBtn" class="btn">Release Notes</button>
            <button id="closeBannerBtn" class="btn">&times;</button>
          </div>
        `;
        wireBannerLinks(banner, relUrl);
        banner.classList.remove('hidden');

        const installBtn = document.getElementById('installUpdateBtn');
        installBtn.addEventListener('click', async () => {
          installBtn.disabled = true;
          installBtn.textContent = 'Updating...';
          try {
            const upRes = await app.callServerTool({
              name: 'install_update',
              arguments: targetTag ? { tag: targetTag } : {},
            });
            const up = upRes?.structuredContent || {};
            if (!up.ok) {
              throw new Error(up.error || 'Unknown update error');
            }
            const ver = up.installedVersion || info.latestVersion || 'latest';
            document.getElementById('versionBadge').textContent = `v${ver}`;
            triggerAutoReloadFn({
              targetVersion: ver,
              currentVersion: info.currentVersion || '1.2.2',
              titleHtml: `<strong style="color:var(--success);">Updated to v${esc(ver)}!</strong> <span class="label-muted">(via ${esc(up.method || 'auto')})</span>`,
              releaseUrl: relUrl,
            });
          } catch (upErr) {
            installBtn.disabled = false;
            installBtn.textContent = 'Retry Update';
            banner.style.borderColor = 'var(--warning)';
            const msgEl = banner.querySelector('.label-muted');
            if (msgEl) msgEl.textContent = `Update failed: ${upErr?.message || upErr}`;
          }
        });
      } else {
        banner.style.borderColor = 'var(--success)';
        banner.innerHTML = `
          <div><strong style="color:var(--success);">Up to date</strong> <span class="label-muted">(v${esc(info.currentVersion || '1.2.2')} is the latest release)</span></div>
          <div style="display:flex;gap:6px;align-items:center;">
            <button id="openRelBtn" class="btn">Releases</button>
            <button id="closeBannerBtn" class="btn">&times;</button>
          </div>
        `;
        wireBannerLinks(banner, relUrl);
        banner.classList.remove('hidden');
      }
    } catch (err) {
      banner.style.borderColor = 'var(--warning)';
      banner.innerHTML = `<span>Update check failed: ${esc(err?.message || err)}</span><button id="closeBannerBtn" class="btn">&times;</button>`;
      banner.classList.remove('hidden');
      document.getElementById('closeBannerBtn')?.addEventListener('click', () => banner.classList.add('hidden'));
    } finally {
      checkUpdateBtn.disabled = false;
      checkUpdateBtn.textContent = 'Check Updates';
    }
  });

  window.addEventListener('resize', () => {
    if (DATA) renderTimeline(getFilteredBuckets({ ignorePeriod: true }));
  });
}

// Connect via MCP Apps SDK
const app = new App({ name: 'Token Usage', version: '1.2.2' }, {});
initStaticControls(app);

// Register handlers BEFORE connecting so no notifications are missed
app.ontoolinput = () => {
  if (!DATA) {
    document.getElementById('loadingBox').textContent = 'Scanning local Antigravity conversation logs...';
  }
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    applyData(result.structuredContent);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function boot() {
  window.addEventListener('error', (ev) => {
    if (!DATA) {
      document.getElementById('loadingBox').textContent = `UI error: ${ev.message}`;
    }
  });
  try {
    await app.connect();
    const ctx = app.getHostContext();
    if (ctx?.theme) {
      applyDocumentTheme(ctx.theme);
      document.documentElement.dataset.theme = ctx.theme;
    }
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

    const caps = app.getHostCapabilities();
    if (!caps?.serverTools) {
      document.getElementById('refreshBtn').classList.add('hidden');
      document.getElementById('checkUpdateBtn').classList.add('hidden');
    } else {
      setTimeout(async () => {
        if (DATA) return;
        try {
          const res = await app.callServerTool({ name: 'refresh_token_usage', arguments: {} });
          if (res?.structuredContent) applyData(res.structuredContent);
        } catch (err) {
          if (!DATA) {
            document.getElementById('loadingBox').textContent = `Could not load usage data: ${err?.message || err}`;
          }
        }
      }, 1500);
    }
  } catch (err) {
    document.getElementById('loadingBox').textContent = `Could not connect to MCP host: ${err?.message || err}`;
  }
}

boot();
