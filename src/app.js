import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import {
  computeBucketCost,
  resolveModelPricing,
  fmtUsd,
  MODEL_PRICING_RULES,
  LEGACY_FALLBACK_RATE,
  UNMAPPED_FALLBACK_RATE,
  PRICING_UPDATED_AT,
  PRICING_DISCLAIMER,
} from '../pricing.mjs';
import {
  getAvailableYears,
  computeShareStats,
  renderShareCardCanvas,
  buildShareTextPost,
} from './share-card.js';

let DATA = null;
let convById = {};
let convByIdLower = {};
let convCostMap = {};
let lastScopedConvMap = new Map();
let appRef = null;
let serverPrefsHydrated = false;
let savePrefsServerTimer = null;
let reloadCountdownTimer = null;
let autoReloadNotifiedVersion = null;
let triggerAutoReloadFn = null;
let lastShareCanvas = null;
let lastShareStats = null;
let shareHandleTimer = null;

const STORAGE_KEY = 'ag_token_usage_ui_v2';

const DEFAULT_CUSTOM = {
  drawerOpen: true,
  density: 'balanced', // 'balanced' | 'compact'
  timelineType: 'stacked', // 'stacked' | 'area' | 'line' | 'heatmap'
  compositionType: 'orbital', // 'orbital' | 'donut' | 'treemap' | 'strip'
  breakdownType: 'bars', // 'bars' | 'table'
  widgets: {
    kpis: true,
    cost: true,
    timeline: true,
    composition: true,
    thinking: true,
    projects: true,
    models: false,
    conversations: false,
  },
};

const WIDGET_META = [
  { id: 'kpis', label: 'KPI Summary' },
  { id: 'cost', label: 'API Value & Savings' },
  { id: 'timeline', label: 'Usage Timeline' },
  { id: 'composition', label: 'Token Composition' },
  { id: 'thinking', label: 'Thinking Share' },
  { id: 'projects', label: 'Usage by Project' },
  { id: 'models', label: 'Usage by Model' },
  { id: 'conversations', label: 'Conversations Explorer' },
];

function loadPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function serializePrefs() {
  return {
    face: state.face,
    custom: state.custom,
    pricing: state.pricing,
    sharePrefs: {
      handle: state.share.handle,
      theme: state.share.theme,
      aspect: state.share.aspect,
    },
  };
}

function hydratePrefs(prefs) {
  if (!prefs || typeof prefs !== 'object') return;
  if (['simple', 'customizable', 'detailed'].includes(prefs.face)) {
    state.face = prefs.face;
  }
  if (prefs.custom && typeof prefs.custom === 'object') {
    state.custom = {
      ...DEFAULT_CUSTOM,
      ...prefs.custom,
      widgets: {
        ...DEFAULT_CUSTOM.widgets,
        ...(prefs.custom.widgets || {}),
      },
    };
  }
  if (prefs.pricing && typeof prefs.pricing === 'object') {
    state.pricing = {
      includeFallback: prefs.pricing.includeFallback !== false,
      overrides:
        prefs.pricing.overrides && typeof prefs.pricing.overrides === 'object'
          ? { ...prefs.pricing.overrides }
          : {},
    };
  }
  if (prefs.sharePrefs && typeof prefs.sharePrefs === 'object') {
    state.share.theme = prefs.sharePrefs.theme === 'light' ? 'light' : 'dark';
    state.share.aspect = prefs.sharePrefs.aspect === 'square' ? 'square' : 'landscape';
    state.share.handle =
      typeof prefs.sharePrefs.handle === 'string' ? prefs.sharePrefs.handle.slice(0, 36) : '';
  }
}

function savePrefs(showNotice = false) {
  const payload = serializePrefs();
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Sandboxed iframe storage may be unavailable — persisted on server below.
  }
  if (appRef?.getHostCapabilities()?.serverTools) {
    clearTimeout(savePrefsServerTimer);
    savePrefsServerTimer = setTimeout(() => {
      appRef.callServerTool({ name: 'save_preferences', arguments: { prefs: payload } }).catch(() => {});
    }, 200);
  }
  if (showNotice) {
    const el = document.getElementById('savedNotice');
    if (el) {
      el.classList.remove('hidden');
      clearTimeout(savedNoticeTimer);
      savedNoticeTimer = setTimeout(() => el.classList.add('hidden'), 1400);
    }
  }
}

const savedPrefs = loadPrefs();
let savedNoticeTimer = null;

const state = {
  face: ['simple', 'customizable', 'detailed'].includes(savedPrefs?.face)
    ? savedPrefs.face
    : 'detailed',
  custom: {
    ...DEFAULT_CUSTOM,
    ...(savedPrefs?.custom || {}),
    widgets: {
      ...DEFAULT_CUSTOM.widgets,
      ...(savedPrefs?.custom?.widgets || {}),
    },
  },
  pricing: {
    includeFallback: savedPrefs?.pricing?.includeFallback !== false,
    overrides:
      savedPrefs?.pricing?.overrides && typeof savedPrefs.pricing.overrides === 'object'
        ? savedPrefs.pricing.overrides
        : {},
  },
  share: {
    mode: 'active',
    year: '',
    theme: savedPrefs?.sharePrefs?.theme === 'light' ? 'light' : 'dark',
    aspect: savedPrefs?.sharePrefs?.aspect === 'square' ? 'square' : 'landscape',
    privacyMode: true, // Always ON by default for privacy safety
    showCost: true,
    handle: typeof savedPrefs?.sharePrefs?.handle === 'string' ? savedPrefs.sharePrefs.handle.slice(0, 36) : '',
  },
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

function pricingOpts() {
  return {
    overrides: state.pricing.overrides,
    includeFallback: state.pricing.includeFallback,
  };
}

function rebuildConvCostMap() {
  convCostMap = {};
  if (!DATA || !Array.isArray(DATA.buckets)) return;
  const opts = pricingOpts();
  for (let i = 0; i < DATA.buckets.length; i++) {
    const b = DATA.buckets[i];
    const c = DATA.convs[b[0]];
    if (!c) continue;
    const id = c[0];
    let entry = convCostMap[id];
    if (!entry) {
      entry = {
        cost: 0,
        cacheSavings: 0,
        costWithoutCache: 0,
        uncachedCost: 0,
        cacheReadCost: 0,
        outputCost: 0,
        thinkingCostShare: 0,
        hasFallback: false,
        unpricedTokens: 0,
      };
      convCostMap[id] = entry;
    }
    const ci = computeBucketCost(b, opts);
    entry.cost += ci.estimatedApiCost;
    entry.cacheSavings += ci.cacheSavings;
    entry.costWithoutCache += ci.costWithoutCache;
    entry.uncachedCost += ci.uncachedInputCost;
    entry.cacheReadCost += ci.cacheReadCost;
    entry.outputCost += ci.outputCost;
    entry.thinkingCostShare += ci.thinkingCostShare;
    if (ci.isFallback && !ci.unpriced) entry.hasFallback = true;
    if (ci.unpriced) entry.unpricedTokens += b[3] + b[4] + b[5];
  }
}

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

const SERIES_COLORS = ['var(--c1)', 'var(--c4)', 'var(--c3)', 'var(--c2)', 'var(--c5)', 'var(--c6)'];

const prettyModel = (m) => {
  if (m === 'legacy-pb-estimated') return 'Legacy .pb (Estimated from UI steps)';
  if (m === 'unknown') return 'Unrecorded model';
  if (m.startsWith('model-id-')) return `Earlier Model (${m.replace('model-id-', 'ID ')})`;
  return m;
};

let allDays = [];
let maxDay = '';
let minDay = '';
let localToday = '';
let lastRenderWidth = 0;

function getTodayLocal() {
  const dt = new Date();
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftDays(isoDate, delta) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + delta));
  return dt.toISOString().slice(0, 10);
}

function dayInRange(day) {
  if (!day || day === 'unknown') return state.range === 'all';
  if (state.range === 'all') return true;
  const anchor = localToday || getTodayLocal();
  if (state.range === '7d') return day >= shiftDays(anchor, -6) && day <= anchor;
  if (state.range === '30d') return day >= shiftDays(anchor, -29) && day <= anchor;
  if (state.range === '2026-H2') return day >= '2026-06-01' && day <= '2026-12-31';
  if (state.range === 'legacy') return day < '2026-06-01';
  if (/^\d{4}$/.test(state.range)) return day.startsWith(state.range);
  return day.startsWith(state.range);
}

function matchesPeriod(day) {
  if (!state.selectedPeriod) return true;
  return Boolean(day && day.startsWith(state.selectedPeriod));
}

function isConvOrDescendant(convId, targetId) {
  if (!targetId) return true;
  const target = targetId.toLowerCase();
  let cur = (convId || '').toLowerCase();
  const seen = new Set();
  for (let depth = 0; depth < 12 && cur && !seen.has(cur); depth++) {
    if (cur === target) return true;
    seen.add(cur);
    const parent = convByIdLower[cur]?.[13];
    if (!parent) break;
    cur = parent.toLowerCase();
  }
  return false;
}

function matchesConvFocus(c) {
  if (!state.conversationId) return true;
  return isConvOrDescendant(c[0], state.conversationId);
}

function matchesModelFilter(modelName) {
  if (state.model === 'all') return true;
  const m = (modelName || '').toLowerCase();
  const target = state.model.toLowerCase();
  return m === target;
}

// Bucket tuple: [0:convIdx, 1:day, 2:model, 3:in, 4:cr, 5:out, 6:think, 7:steps, 8?:in200k, 9?:cr200k, 10?:out200k, 11?:think200k, 12?:steps200k]
// Conv tuple:   [0:id, 1:title, 2:sub, 3:first, 4:last, 5:steps, 6:in, 7:cr, 8:out, 9:think, 10:models, 11:isEst, 12:project, 13:directParentId, 14?:uiSteps]
function getFilteredBuckets(opts = {}) {
  const { ignorePeriod = false, ignoreModel = false, ignoreProject = false, ignoreConv = false } = opts;
  if (!DATA) return [];
  const projTarget = state.project !== 'all' ? state.project.toLowerCase() : null;

  const out = [];
  const convs = DATA.convs;
  const buckets = DATA.buckets;
  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    const c = convs[b[0]];
    if (!c) continue;
    if (!state.includeLegacy && c[11] === 1) continue;
    const day = b[1];
    if (!dayInRange(day)) continue;
    if (!ignorePeriod && !matchesPeriod(day)) continue;
    if (state.session === 'main' && c[2] === 1) continue;
    if (state.session === 'sub' && c[2] === 0) continue;
    if (!ignoreProject && projTarget && (c[12] || 'No Project / General').toLowerCase() !== projTarget) continue;
    if (!ignoreModel && !matchesModelFilter(b[2])) continue;
    if (!ignoreConv && !matchesConvFocus(c)) continue;
    out.push(b);
  }
  return out;
}

// Single-pass per-conversation aggregation directly from filtered buckets so Table, Simple Top Chats,
// Detail Modal, KPI session counts, and CSV export ALWAYS match active filters 100%.
function buildScopedConvs(scopedBuckets, applySearch = false) {
  const byId = new Map();
  const pOpts = pricingOpts();
  const convs = DATA?.convs || [];

  for (let i = 0; i < scopedBuckets.length; i++) {
    const b = scopedBuckets[i];
    const c = convs[b[0]];
    if (!c) continue;
    const id = c[0];
    let entry = byId.get(id);
    if (!entry) {
      entry = {
        conv: c,
        id,
        title: c[1],
        sub: c[2],
        isEst: c[11],
        proj: c[12] || 'No Project / General',
        parentId: c[13] || '',
        uiSteps: c[14],
        first: '',
        last: '',
        steps: 0,
        inp: 0,
        cr: 0,
        out: 0,
        think: 0,
        total: 0,
        cost: 0,
        cacheSavings: 0,
        costWithoutCache: 0,
        uncachedCost: 0,
        cacheReadCost: 0,
        outputCost: 0,
        thinkingCostShare: 0,
        hasFallback: false,
        unpricedTokens: 0,
        modelTotals: {},
        models: [],
      };
      byId.set(id, entry);
    }

    const day = b[1];
    const model = b[2];
    const inp = b[3];
    const cr = b[4];
    const out = b[5];
    const think = b[6];
    const steps = b[7];
    const tot = inp + cr + out;

    entry.inp += inp;
    entry.cr += cr;
    entry.out += out;
    entry.think += think;
    entry.steps += steps;
    entry.total += tot;
    entry.modelTotals[model] = (entry.modelTotals[model] || 0) + tot;
    if (day && day !== 'unknown') {
      if (!entry.first || day < entry.first) entry.first = day;
      if (!entry.last || day > entry.last) entry.last = day;
    }

    const ci = computeBucketCost(b, pOpts);
    entry.cost += ci.estimatedApiCost;
    entry.cacheSavings += ci.cacheSavings;
    entry.costWithoutCache += ci.costWithoutCache;
    entry.uncachedCost += ci.uncachedInputCost;
    entry.cacheReadCost += ci.cacheReadCost;
    entry.outputCost += ci.outputCost;
    entry.thinkingCostShare += ci.thinkingCostShare;
    if (ci.isFallback && !ci.unpriced) entry.hasFallback = true;
    if (ci.unpriced) entry.unpricedTokens += tot;
  }

  const q = applySearch ? state.search.trim().toLowerCase() : '';
  const result = [];
  for (const entry of byId.values()) {
    if (entry.steps <= 0) continue;
    entry.models = Object.entries(entry.modelTotals)
      .sort((a, b) => b[1] - a[1])
      .map((x) => x[0]);
    if (!entry.first) entry.first = entry.conv[3] || '';
    if (!entry.last) entry.last = entry.conv[4] || '';
    if (
      q &&
      !entry.title.toLowerCase().includes(q) &&
      !entry.id.toLowerCase().includes(q) &&
      !entry.proj.toLowerCase().includes(q) &&
      !entry.models.some((m) => m.toLowerCase().includes(q))
    ) {
      continue;
    }
    result.push(entry);
  }
  return result;
}

// Single-pass summary aggregation (reused by KPIs, Cost & Savings, Orbital Dial, Composition, Thinking Share)
function summarizeBuckets(buckets, scopedConvs) {
  let inp = 0, cr = 0, out = 0, think = 0, steps = 0;
  let exactIn = 0, exactCr = 0, exactOut = 0, exactThink = 0;
  let exactTot = 0, estTot = 0, mainTok = 0, subTok = 0;
  let cost = 0, cacheSavings = 0, costWithoutCache = 0;
  let uncachedCost = 0, cacheReadCost = 0, outputCost = 0, thinkingCostShare = 0;
  let exactMatchedCost = 0, fallbackCost = 0, fallbackTokens = 0, unpricedTokens = 0;
  const projTotals = {};
  const modelCosts = {};
  const pOpts = pricingOpts();

  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    const c = DATA.convs[b[0]];
    const tot = b[3] + b[4] + b[5];
    inp += b[3];
    cr += b[4];
    out += b[5];
    think += b[6];
    steps += b[7];

    const ci = computeBucketCost(b, pOpts);
    cost += ci.estimatedApiCost;
    cacheSavings += ci.cacheSavings;
    costWithoutCache += ci.costWithoutCache;
    uncachedCost += ci.uncachedInputCost;
    cacheReadCost += ci.cacheReadCost;
    outputCost += ci.outputCost;
    thinkingCostShare += ci.thinkingCostShare;
    if (ci.unpriced) {
      unpricedTokens += tot;
    } else if (ci.isFallback) {
      fallbackCost += ci.estimatedApiCost;
      fallbackTokens += tot;
    } else {
      exactMatchedCost += ci.estimatedApiCost;
    }
    if (ci.estimatedApiCost > 0) {
      modelCosts[b[2]] = (modelCosts[b[2]] || 0) + ci.estimatedApiCost;
    }

    if (c) {
      if (c[11] === 1) {
        estTot += tot;
      } else {
        exactTot += tot;
        exactIn += b[3];
        exactCr += b[4];
        exactOut += b[5];
        exactThink += b[6];
      }
      if (c[2] === 1) subTok += tot;
      else mainTok += tot;
      const p = c[12] || 'No Project / General';
      projTotals[p] = (projTotals[p] || 0) + tot;
    }
  }
  const totalIn = inp + cr;
  const total = totalIn + out;
  // Compute Cache Hit % & Thinking % strictly on exact tokens when exact data exists (matches backend summarizeUsage)
  const useExactRates = exactTot > 0;
  const rIn = useExactRates ? exactIn : inp;
  const rCr = useExactRates ? exactCr : cr;
  const rOut = useExactRates ? exactOut : out;
  const rThink = useExactRates ? exactThink : think;
  const hitNum = rIn + rCr > 0 ? (rCr / (rIn + rCr)) * 100 : 0;
  const thinkNum = rOut > 0 ? (rThink / rOut) * 100 : 0;
  const savingsPctNum = costWithoutCache > 0 ? (cacheSavings / costWithoutCache) * 100 : 0;
  let topProj = null;
  for (const [k, v] of Object.entries(projTotals)) {
    if (!topProj || v > topProj[1]) topProj = [k, v];
  }
  let topCostModel = null;
  for (const [k, v] of Object.entries(modelCosts)) {
    if (!topCostModel || v > topCostModel[1]) topCostModel = [k, v];
  }
  let exactConvs = 0, estConvs = 0;
  for (let i = 0; i < scopedConvs.length; i++) {
    if (scopedConvs[i].isEst === 1) estConvs++;
    else exactConvs++;
  }
  return {
    inp,
    cr,
    out,
    think,
    visibleOut: Math.max(0, out - think),
    exactIn,
    exactCr,
    exactOut,
    exactThink,
    steps,
    totalIn,
    total,
    exactTot,
    estTot,
    mainTok,
    subTok,
    hitNum,
    hitPct: hitNum.toFixed(1),
    thinkNum,
    thinkPct: thinkNum.toFixed(1),
    cost,
    cacheSavings,
    costWithoutCache,
    uncachedCost,
    cacheReadCost,
    outputCost,
    thinkingCostShare,
    exactMatchedCost,
    fallbackCost,
    fallbackTokens,
    unpricedTokens,
    hasFallbackPricing: fallbackCost > 0,
    savingsPctNum,
    savingsPct: savingsPctNum.toFixed(1),
    topCostModel,
    topProj,
    exactConvs,
    estConvs,
  };
}

function groupTimeline(buckets, isMonthly) {
  const map = {};
  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    const d = b[1];
    if (!d || d === 'unknown') continue;
    const c = DATA.convs[b[0]];
    const key = isMonthly ? d.slice(0, 7) : d;
    let row = map[key];
    if (!row) {
      row = { key, inp: 0, cr: 0, out: 0, think: 0, steps: 0, exactTot: 0, estTot: 0 };
      map[key] = row;
    }
    const tot = b[3] + b[4] + b[5];
    row.inp += b[3];
    row.cr += b[4];
    row.out += b[5];
    row.think += b[6];
    row.steps += b[7];
    if (c && c[11] === 1) row.estTot += tot;
    else row.exactTot += tot;
  }
  return {
    map,
    rows: Object.values(map).sort((a, b) => a.key.localeCompare(b.key)),
  };
}

function groupProjects() {
  const scoped = getFilteredBuckets({ ignoreProject: true });
  const map = {};
  let grand = 0;
  const pOpts = pricingOpts();
  for (let i = 0; i < scoped.length; i++) {
    const b = scoped[i];
    const c = DATA.convs[b[0]];
    if (!c) continue;
    const p = c[12] || 'No Project / General';
    let row = map[p];
    if (!row) {
      row = {
        project: p,
        inp: 0,
        cr: 0,
        out: 0,
        steps: 0,
        total: 0,
        cost: 0,
        cacheSavings: 0,
        mainIds: new Set(),
        subIds: new Set(),
        exactTot: 0,
        estTot: 0,
      };
      map[p] = row;
    }
    const tot = b[3] + b[4] + b[5];
    const ci = computeBucketCost(b, pOpts);
    row.inp += b[3];
    row.cr += b[4];
    row.out += b[5];
    row.steps += b[7];
    row.total += tot;
    row.cost += ci.estimatedApiCost;
    row.cacheSavings += ci.cacheSavings;
    if (c[2] === 1) row.subIds.add(c[0]);
    else row.mainIds.add(c[0]);
    if (c[11] === 1) row.estTot += tot;
    else row.exactTot += tot;
    grand += tot;
  }
  return {
    rows: Object.values(map).sort((a, b) => b.total - a.total),
    grand,
  };
}

function groupModels() {
  const scoped = getFilteredBuckets({ ignoreModel: true });
  const map = {};
  let grand = 0;
  const pOpts = pricingOpts();
  for (let i = 0; i < scoped.length; i++) {
    const b = scoped[i];
    const c = DATA.convs[b[0]];
    const m = b[2];
    let row = map[m];
    if (!row) {
      const rate = resolveModelPricing(m, pOpts.overrides);
      row = {
        model: m,
        inp: 0,
        cr: 0,
        out: 0,
        steps: 0,
        total: 0,
        cost: 0,
        cacheSavings: 0,
        isEst: c ? c[11] : 0,
        isFallback: Boolean(rate.isFallback),
      };
      map[m] = row;
    }
    const tot = b[3] + b[4] + b[5];
    const ci = computeBucketCost(b, pOpts);
    row.inp += b[3];
    row.cr += b[4];
    row.out += b[5];
    row.steps += b[7];
    row.total += tot;
    row.cost += ci.estimatedApiCost;
    row.cacheSavings += ci.cacheSavings;
    grand += tot;
  }
  return {
    rows: Object.values(map).sort((a, b) => b.total - a.total),
    grand,
  };
}

function buildRangePills() {
  const rp = document.getElementById('rangePills');
  if (!rp) return;
  const extraYears = getAvailableYears(DATA || { buckets: [] }).filter((y) => Number(y) >= 2027);
  const ranges = [
    { id: 'all', label: 'All Time' },
    ...extraYears.map((y) => ({ id: y, label: y })),
    { id: '2026-H2', label: "Jun–Dec '26 (Exact)" },
    { id: 'legacy', label: "Nov '25–May '26 (Legacy)" },
    { id: '30d', label: 'Last 30d' },
    { id: '7d', label: 'Last 7d' },
  ];
  rp.innerHTML = ranges
    .map((r) => `<button class="pill range-pill" data-range="${esc(r.id)}">${esc(r.label)}</button>`)
    .join('');
}

function applyData(payload) {
  if (!payload || !Array.isArray(payload.buckets)) return;
  DATA = payload;
  convById = Object.fromEntries(DATA.convs.map((c) => [c[0], c]));
  convByIdLower = Object.fromEntries(DATA.convs.map((c) => [(c[0] || '').toLowerCase(), c]));

  if (!serverPrefsHydrated && payload.savedPrefs && Object.keys(payload.savedPrefs).length > 0) {
    hydratePrefs(payload.savedPrefs);
    serverPrefsHydrated = true;
  }
  rebuildConvCostMap();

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
  localToday = DATA.meta?.localToday || getTodayLocal();
  maxDay = allDays[allDays.length - 1] || localToday;
  minDay = allDays[0] || '';
  buildRangePills();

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

  if (state.project !== 'all') {
    const match = sortedProjs.find((p) => p.toLowerCase() === state.project.toLowerCase());
    if (match) state.project = match;
  }

  const ms = document.getElementById('modelSelect');
  const modelTotals = {};
  for (const b of DATA.buckets) {
    modelTotals[b[2]] = (modelTotals[b[2]] || 0) + b[3] + b[4] + b[5];
  }
  const sortedModels = Object.keys(modelTotals).sort((a, b) => modelTotals[b] - modelTotals[a]);
  ms.innerHTML =
    '<option value="all">All Models</option>' +
    sortedModels.map((m) => `<option value="${esc(m)}">${esc(prettyModel(m))}</option>`).join('');

  if (state.model !== 'all') {
    const exactMatch = sortedModels.find((m) => m.toLowerCase() === state.model.toLowerCase());
    if (exactMatch) {
      state.model = exactMatch;
    } else {
      const subMatch = sortedModels.find((m) => m.toLowerCase().includes(state.model.toLowerCase()));
      if (subMatch) state.model = subMatch;
    }
  }

  document.getElementById('legacyToggle').checked = state.includeLegacy;
  document.getElementById('legacyToggleLabel').textContent =
    `Include Legacy .pb Est. (${DATA.meta.legacyPbSessions})`;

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
      currentVersion: payload.version || '1.4.3',
      titleHtml: `<strong style="color:var(--accent);">Update v${esc(payload.diskVersion)} is already installed on disk</strong> <span class="label-muted">(running v${esc(payload.version || '1.4.3')})</span>`,
      releaseUrl: `${payload.repoUrl || 'https://github.com/tawfeekkamel/antigravity-token-usage'}/releases`,
    });
  }

  document.getElementById('subtitle').textContent =
    `${minDay} to ${maxDay} · ${DATA.meta.projectCount || sortedProjs.length} projects · ${DATA.meta.exactSessions} exact (${fmtInt(DATA.meta.uniqueExactCalls)} calls) + ${DATA.meta.legacyPbSessions} legacy`;

  const fallbackNote = DATA.meta.transcriptFallbackSessions > 0
    ? ` (${DATA.meta.transcriptFallbackSessions} via transcript.jsonl fallback)`
    : '';
  document.getElementById('footerNote').innerHTML = `
    <div><strong>100% local, read-only:</strong> <span class="mono">conversations/*.db</span> + <span class="mono">transcript.jsonl</span> fallback${fallbackNote} (${fmtInt(DATA.meta.dedupedCalls)} forked duplicate calls deduplicated by API response ID).</div>
    <div><strong>Est. API-equiv. value:</strong> ${esc(PRICING_DISCLAIMER)} <button class="link-btn open-pricing-btn" type="button">View pricing table &amp; overrides</button></div>
    <div><strong>Legacy chats:</strong> ${DATA.meta.legacyPbSessions} encrypted <span class="mono">.pb</span> chats (${fmtInt(DATA.meta.legacyPbUiSteps)} UI steps) estimated at ~${fmtInt(DATA.meta.calibTokensPerUiStep)} tokens/UI step. Scanned: ${DATA.generatedAt ? DATA.generatedAt.replace('T', ' ').slice(0, 19) + ' UTC' : '—'}.</div>
  `;

  document.getElementById('loadingBox').classList.add('hidden');
  document.getElementById('mainContent').classList.remove('hidden');
  render();
}

function updateControls() {
  document.querySelectorAll('.mode-tab').forEach((el) => {
    const active = el.dataset.face === state.face;
    el.classList.toggle('active', active);
    el.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  const isSimple = state.face === 'simple';
  const isCustom = state.face === 'customizable';
  const isDetailed = state.face === 'detailed';

  document.getElementById('viewSimple').classList.toggle('hidden', !isSimple);
  document.getElementById('viewCustom').classList.toggle('hidden', !isCustom);
  document.getElementById('viewDetailed').classList.toggle('hidden', !isDetailed);

  // Adapt filter bar complexity per face
  const subRow = document.getElementById('filterSubRow');
  const sessionGroup = document.getElementById('sessionGroup');
  subRow.classList.toggle('hidden', isSimple);
  sessionGroup.classList.toggle('hidden', !isDetailed);

  document.querySelectorAll('.range-pill').forEach((el) => {
    const r = el.dataset.range;
    const hideInSimple = isSimple && (r === '2026-H2' || r === 'legacy');
    el.classList.toggle('hidden', hideInSimple);
    el.classList.toggle('active', r === state.range);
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

  const custBtn = document.getElementById('customizeToggleBtn');
  custBtn.classList.toggle('hidden', !isCustom);
  custBtn.classList.toggle('btn-active', isCustom && state.custom.drawerOpen);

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

  // Surface active sub-row filters as clearable chips whenever their controls are hidden (prevents stuck hidden filters!)
  const sChip = document.getElementById('activeSessionChip');
  if (state.session !== 'all' && !isDetailed) {
    sChip.classList.remove('hidden');
    document.getElementById('activeSessionLabel').textContent =
      `Sessions: ${state.session === 'main' ? 'Main' : 'Subagents'}`;
  } else {
    sChip.classList.add('hidden');
  }

  const pChip = document.getElementById('activeProjectChip');
  if (state.project !== 'all' && isSimple) {
    pChip.classList.remove('hidden');
    document.getElementById('activeProjectLabel').textContent = `Project: ${state.project}`;
  } else {
    pChip.classList.add('hidden');
  }

  const mChip = document.getElementById('activeModelChip');
  if (state.model !== 'all' && isSimple) {
    mChip.classList.remove('hidden');
    document.getElementById('activeModelLabel').textContent = `Model: ${prettyModel(state.model)}`;
  } else {
    mChip.classList.add('hidden');
  }

  if (isCustom) {
    syncDrawerUI();
  }
}

function syncDrawerUI() {
  const shell = document.getElementById('customShell');
  const drawer = document.getElementById('customDrawer');
  const grid = document.getElementById('customGrid');
  shell.classList.toggle('drawer-open', state.custom.drawerOpen);
  drawer.classList.toggle('hidden', !state.custom.drawerOpen);
  grid.classList.toggle('density-compact', state.custom.density === 'compact');

  document.querySelectorAll('#pickTimelineType .pick-opt').forEach((b) => {
    b.classList.toggle('active', b.dataset.val === state.custom.timelineType);
  });
  document.querySelectorAll('#pickCompType .pick-opt').forEach((b) => {
    b.classList.toggle('active', b.dataset.val === state.custom.compositionType);
  });
  document.querySelectorAll('#pickBreakdownType .pick-opt').forEach((b) => {
    b.classList.toggle('active', b.dataset.val === state.custom.breakdownType);
  });
  document.querySelectorAll('#pickDensity .pick-opt').forEach((b) => {
    b.classList.toggle('active', b.dataset.val === state.custom.density);
  });
  document.querySelectorAll('#widgetToggles input[data-widget]').forEach((inp) => {
    inp.checked = Boolean(state.custom.widgets[inp.dataset.widget]);
  });
}

// =========================================================================
// REUSABLE STELLAR GLASS VISUALIZATION RENDERERS
// =========================================================================

function buildOrbitalDialSvg(hitNum, size = 164, compact = false) {
  const cx = size / 2;
  const cy = size / 2;
  const r = compact ? size * 0.39 : size * 0.355;
  const innerR = r - (compact ? 7 : 10);
  const circ = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, hitNum));
  const arcLen = (clamped / 100) * circ;
  const angleRad = (-90 + (clamped / 100) * 360) * (Math.PI / 180);
  const satX = (cx + r * Math.cos(angleRad)).toFixed(1);
  const satY = (cy + r * Math.sin(angleRad)).toFixed(1);
  const sw = compact ? 5.5 : 10;

  return `
    <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-label="Cache hit ${clamped.toFixed(1)}%">
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--bd-2)" stroke-width="${sw}" />
      <circle cx="${cx}" cy="${cy}" r="${innerR}" fill="none" stroke="var(--c4)" stroke-opacity="0.28" stroke-width="1.2" stroke-dasharray="2.5 3.5" />
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--c1)" stroke-width="${sw}" stroke-linecap="round"
        stroke-dasharray="${arcLen.toFixed(1)} ${circ.toFixed(1)}" transform="rotate(-90 ${cx} ${cy})" />
      ${clamped > 0 ? `<circle cx="${satX}" cy="${satY}" r="${compact ? 3.2 : 4.6}" fill="var(--c4)" stroke="var(--bg-1)" stroke-width="1.5" />` : ''}
      ${compact ? '' : `
        <text x="${cx}" y="${cy - 3}" text-anchor="middle" font-size="22" font-weight="700" fill="var(--fg-1)" class="tnum">${clamped.toFixed(1)}%</text>
        <text x="${cx}" y="${cy + 15}" text-anchor="middle" font-size="11.5" fill="var(--fg-3)">Cache Hit</text>
      `}
    </svg>
  `;
}

function buildDonutSvg(s, size = 164) {
  const r = 58, cx = size / 2, cy = size / 2, circ = 2 * Math.PI * r;
  const segs = [
    { val: s.cr, color: 'var(--c1)' },
    { val: s.inp, color: 'var(--c2)' },
    { val: s.out, color: 'var(--c3)' },
  ];
  let offset = 0;
  const arcs = s.total > 0
    ? segs
        .map((seg) => {
          const len = (seg.val / s.total) * circ;
          const arc = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${seg.color}" stroke-width="18" stroke-dasharray="${len.toFixed(1)} ${(circ - len).toFixed(1)}" stroke-dashoffset="${(-offset).toFixed(1)}" transform="rotate(-90 ${cx} ${cy})" />`;
          offset += len;
          return arc;
        })
        .join('')
    : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--bd-1)" stroke-width="18" />`;

  return `
    <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      ${arcs}
      <text x="${cx}" y="${cy - 3}" text-anchor="middle" font-size="20" font-weight="700" fill="var(--fg-1)" class="tnum">${s.hitPct}%</text>
      <text x="${cx}" y="${cy + 15}" text-anchor="middle" font-size="11.5" fill="var(--fg-3)">Cache Hit</text>
    </svg>
  `;
}

function buildTreemapSvg(s) {
  const w = 360, h = 152, gap = 4;
  if (s.total <= 0) return '<div class="empty-state">No token data.</div>';
  const crRatio = Math.max(0.18, Math.min(0.78, s.cr / s.total));
  const wLeft = Math.round((w - gap) * crRatio);
  const wRight = w - gap - wLeft;
  const rem = Math.max(1, s.inp + s.out);
  const inRatio = Math.max(0.24, Math.min(0.76, s.inp / rem));
  const hTopR = Math.round((h - gap) * inRatio);
  const hBotR = h - gap - hTopR;
  const thinkShare = s.out > 0 ? Math.max(0.25, Math.min(0.75, s.think / s.out)) : 0.5;
  const wThink = Math.round((wRight - gap) * thinkShare);
  const wVis = wRight - gap - wThink;

  const pct = (v) => ((v / s.total) * 100).toFixed(1) + '%';
  return `
    <svg width="100%" height="${h}" viewBox="0 0 ${w} ${h}" style="display:block;">
      <g>
        <rect x="0" y="0" width="${wLeft}" height="${h}" rx="8" fill="var(--c1)" fill-opacity="0.22" stroke="var(--c1)" stroke-opacity="0.65" />
        <text x="12" y="24" font-size="11.5" font-weight="600" fill="var(--fg-1)">Cache Read</text>
        <text x="12" y="45" font-size="17" font-weight="700" fill="var(--c1)" class="tnum">${fmtCompact(s.cr)}</text>
        <text x="12" y="62" font-size="11" fill="var(--fg-2)" class="tnum">${pct(s.cr)}</text>
      </g>
      <g>
        <rect x="${wLeft + gap}" y="0" width="${wRight}" height="${hTopR}" rx="8" fill="var(--c2)" fill-opacity="0.2" stroke="var(--c2)" stroke-opacity="0.6" />
        <text x="${wLeft + gap + 10}" y="20" font-size="11" font-weight="600" fill="var(--fg-1)">Uncached In</text>
        <text x="${wLeft + gap + 10}" y="38" font-size="13.5" font-weight="700" fill="var(--c2)" class="tnum">${fmtCompact(s.inp)} (${pct(s.inp)})</text>
      </g>
      <g>
        <rect x="${wLeft + gap}" y="${hTopR + gap}" width="${wThink}" height="${hBotR}" rx="8" fill="var(--c4)" fill-opacity="0.2" stroke="var(--c4)" stroke-opacity="0.6" />
        <text x="${wLeft + gap + 8}" y="${hTopR + gap + 19}" font-size="10.5" font-weight="600" fill="var(--fg-1)">Think</text>
        <text x="${wLeft + gap + 8}" y="${hTopR + gap + 35}" font-size="12" font-weight="700" fill="var(--c4)" class="tnum">${fmtCompact(s.think)}</text>
      </g>
      <g>
        <rect x="${wLeft + gap + wThink + gap}" y="${hTopR + gap}" width="${wVis}" height="${hBotR}" rx="8" fill="var(--c3)" fill-opacity="0.22" stroke="var(--c3)" stroke-opacity="0.6" />
        <text x="${wLeft + gap + wThink + gap + 8}" y="${hTopR + gap + 19}" font-size="10.5" font-weight="600" fill="var(--fg-1)">Visible</text>
        <text x="${wLeft + gap + wThink + gap + 8}" y="${hTopR + gap + 35}" font-size="12" font-weight="700" fill="var(--c3)" class="tnum">${fmtCompact(s.visibleOut)}</text>
      </g>
    </svg>
  `;
}

function buildStripCompositionHtml(s) {
  const pct = (v) => (s.total > 0 ? ((v / s.total) * 100).toFixed(1) : '0.0');
  const pCr = pct(s.cr);
  const pIn = pct(s.inp);
  const pThink = pct(s.think);
  const pVis = pct(s.visibleOut);
  return `
    <div style="width:100%;display:flex;flex-direction:column;gap:10px;padding:8px 0;">
      <div style="display:flex;justify-content:space-between;align-items:baseline;">
        <span style="font-size:22px;font-weight:700;color:var(--c1);" class="tnum">${s.hitPct}% <span style="font-size:12px;font-weight:500;color:var(--fg-3);">cache hit</span></span>
        <span class="label-muted tnum">${fmtCompact(s.total)} total</span>
      </div>
      <div class="split-bar" style="height:14px;">
        <div style="width:${pCr}%;background:var(--c1)" title="Cache Read ${pCr}%"></div>
        <div style="width:${pIn}%;background:var(--c2)" title="Uncached Input ${pIn}%"></div>
        <div style="width:${pThink}%;background:var(--c4)" title="Thinking ${pThink}%"></div>
        <div style="width:${pVis}%;background:var(--c3)" title="Visible Output ${pVis}%"></div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;font-size:12px;" class="tnum">
        <span class="legend-item"><span class="swatch" style="background:var(--c1)"></span>Cache: <strong>${fmtCompact(s.cr)}</strong> (${pCr}%)</span>
        <span class="legend-item"><span class="swatch" style="background:var(--c2)"></span>Uncached: <strong>${fmtCompact(s.inp)}</strong> (${pIn}%)</span>
        <span class="legend-item"><span class="swatch" style="background:var(--c4)"></span>Thinking: <strong>${fmtCompact(s.think)}</strong> (${pThink}%)</span>
        <span class="legend-item"><span class="swatch" style="background:var(--c3)"></span>Visible: <strong>${fmtCompact(s.visibleOut)}</strong> (${pVis}%)</span>
      </div>
    </div>
  `;
}

function buildCompositionStatsHtml(s) {
  const mainPct = s.total > 0 ? ((s.mainTok / s.total) * 100).toFixed(1) : '0.0';
  const subPct = s.total > 0 ? ((s.subTok / s.total) * 100).toFixed(1) : '0.0';
  return `
    <div>
      <div class="stat-row">
        <span class="label-muted">Main Chats vs Subagents</span>
        <span class="tnum">${mainPct}% / ${subPct}%</span>
      </div>
      <div class="split-bar">
        <div style="width:${mainPct}%;background:var(--c1)"></div>
        <div style="width:${subPct}%;background:var(--c5)"></div>
      </div>
      <div class="stat-row label-muted tnum">
        <span>Main: ${fmtCompact(s.mainTok)}</span>
        <span>Sub: ${fmtCompact(s.subTok)}</span>
      </div>
    </div>
    <div class="stat-row">
      <span class="label-muted">Top Project</span>
      <span class="tnum" style="font-weight:500;max-width:62%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${s.topProj ? `${esc(s.topProj[0])} (${fmtCompact(s.topProj[1])})` : '—'}</span>
    </div>
    <div class="stat-row">
      <span class="label-muted">Exact vs Legacy Est.</span>
      <span class="tnum" style="font-weight:500;">${fmtCompact(s.exactTot)} / ${fmtCompact(s.estTot)}</span>
    </div>
    <div class="stat-row">
      <span class="label-muted">Thinking Share of Output</span>
      <span class="tnum" style="font-weight:500;color:var(--c4);">${s.out > 0 ? `${s.thinkPct}%` : '—'}</span>
    </div>
  `;
}

function buildTimelineLegendHtml(mode) {
  const estSwatch = state.includeLegacy
    ? `<span class="legend-item"><span class="swatch" style="border:1px solid var(--fg-3);background:repeating-linear-gradient(45deg,var(--c1),var(--c1) 2px,transparent 2px,transparent 5px)"></span>Legacy .pb Est.</span>`
    : '';
  if (mode === 'all') {
    return `
      <span class="legend-item"><span class="swatch" style="background:var(--c1)"></span>Cache Read</span>
      <span class="legend-item"><span class="swatch" style="background:var(--c2)"></span>Uncached Input</span>
      <span class="legend-item"><span class="swatch" style="background:var(--c3)"></span>Output</span>
      ${estSwatch}
    `;
  }
  if (mode === 'noncached') {
    return `
      <span class="legend-item"><span class="swatch" style="background:var(--c2)"></span>Uncached Input</span>
      <span class="legend-item"><span class="swatch" style="background:var(--c3)"></span>Output</span>
      ${estSwatch}
    `;
  }
  return `
    <span class="legend-item"><span class="swatch" style="background:var(--c4)"></span>Model Calls</span>
    ${estSwatch}
  `;
}

function renderTimelineInto(container, grouped, opts = {}) {
  const { style = 'stacked', mode = state.chartMode, isMonthly = state.granularity === 'month', plotH = 188 } = opts;
  const { map, rows } = grouped;
  if (!rows.length) {
    container.innerHTML = '<div class="empty-state">No activity for the selected filters.</div>';
    return;
  }

  const metricVal = (r) =>
    mode === 'all' ? r.inp + r.cr + r.out : mode === 'noncached' ? r.inp + r.out : r.steps;
  const maxVal = Math.max(...rows.map(metricVal), 1);

  const wireInteractions = () => {
    const tooltip = document.getElementById('tooltip');
    container.querySelectorAll('.period-bar').forEach((g) => {
      const r = map[g.dataset.key];
      if (!r) return;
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
          <div style="font-weight:600;">${esc(r.key)}${note}</div>
          <div class="tooltip-grid tnum">
            <span class="label-muted">Total:</span><span class="r" style="font-weight:600;">${fmtCompact(tot)}</span>
            <span class="label-muted">Cache Read:</span><span class="r" style="color:var(--c1);">${fmtCompact(r.cr)} (${hit}%)</span>
            <span class="label-muted">Uncached In:</span><span class="r" style="color:var(--c2);">${fmtCompact(r.inp)}</span>
            <span class="label-muted">Output:</span><span class="r" style="color:var(--c3);">${fmtCompact(r.out)}</span>
            <span class="label-muted">Thinking:</span><span class="r" style="color:var(--c4);">${fmtCompact(r.think)}</span>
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
  };

  // HEATMAP VARIANT
  if (style === 'heatmap') {
    const availW = Math.max(container.clientWidth || 460, 320);
    const cols = Math.min(rows.length, Math.max(6, Math.floor((availW - 12) / 48)));
    const cellW = Math.max(36, Math.floor((availW - 12) / cols) - 5);
    const cellH = 38;
    const gap = 5;
    const numRows = Math.ceil(rows.length / cols);
    const svgW = cols * (cellW + gap);
    const svgH = numRows * (cellH + gap) + 6;
    const cells = rows
      .map((r, i) => {
        const col = i % cols;
        const row = Math.floor(i / cols);
        const x = col * (cellW + gap);
        const y = row * (cellH + gap);
        const v = metricVal(r);
        const norm = Math.sqrt(v / maxVal);
        const alpha = (0.14 + norm * 0.72).toFixed(2);
        const isSel = state.selectedPeriod === r.key;
        const isEst = r.estTot > 0 && r.exactTot === 0;
        const shortLbl = isMonthly ? r.key.slice(2) : r.key.slice(5);
        return `
          <g class="period-bar bar-hover" data-key="${esc(r.key)}">
            <rect x="${x}" y="${y}" width="${cellW}" height="${cellH}" rx="7"
              fill="var(--c1)" fill-opacity="${alpha}"
              stroke="${isSel ? 'var(--accent)' : isEst ? 'var(--warning)' : 'var(--bd-2)'}"
              stroke-width="${isSel ? '2' : '1'}" ${isEst ? 'stroke-dasharray="3 2"' : ''} />
            <text x="${x + cellW / 2}" y="${y + 15}" text-anchor="middle" font-size="10.5" fill="var(--fg-1)" class="mono">${esc(shortLbl)}</text>
            <text x="${x + cellW / 2}" y="${y + 30}" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--fg-1)" class="tnum">${mode === 'steps' ? fmtInt(v) : fmtCompact(v)}</text>
          </g>
        `;
      })
      .join('');
    container.innerHTML = `<svg width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}" style="display:block;">${cells}</svg>`;
    wireInteractions();
    return;
  }

  const padL = 54, padR = 14, padT = 14, padB = 34;
  const minSlot = (style === 'area' || style === 'line')
    ? (isMonthly ? 28 : 16)
    : (isMonthly ? 34 : 22);
  const width = Math.max(container.clientWidth || 420, padL + padR + rows.length * minSlot);
  const height = padT + plotH + padB;
  const plotW = width - padL - padR;
  const slotW = plotW / rows.length;
  const barW = Math.max(9, Math.min(34, slotW * 0.66));
  const labelStep = Math.max(1, Math.ceil(rows.length / Math.floor(plotW / (isMonthly ? 52 : 62))));
  const hatchId = `estHatch_${Math.random().toString(36).slice(2, 7)}`;

  const gridLines = [0, 0.25, 0.5, 0.75, 1]
    .map((frac) => {
      const y = padT + plotH * (1 - frac);
      const val = maxVal * frac;
      const lbl = mode === 'steps' ? fmtInt(val) : fmtCompact(val);
      return `
        <line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="var(--bd-2)" stroke-dasharray="${frac === 0 ? '' : '3 3'}" />
        <text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-size="11.5" fill="var(--fg-3)" class="tnum">${lbl}</text>
      `;
    })
    .join('');

  // AREA OR MULTI-LINE VARIANTS
  if (style === 'area' || style === 'line') {
    const xAt = (i) => (rows.length === 1 ? padL + plotW / 2 : padL + (i / (rows.length - 1)) * plotW);
    const yAt = (v) => padT + plotH - (v / maxVal) * plotH;
    const baseY = padT + plotH;

    let seriesMarkup = '';
    if (style === 'area') {
      const buildArea = (vals, fill, stroke, opacity) => {
        if (rows.length === 1) {
          const cx = xAt(0);
          return `<circle cx="${cx}" cy="${yAt(vals[0])}" r="5" fill="${stroke}" />`;
        }
        const pts = vals.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`);
        const linePath = `M ${pts.join(' L ')}`;
        const areaPath = `${linePath} L ${xAt(rows.length - 1).toFixed(1)},${baseY} L ${xAt(0).toFixed(1)},${baseY} Z`;
        return `
          <path d="${areaPath}" fill="${fill}" fill-opacity="${opacity}" />
          <path d="${linePath}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linejoin="round" />
        `;
      };
      if (mode === 'all') {
        const sTot = rows.map((r) => r.cr + r.inp + r.out);
        const sCrIn = rows.map((r) => r.cr + r.inp);
        const sCr = rows.map((r) => r.cr);
        seriesMarkup =
          buildArea(sTot, 'var(--c3)', 'var(--c3)', '0.26') +
          buildArea(sCrIn, 'var(--c2)', 'var(--c2)', '0.24') +
          buildArea(sCr, 'var(--c1)', 'var(--c1)', '0.32');
      } else if (mode === 'noncached') {
        const sTot = rows.map((r) => r.inp + r.out);
        const sIn = rows.map((r) => r.inp);
        seriesMarkup =
          buildArea(sTot, 'var(--c3)', 'var(--c3)', '0.28') +
          buildArea(sIn, 'var(--c2)', 'var(--c2)', '0.30');
      } else {
        const sSteps = rows.map((r) => r.steps);
        seriesMarkup = buildArea(sSteps, 'var(--c4)', 'var(--c4)', '0.32');
      }
    } else {
      const series = mode === 'all'
        ? [
            { vals: rows.map((r) => r.cr), color: 'var(--c1)' },
            { vals: rows.map((r) => r.inp), color: 'var(--c2)' },
            { vals: rows.map((r) => r.out), color: 'var(--c3)' },
          ]
        : mode === 'noncached'
          ? [
              { vals: rows.map((r) => r.inp), color: 'var(--c2)' },
              { vals: rows.map((r) => r.out), color: 'var(--c3)' },
            ]
          : [{ vals: rows.map((r) => r.steps), color: 'var(--c4)' }];

      const lineMax = Math.max(1, ...series.flatMap((s) => s.vals));
      const ly = (v) => padT + plotH - (v / lineMax) * plotH;
      seriesMarkup = series
        .map((s) => {
          const pts = s.vals.map((v, i) => `${xAt(i).toFixed(1)},${ly(v).toFixed(1)}`).join(' ');
          const dots = rows.length <= 28
            ? s.vals
                .map((v, i) => `<circle cx="${xAt(i).toFixed(1)}" cy="${ly(v).toFixed(1)}" r="3" fill="${s.color}" stroke="var(--bg-1)" stroke-width="1.2" />`)
                .join('')
            : '';
          return `<polyline points="${pts}" fill="none" stroke="${s.color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" />${dots}`;
        })
        .join('');
    }

    const hitCols = rows
      .map((r, i) => {
        const cx = xAt(i);
        const isSel = state.selectedPeriod === r.key;
        const showLbl = i % labelStep === 0 || i === rows.length - 1;
        const lblText = isMonthly ? r.key.slice(2) : r.key.slice(5);
        return `
          <g class="period-bar bar-hover" data-key="${esc(r.key)}">
            <rect x="${(cx - slotW / 2).toFixed(1)}" y="${padT}" width="${slotW.toFixed(1)}" height="${plotH}" fill="transparent" />
            ${isSel ? `<line x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${baseY}" stroke="var(--accent)" stroke-width="1.8" stroke-dasharray="3 2" />` : ''}
            ${showLbl ? `<text x="${cx.toFixed(1)}" y="${baseY + 20}" text-anchor="middle" font-size="11.5" fill="${isSel ? 'var(--fg-1)' : 'var(--fg-3)'}" font-weight="${isSel ? '600' : '400'}">${esc(lblText)}</text>` : ''}
          </g>
        `;
      })
      .join('');

    container.innerHTML = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" style="display:block;">${gridLines}${seriesMarkup}${hitCols}</svg>`;
    wireInteractions();
    return;
  }

  // STACKED BAR VARIANT (DEFAULT)
  const bars = rows
    .map((r, i) => {
      const cx = padL + i * slotW + slotW / 2;
      const x = cx - barW / 2;
      const isSel = state.selectedPeriod === r.key;
      const isMostlyEst = r.estTot > 0 && r.exactTot === 0;
      const op = state.selectedPeriod && !isSel ? 0.32 : isMostlyEst ? 0.78 : 1;

      let rects = '';
      if (mode === 'all') {
        const hCr = (r.cr / maxVal) * plotH;
        const hIn = (r.inp / maxVal) * plotH;
        const hOut = (r.out / maxVal) * plotH;
        const yCr = padT + plotH - hCr;
        const yIn = yCr - hIn;
        const yOut = yIn - hOut;
        rects = `
          <rect x="${x}" y="${yCr}" width="${barW}" height="${Math.max(0, hCr)}" fill="var(--c1)" rx="1.5" />
          <rect x="${x}" y="${yIn}" width="${barW}" height="${Math.max(0, hIn)}" fill="var(--c2)" rx="1.5" />
          <rect x="${x}" y="${yOut}" width="${barW}" height="${Math.max(0, hOut)}" fill="var(--c3)" rx="2.5" />
          ${isMostlyEst ? `<rect x="${x}" y="${yOut}" width="${barW}" height="${Math.max(0, hCr + hIn + hOut)}" fill="url(#${hatchId})" rx="2.5" />` : ''}
        `;
      } else if (mode === 'noncached') {
        const hIn = (r.inp / maxVal) * plotH;
        const hOut = (r.out / maxVal) * plotH;
        const yIn = padT + plotH - hIn;
        const yOut = yIn - hOut;
        rects = `
          <rect x="${x}" y="${yIn}" width="${barW}" height="${Math.max(0, hIn)}" fill="var(--c2)" rx="1.5" />
          <rect x="${x}" y="${yOut}" width="${barW}" height="${Math.max(0, hOut)}" fill="var(--c3)" rx="2.5" />
          ${isMostlyEst ? `<rect x="${x}" y="${yOut}" width="${barW}" height="${Math.max(0, hIn + hOut)}" fill="url(#${hatchId})" rx="2.5" />` : ''}
        `;
      } else {
        const hS = (r.steps / maxVal) * plotH;
        const yS = padT + plotH - hS;
        rects = `
          <rect x="${x}" y="${yS}" width="${barW}" height="${Math.max(0, hS)}" fill="var(--c4)" rx="2.5" />
          ${isMostlyEst ? `<rect x="${x}" y="${yS}" width="${barW}" height="${Math.max(0, hS)}" fill="url(#${hatchId})" rx="2.5" />` : ''}
        `;
      }

      const outline = isSel
        ? `<rect x="${x - 2}" y="${padT}" width="${barW + 4}" height="${plotH}" fill="none" stroke="var(--accent)" stroke-width="1.6" rx="4" />`
        : '';
      const showLbl = i % labelStep === 0 || i === rows.length - 1;
      const lblText = isMonthly ? r.key.slice(2) : r.key.slice(5);
      const xLbl = showLbl
        ? `<text x="${cx}" y="${padT + plotH + 20}" text-anchor="middle" font-size="11.5" fill="${isSel ? 'var(--fg-1)' : 'var(--fg-3)'}" font-weight="${isSel ? '600' : '400'}">${lblText}</text>`
        : '';

      return `
        <g class="period-bar bar-hover" data-key="${esc(r.key)}" opacity="${op}">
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
        <pattern id="${hatchId}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="6" stroke="var(--bg-2)" stroke-width="2" stroke-opacity="0.65" />
        </pattern>
      </defs>
      ${gridLines}
      ${bars}
    </svg>
  `;
  wireInteractions();
}

function renderProjectListInto(container, data, opts = {}) {
  const { limit = 10, style = 'bars', compact = false } = opts;
  const rows = limit ? data.rows.slice(0, limit) : data.rows;
  if (!rows.length) {
    container.innerHTML = '<div class="empty-state">No project usage in this filter window.</div>';
    return;
  }

  if (style === 'table') {
    container.innerHTML = `
      <div class="table-wrap">
        <table class="compact-table">
          <thead>
            <tr>
              <th>Project</th>
              <th class="num">Calls</th>
              <th class="num">Cache %</th>
              <th class="num">Total</th>
              <th class="num" title="${esc(PRICING_DISCLAIMER)}">Est. Value</th>
              <th class="num">Share</th>
            </tr>
          </thead>
          <tbody class="tnum">
            ${rows
              .map((r, idx) => {
                const sel = state.project !== 'all' && state.project.toLowerCase() === r.project.toLowerCase();
                const pct = data.grand > 0 ? ((r.total / data.grand) * 100).toFixed(1) : '0.0';
                const hit = r.inp + r.cr > 0 ? ((r.cr / (r.inp + r.cr)) * 100).toFixed(0) : '0';
                const dot = SERIES_COLORS[idx % SERIES_COLORS.length];
                return `
                  <tr data-project="${esc(r.project)}" style="${sel ? 'background:var(--accent-soft);' : ''}">
                    <td><span class="model-name"><span class="dot" style="background:${dot}"></span>${esc(r.project)}</span></td>
                    <td class="num" style="color:var(--fg-2);">${fmtInt(r.steps)}</td>
                    <td class="num" style="color:var(--c1);">${hit}%</td>
                    <td class="num" style="font-weight:600;">${fmtCompact(r.total)}</td>
                    <td class="num" style="color:var(--c5);">~${fmtUsd(r.cost, true)}</td>
                    <td class="num" style="color:var(--fg-3);">${pct}%</td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `;
    container.querySelectorAll('tr[data-project]').forEach((tr) => {
      tr.addEventListener('click', () => {
        const p = tr.dataset.project;
        state.project = state.project === p ? 'all' : p;
        state.conversationId = null;
        state.showAllConvs = false;
        render();
      });
    });
    return;
  }

  const maxTotal = rows[0].total || 1;
  container.innerHTML = rows
    .map((r, idx) => {
      const sel = state.project !== 'all' && state.project.toLowerCase() === r.project.toLowerCase();
      const dim = state.project !== 'all' && !sel;
      const pct = data.grand > 0 ? ((r.total / data.grand) * 100).toFixed(1) : '0.0';
      const hit = r.inp + r.cr > 0 ? ((r.cr / (r.inp + r.cr)) * 100).toFixed(0) : '0';
      const wCr = (r.cr / maxTotal) * 100;
      const wIn = (r.inp / maxTotal) * 100;
      const wOut = (r.out / maxTotal) * 100;
      const dot = SERIES_COLORS[idx % SERIES_COLORS.length];
      const sessLbl = r.subIds.size > 0 ? `${r.mainIds.size}c · ${r.subIds.size}s` : `${r.mainIds.size} chats`;
      const estOnly = r.estTot > 0 && r.exactTot === 0;

      return `
        <div class="model-row ${sel ? 'selected' : ''} ${dim ? 'dimmed' : ''}" data-project="${esc(r.project)}">
          <div class="model-row-top">
            <span class="model-name">
              <span class="label-muted tnum" style="min-width:20px;">#${idx + 1}</span>
              <span class="dot" style="background:${dot}"></span>
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.project)}</span>
              ${estOnly ? '<span class="badge badge-warn">Est.</span>' : ''}
              ${compact ? '' : `<span class="label-muted tnum">(${sessLbl} · ${fmtInt(r.steps)} calls)</span>`}
            </span>
            <span class="model-nums tnum">
              ${compact ? '' : `<span class="hide-sm">Cache ${hit}%</span>`}
              <span style="color:var(--c5);" title="Est. API-equiv. value">~${fmtUsd(r.cost, true)}</span>
              <span style="color:var(--fg-1);font-weight:600;">${estOnly ? '~' : ''}${fmtCompact(r.total)} <span class="label-muted" style="font-weight:400;">(${pct}%)</span></span>
            </span>
          </div>
          <div class="model-bar" style="${estOnly ? 'opacity:0.72;' : ''}">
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

function renderModelListInto(container, data, opts = {}) {
  const { style = 'bars' } = opts;
  const rows = data.rows;
  if (!rows.length) {
    container.innerHTML = '<div class="empty-state">No model usage in this filter window.</div>';
    return;
  }

  if (style === 'table') {
    container.innerHTML = `
      <div class="table-wrap">
        <table class="compact-table">
          <thead>
            <tr>
              <th>Model</th>
              <th class="num">Calls</th>
              <th class="num">Cache %</th>
              <th class="num">Total</th>
              <th class="num" title="${esc(PRICING_DISCLAIMER)}">Est. Value</th>
              <th class="num">Share</th>
            </tr>
          </thead>
          <tbody class="tnum">
            ${rows
              .map((r, idx) => {
                const sel = state.model === r.model;
                const pct = data.grand > 0 ? ((r.total / data.grand) * 100).toFixed(1) : '0.0';
                const hit = r.inp + r.cr > 0 ? ((r.cr / (r.inp + r.cr)) * 100).toFixed(0) : '0';
                const dot = SERIES_COLORS[idx % SERIES_COLORS.length];
                const valLbl = r.isFallback && !state.pricing.includeFallback ? 'unpriced' : `~${fmtUsd(r.cost, true)}`;
                return `
                  <tr data-model="${esc(r.model)}" style="${sel ? 'background:var(--accent-soft);' : ''}">
                    <td><span class="model-name"><span class="dot" style="background:${dot}"></span>${esc(prettyModel(r.model))}</span></td>
                    <td class="num" style="color:var(--fg-2);">${fmtInt(r.steps)}</td>
                    <td class="num" style="color:var(--c1);">${hit}%</td>
                    <td class="num" style="font-weight:600;">${r.isEst ? '~' : ''}${fmtCompact(r.total)}</td>
                    <td class="num" style="color:var(--c5);">${valLbl}</td>
                    <td class="num" style="color:var(--fg-3);">${pct}%</td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `;
    container.querySelectorAll('tr[data-model]').forEach((tr) => {
      tr.addEventListener('click', () => {
        const m = tr.dataset.model;
        state.model = state.model === m ? 'all' : m;
        render();
      });
    });
    return;
  }

  const maxTotal = rows[0].total || 1;
  container.innerHTML = rows
    .map((r, idx) => {
      const sel = state.model === r.model;
      const dim = state.model !== 'all' && !sel;
      const pct = data.grand > 0 ? ((r.total / data.grand) * 100).toFixed(1) : '0.0';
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
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(prettyModel(r.model))}</span>
              ${r.isEst ? '<span class="badge badge-warn">Est.</span>' : ''}
              <span class="label-muted tnum">(${fmtInt(r.steps)} calls)</span>
            </span>
            <span class="model-nums tnum">
              <span class="hide-sm">Cache ${hit}%</span>
              <span style="color:var(--c5);" title="Est. API-equiv. value">${r.isFallback && !state.pricing.includeFallback ? 'unpriced' : `~${fmtUsd(r.cost, true)}`}</span>
              <span style="color:var(--fg-1);font-weight:600;">${r.isEst ? '~' : ''}${fmtCompact(r.total)} <span class="label-muted" style="font-weight:400;">(${pct}%)</span></span>
            </span>
          </div>
          <div class="model-bar" style="${r.isEst ? 'opacity:0.72;' : ''}">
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

function buildKpiCardsHtml(s) {
  const cards = [
    {
      label: s.estTot > 0 ? 'Total (Exact + Est.)' : 'Total Tokens',
      value: fmtCompact(s.total),
      sub: s.estTot > 0 ? `${fmtCompact(s.exactTot)} exact + ~${fmtCompact(s.estTot)} est.` : `${fmtInt(s.total)} exact`,
      foot: s.steps > 0 ? `~${fmtCompact(s.total / s.steps)} / model call` : '—',
      dot: 'var(--accent)',
    },
    {
      label: 'Uncached Input',
      value: fmtCompact(s.inp),
      sub: `${s.totalIn > 0 ? ((s.inp / s.totalIn) * 100).toFixed(1) : '0.0'}% of input`,
      foot: `${fmtInt(s.inp)} tokens`,
      dot: 'var(--c2)',
    },
    {
      label: 'Cache Read',
      value: fmtCompact(s.cr),
      sub: `${s.hitPct}% cache hit rate`,
      foot: `${fmtInt(s.cr)} tokens`,
      dot: 'var(--c1)',
      subColor: 'var(--c1)',
    },
    {
      label: 'Output Tokens',
      value: fmtCompact(s.out),
      sub: `${fmtCompact(s.think)} thinking (${s.thinkPct}%)`,
      foot: `${fmtCompact(s.visibleOut)} visible response`,
      dot: 'var(--c3)',
    },
    {
      label: 'Activity',
      value: fmtInt(s.steps),
      sub: 'model calls',
      foot: s.estConvs > 0 ? `${s.exactConvs} exact · ${s.estConvs} legacy` : `${s.exactConvs} exact sessions`,
      dot: 'var(--c4)',
    },
    {
      label: 'Est. API Value',
      value: `~${fmtUsd(s.cost, true)}`,
      sub: `Saved ${fmtUsd(s.cacheSavings, true)} (${Math.round(s.savingsPctNum)}% off)`,
      foot: `<span style="display:flex;align-items:center;justify-content:space-between;gap:6px;"><span class="trunc">${s.hasFallbackPricing ? 'Est. API-equiv. · fallback' : s.unpricedTokens > 0 ? `Est. API-equiv. · partial` : 'Est. API-equiv.'}</span><button class="link-btn open-pricing-btn" type="button" style="flex-shrink:0;">Rates</button></span>`,
      dot: 'var(--c5)',
      valColor: 'var(--c5)',
      subColor: 'var(--c1)',
      title: PRICING_DISCLAIMER,
    },
  ];
  return cards
    .map(
      (c) => `
      <div class="kpi" ${c.title ? `title="${esc(c.title)}"` : ''}>
        <div class="kpi-top">
          <span>${c.label}</span>
          <span class="dot" style="background:${c.dot}"></span>
        </div>
        <div class="kpi-val tnum" style="${c.valColor ? `color:${c.valColor}` : ''}">${c.value}</div>
        <div class="kpi-sub tnum" style="${c.subColor ? `color:${c.subColor}` : ''}">${c.sub}</div>
        <div class="kpi-foot tnum">${c.foot}</div>
      </div>
    `
    )
    .join('');
}

function buildCostWidgetInnerHtml(s) {
  const totCost = s.cost > 0 ? s.cost : 1;
  const pCr = ((s.cacheReadCost / totCost) * 100).toFixed(1);
  const pIn = ((s.uncachedCost / totCost) * 100).toFixed(1);
  const pOut = ((s.outputCost / totCost) * 100).toFixed(1);
  const fallbackNote = s.hasFallbackPricing
    ? `<span class="badge badge-warn" title="Some unmapped or legacy models used conservative fallback reference rates">Incl. fallback (${fmtUsd(s.fallbackCost, true)})</span>`
    : s.unpricedTokens > 0
      ? `<span class="badge">${fmtCompact(s.unpricedTokens)} unpriced</span>`
      : '<span class="badge badge-ok">Matched rates</span>';

  return `
    <div class="flex-between" style="align-items:baseline;">
      <div><div style="font-size:26px;font-weight:700;color:var(--c5);" class="tnum">~${fmtUsd(s.cost)}</div><div class="label-muted">Est. API-equiv. value</div></div>
      <div style="text-align:right;" class="tnum"><div style="font-size:16px;font-weight:700;color:var(--c1);">${fmtUsd(s.cacheSavings)} <span style="font-size:12px;font-weight:500;">saved (${s.savingsPct}%)</span></div><div class="label-muted">Without cache: ${fmtUsd(s.costWithoutCache)}</div></div>
    </div>
    <div style="margin:10px 0 6px;">
      <div class="split-bar" style="height:10px;"><div style="width:${pCr}%;background:var(--c1)"></div><div style="width:${pIn}%;background:var(--c2)"></div><div style="width:${pOut}%;background:var(--c3)"></div></div>
      <div class="flex-between tnum" style="font-size:11.5px;color:var(--fg-2);"><span>Cache: <strong>${fmtUsd(s.cacheReadCost, true)}</strong></span><span>Uncached: <strong>${fmtUsd(s.uncachedCost, true)}</strong></span><span>Output: <strong>${fmtUsd(s.outputCost, true)}</strong></span></div>
    </div>
    <div class="comp-stats" style="margin-top:6px;">
      <div class="stat-row"><span class="label-muted">Top Cost Model</span><span class="tnum trunc" style="font-weight:500;max-width:62%;">${s.topCostModel ? `${esc(prettyModel(s.topCostModel[0]))} (~${fmtUsd(s.topCostModel[1], true)})` : '—'}</span></div>
      <div class="stat-row" style="align-items:center;">${fallbackNote}<button class="link-btn open-pricing-btn" type="button">Pricing Table &amp; Overrides</button></div>
    </div>
  `;
}

function buildThinkingCardInnerHtml(s, timelineRows) {
  const avgThink = s.steps > 0 ? s.think / s.steps : 0;
  const thinkPct = s.out > 0 ? (s.think / s.out) * 100 : 0;
  const visPct = Math.max(0, 100 - thinkPct);
  const vals = timelineRows.map((r) => r.think);
  const maxT = Math.max(1, ...vals);
  const sw = 340, sh = 54;
  let spark = '<div class="label-muted" style="padding:10px 0;">No thinking token trend in window.</div>';
  if (vals.length > 1) {
    const pts = vals
      .map((v, i) => `${((i / (vals.length - 1)) * sw).toFixed(1)},${(sh - 6 - (v / maxT) * (sh - 12)).toFixed(1)}`)
      .join(' ');
    spark = `
      <svg width="100%" height="${sh}" viewBox="0 0 ${sw} ${sh}" style="display:block;">
        <polyline points="${pts}" fill="none" stroke="var(--c4)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
      </svg>
    `;
  }
  return `
    <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;">
      <div>
        <div style="font-size:26px;font-weight:700;color:var(--c4);" class="tnum">${s.out > 0 ? s.thinkPct + '%' : '0.0%'}</div>
        <div class="label-muted">of total output tokens</div>
      </div>
      <div style="text-align:right;" class="tnum">
        <div style="font-size:14px;font-weight:600;">${fmtCompact(s.think)} <span class="label-muted" style="font-weight:400;">think</span></div>
        <div class="label-muted">~${fmtCompact(avgThink)} / call</div>
      </div>
    </div>
    <div style="margin:8px 0 4px;">
      <div class="split-bar" style="height:10px;">
        <div style="width:${thinkPct.toFixed(1)}%;background:var(--c4)"></div>
        <div style="width:${visPct.toFixed(1)}%;background:var(--c3)"></div>
      </div>
      <div class="stat-row label-muted tnum">
        <span>Thinking: ${fmtCompact(s.think)}</span>
        <span>Visible: ${fmtCompact(s.visibleOut)}</span>
      </div>
    </div>
    <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--bd-2);">
      <div class="label-muted" style="margin-bottom:4px;">Thinking trend across periods</div>
      ${spark}
    </div>
  `;
}

function renderConvRowsHtml(visible) {
  if (!visible.length) {
    return '<tr><td colspan="10" class="empty-state">No conversations match your filters.</td></tr>';
  }
  return visible
    .map((sc) => {
      const { id, title, sub, last, steps, inp, cr, out, total, models, isEst, proj, cost, unpricedTokens } = sc;
      const t = isEst ? '~' : '';
      const isFocused = state.conversationId === id;
      const costLbl = cost > 0 ? `~${fmtUsd(cost, true)}` : unpricedTokens > 0 ? 'unpriced' : '$0.00';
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
            <span class="badge proj-chip" data-proj="${esc(proj || 'No Project / General')}" style="max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;" title="Filter by project">${esc(proj || 'No Project / General')}</span>
          </td>
          <td class="tnum" style="color:var(--fg-2);white-space:nowrap;">${esc(last || '—')}</td>
          <td class="num tnum" style="color:var(--fg-2);">${t}${fmtInt(steps)}</td>
          <td class="num tnum" style="color:var(--c2);">${t}${fmtCompact(inp)}</td>
          <td class="num tnum" style="color:var(--c1);">${t}${fmtCompact(cr)}</td>
          <td class="num tnum" style="color:var(--c3);">${t}${fmtCompact(out)}</td>
          <td class="num tnum" style="font-weight:600;">${t}${fmtCompact(total)}</td>
          <td class="num tnum" style="color:var(--c5);" title="Est. API-equiv. value">${costLbl}</td>
          <td class="num">
            <button class="btn focus-conv-btn ${isFocused ? 'btn-primary' : ''}" data-focus-id="${esc(id)}" style="padding:3px 8px;">${isFocused ? 'Focused' : 'Focus'}</button>
          </td>
        </tr>
      `;
    })
    .join('');
}

function wireConvTable(tbody) {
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
    tr.addEventListener('click', () => {
      const id = tr.dataset.id;
      openDetailModal(lastScopedConvMap.get(id) || convById[id]);
    });
  });
}

function sortConvs(list) {
  return list.sort((a, b) => {
    switch (state.sort) {
      case 'cost': return b.cost - a.cost;
      case 'uncached': return b.inp - a.inp;
      case 'cache': return b.cr - a.cr;
      case 'output': return b.out - a.out;
      case 'steps': return b.steps - a.steps;
      case 'recent': return (b.last || '').localeCompare(a.last || '');
      case 'oldest': return (a.first || '9999').localeCompare(b.first || '9999');
      default: return b.total - a.total;
    }
  });
}

// =========================================================================
// FACE 1: SIMPLE RENDERER (Lazy — runs ONLY when state.face === 'simple')
// =========================================================================

function renderSimpleFace(summary, timelineGrouped, convs) {
  const kpiEl = document.getElementById('simpleKpiGrid');
  kpiEl.innerHTML = `
    <div class="kpi">
      <div class="kpi-top"><span>Total Tokens</span><span class="dot" style="background:var(--accent)"></span></div>
      <div class="kpi-val kpi-val-lg tnum">${fmtCompact(summary.total)}</div>
      <div class="kpi-sub tnum">${summary.estTot > 0 ? `${fmtCompact(summary.exactTot)} exact · ~${fmtCompact(summary.estTot)} est.` : `${fmtInt(summary.total)} exact`}</div>
    </div>
    <div class="kpi kpi-hero">
      <div style="min-width:0;flex:1;">
        <div class="kpi-top"><span>Cache Hit Rate</span></div>
        <div class="kpi-val kpi-val-lg tnum" style="color:var(--c1);">${summary.hitPct}%</div>
        <div class="kpi-sub tnum">${fmtCompact(summary.cr)} cached reads</div>
      </div>
      ${buildOrbitalDialSvg(summary.hitNum, 74, true)}
    </div>
    <div class="kpi">
      <div class="kpi-top"><span>Output &amp; Thinking</span><span class="dot" style="background:var(--c3)"></span></div>
      <div class="kpi-val kpi-val-lg tnum">${fmtCompact(summary.out)}</div>
      <div class="kpi-sub tnum" style="color:var(--c4);">${fmtCompact(summary.think)} thinking (${summary.thinkPct}%)</div>
    </div>
    <div class="kpi">
      <div class="kpi-top"><span>Model Calls</span><span class="dot" style="background:var(--c4)"></span></div>
      <div class="kpi-val kpi-val-lg tnum">${fmtInt(summary.steps)}</div>
      <div class="kpi-sub tnum">${summary.exactConvs} exact${summary.estConvs > 0 ? ` · ${summary.estConvs} legacy` : ' sessions'}</div>
    </div>
  `;

  const costStrip = document.getElementById('simpleCostStrip');
  const fallbackBadge = summary.hasFallbackPricing
    ? `<span class="badge badge-warn" title="Includes conservative fallback reference rates for unmapped or legacy models">Incl. fallback rates</span>`
    : summary.unpricedTokens > 0
      ? `<span class="badge">${fmtCompact(summary.unpricedTokens)} unpriced</span>`
      : '';
  costStrip.innerHTML = `
    <div class="cost-strip-metrics tnum" title="${esc(PRICING_DISCLAIMER)}">
      <div class="cost-strip-item">
        <span class="label-muted">Est. API-equiv. Value</span>
        <span class="cost-strip-val" style="color:var(--c5);">~${fmtUsd(summary.cost)}</span>
      </div>
      <div class="cost-strip-item">
        <span class="label-muted">Saved by Prompt Caching</span>
        <span class="cost-strip-val" style="color:var(--c1);">${fmtUsd(summary.cacheSavings)} <span style="font-size:12px;font-weight:500;">(${summary.savingsPct}% off)</span></span>
      </div>
      <div class="cost-strip-item hide-sm">
        <span class="label-muted">Without Cache</span>
        <span style="font-size:14px;font-weight:600;color:var(--fg-2);">${fmtUsd(summary.costWithoutCache)}</span>
      </div>
    </div>
    <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
      ${fallbackBadge}
      <button class="btn open-pricing-btn" type="button" style="padding:4px 9px;">Pricing Rates</button>
    </div>
  `;

  document.getElementById('simpleTimelineHeading').textContent =
    state.granularity === 'month' ? 'Monthly Usage Timeline' : 'Daily Usage Timeline';
  document.getElementById('simpleTimelineLegend').innerHTML = buildTimelineLegendHtml('all');
  renderTimelineInto(document.getElementById('simpleTimelineContainer'), timelineGrouped, {
    style: 'stacked',
    mode: 'all',
    plotH: 175,
  });

  const projData = groupProjects();
  document.getElementById('simpleProjCount').textContent = `${projData.rows.length} projects`;
  renderProjectListInto(document.getElementById('simpleTopProjects'), projData, {
    limit: 5,
    style: 'bars',
    compact: true,
  });

  const topChats = [...convs].sort((a, b) => b.total - a.total).slice(0, 5);
  document.getElementById('simpleChatCount').textContent = `${convs.length} matching`;
  const chatWrap = document.getElementById('simpleTopChats');
  if (!topChats.length) {
    chatWrap.innerHTML = '<div class="empty-state">No conversations in this filter window.</div>';
  } else {
    chatWrap.innerHTML = topChats
      .map((sc) => {
        const { id, title, sub, last, total, isEst, proj } = sc;
        const isFocused = state.conversationId === id;
        return `
          <div class="simple-chat-row" data-id="${esc(id)}">
            <div style="min-width:0;flex:1;">
              <div style="display:flex;align-items:center;gap:6px;">
                ${isEst ? '<span class="badge badge-warn">Est.</span>' : ''}
                ${sub ? '<span class="badge">Sub</span>' : ''}
                <span class="conv-title" style="max-width:260px;">${esc(title)}</span>
              </div>
              <div class="conv-meta">${esc(proj || 'No Project / General')} · ${esc(last || '—')}</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
              <span class="tnum" style="font-weight:600;">${isEst ? '~' : ''}${fmtCompact(total)}</span>
              <button class="btn focus-conv-btn ${isFocused ? 'btn-primary' : ''}" data-focus-id="${esc(id)}" style="padding:3px 8px;">${isFocused ? 'Focused' : 'Focus'}</button>
            </div>
          </div>
        `;
      })
      .join('');

    chatWrap.querySelectorAll('.focus-conv-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.focusId;
        state.conversationId = state.conversationId === id ? null : id;
        state.granularity = state.conversationId ? 'day' : 'month';
        state.selectedPeriod = null;
        render();
      });
    });
    chatWrap.querySelectorAll('.simple-chat-row[data-id]').forEach((row) => {
      row.addEventListener('click', () => {
        const id = row.dataset.id;
        openDetailModal(lastScopedConvMap.get(id) || convById[id]);
      });
    });
  }
}

// =========================================================================
// FACE 2: CUSTOMIZABLE RENDERER (Lazy — renders ONLY enabled widgets!)
// =========================================================================

function renderCustomizableFace(summary, timelineGrouped, convs) {
  const grid = document.getElementById('customGrid');
  const w = state.custom.widgets;
  const activeCount = Object.values(w).filter(Boolean).length;

  if (activeCount === 0) {
    grid.innerHTML =
      '<div class="card span-full empty-state">All widgets are hidden. Enable widgets in the <strong>Customize Charts</strong> panel.</div>';
    return;
  }

  const parts = [];
  if (w.kpis) {
    parts.push(`<section class="span-full kpi-grid" id="custKpis">${buildKpiCardsHtml(summary)}</section>`);
  }
  if (w.cost) {
    parts.push(`
      <article class="card" title="${esc(PRICING_DISCLAIMER)}">
        <div class="card-head">
          <div>
            <h2>API Value &amp; Cache Savings</h2>
            <p>Est. API-equiv. from public token rates</p>
          </div>
          <span class="badge">Est. API-equiv.</span>
        </div>
        ${buildCostWidgetInnerHtml(summary)}
      </article>
    `);
  }
  if (w.timeline) {
    const tType = state.custom.timelineType;
    parts.push(`
      <article class="card ${!w.composition ? 'span-full' : ''}" style="display:flex;flex-direction:column;">
        <div class="card-head">
          <div>
            <h2>${state.granularity === 'month' ? 'Monthly' : 'Daily'} Usage Timeline</h2>
            <p>Click any period to filter</p>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:5px;">
            <div class="seg" data-inline-gran>
              <button class="seg-btn ${state.granularity === 'month' ? 'active' : ''}" data-gran="month">M</button>
              <button class="seg-btn ${state.granularity === 'day' ? 'active' : ''}" data-gran="day">D</button>
            </div>
            <div class="seg" data-inline-timeline>
              <button class="seg-btn ${tType === 'stacked' ? 'active' : ''}" data-val="stacked">Bar</button>
              <button class="seg-btn ${tType === 'area' ? 'active' : ''}" data-val="area">Area</button>
              <button class="seg-btn ${tType === 'line' ? 'active' : ''}" data-val="line">Line</button>
              <button class="seg-btn ${tType === 'heatmap' ? 'active' : ''}" data-val="heatmap">Heat</button>
            </div>
          </div>
        </div>
        <div class="legend">${buildTimelineLegendHtml(state.chartMode)}</div>
        <div id="custTimelineSlot" class="scroll-x" style="min-height:210px;"></div>
      </article>
    `);
  }
  if (w.composition) {
    const cType = state.custom.compositionType;
    const compVis =
      cType === 'orbital'
        ? buildOrbitalDialSvg(summary.hitNum, 158, false)
        : cType === 'donut'
          ? buildDonutSvg(summary, 158)
          : cType === 'treemap'
            ? buildTreemapSvg(summary)
            : buildStripCompositionHtml(summary);
    parts.push(`
      <article class="card ${!w.timeline ? 'span-full' : ''}" style="display:flex;flex-direction:column;justify-content:space-between;gap:10px;">
        <div class="card-head" style="margin-bottom:0;">
          <div>
            <h2>Token Composition</h2>
            <p>Efficiency &amp; breakdown</p>
          </div>
          <div class="seg" data-inline-comp>
            <button class="seg-btn ${cType === 'orbital' ? 'active' : ''}" data-val="orbital">Orbital</button>
            <button class="seg-btn ${cType === 'donut' ? 'active' : ''}" data-val="donut">Donut</button>
            <button class="seg-btn ${cType === 'treemap' ? 'active' : ''}" data-val="treemap">Tree</button>
            <button class="seg-btn ${cType === 'strip' ? 'active' : ''}" data-val="strip">Strip</button>
          </div>
        </div>
        <div class="donut-wrap">${compVis}</div>
        <div class="comp-stats">${buildCompositionStatsHtml(summary)}</div>
      </article>
    `);
  }
  if (w.thinking) {
    parts.push(`
      <article class="card">
        <div class="card-head">
          <div>
            <h2>Thinking vs. Visible Output</h2>
            <p>Reasoning share &amp; trajectory</p>
          </div>
        </div>
        ${buildThinkingCardInnerHtml(summary, timelineGrouped.rows)}
      </article>
    `);
  }
  if (w.projects) {
    const bType = state.custom.breakdownType;
    parts.push(`
      <article class="card">
        <div class="card-head">
          <div>
            <h2>Usage by Project</h2>
            <p>Click any project to filter</p>
          </div>
          <div class="seg" data-inline-breakdown>
            <button class="seg-btn ${bType === 'bars' ? 'active' : ''}" data-val="bars">Bars</button>
            <button class="seg-btn ${bType === 'table' ? 'active' : ''}" data-val="table">Table</button>
          </div>
        </div>
        <div id="custProjectsSlot" class="model-list"></div>
      </article>
    `);
  }
  if (w.models) {
    const bType = state.custom.breakdownType;
    parts.push(`
      <article class="card">
        <div class="card-head">
          <div>
            <h2>Usage by Model</h2>
            <p>Click any model to filter</p>
          </div>
          <div class="seg" data-inline-breakdown>
            <button class="seg-btn ${bType === 'bars' ? 'active' : ''}" data-val="bars">Bars</button>
            <button class="seg-btn ${bType === 'table' ? 'active' : ''}" data-val="table">Table</button>
          </div>
        </div>
        <div id="custModelsSlot" class="model-list"></div>
      </article>
    `);
  }
  if (w.conversations) {
    const sorted = sortConvs([...convs]);
    const vis = sorted.slice(0, 15);
    parts.push(`
      <article class="card span-full">
        <div class="card-head">
          <div>
            <h2>Conversations Explorer</h2>
            <p>Showing top ${vis.length} of ${sorted.length} matching sessions (click row for details)</p>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Conversation</th>
                <th>Project</th>
                <th>Last Active</th>
                <th class="num">Calls</th>
                <th class="num">Uncached In</th>
                <th class="num">Cache Read</th>
                <th class="num">Output</th>
                <th class="num">Total</th>
                <th class="num" title="${esc(PRICING_DISCLAIMER)}">Est. Value</th>
                <th class="num">Focus</th>
              </tr>
            </thead>
            <tbody id="custConvTbody">${renderConvRowsHtml(vis)}</tbody>
          </table>
        </div>
      </article>
    `);
  }

  grid.innerHTML = parts.join('');

  // Mount dynamic SVG/interactive slots ONLY for enabled widgets
  if (w.timeline) {
    const slot = document.getElementById('custTimelineSlot');
    if (slot) {
      renderTimelineInto(slot, timelineGrouped, {
        style: state.custom.timelineType,
        mode: state.chartMode,
        plotH: 170,
      });
    }
  }
  if (w.projects) {
    const slot = document.getElementById('custProjectsSlot');
    if (slot) {
      renderProjectListInto(slot, groupProjects(), {
        limit: 8,
        style: state.custom.breakdownType,
        compact: true,
      });
    }
  }
  if (w.models) {
    const slot = document.getElementById('custModelsSlot');
    if (slot) {
      renderModelListInto(slot, groupModels(), { style: state.custom.breakdownType });
    }
  }
  if (w.conversations) {
    const tb = document.getElementById('custConvTbody');
    if (tb) wireConvTable(tb);
  }

  // Inline card-level switcher listeners
  grid.querySelectorAll('[data-inline-gran] [data-gran]').forEach((b) => {
    b.addEventListener('click', () => {
      state.granularity = b.dataset.gran;
      state.selectedPeriod = null;
      render();
    });
  });
  grid.querySelectorAll('[data-inline-timeline] [data-val]').forEach((b) => {
    b.addEventListener('click', () => {
      state.custom.timelineType = b.dataset.val;
      savePrefs(true);
      render();
    });
  });
  grid.querySelectorAll('[data-inline-comp] [data-val]').forEach((b) => {
    b.addEventListener('click', () => {
      state.custom.compositionType = b.dataset.val;
      savePrefs(true);
      render();
    });
  });
  grid.querySelectorAll('[data-inline-breakdown] [data-val]').forEach((b) => {
    b.addEventListener('click', () => {
      state.custom.breakdownType = b.dataset.val;
      savePrefs(true);
      render();
    });
  });
}

// =========================================================================
// FACE 3: FULL DETAILED RENDERER (Lazy — runs ONLY when state.face === 'detailed')
// =========================================================================

function renderDetailedFace(summary, timelineGrouped, convs) {
  document.getElementById('kpiGrid').innerHTML = buildKpiCardsHtml(summary);

  document.getElementById('timelineHeading').textContent =
    state.granularity === 'month' ? 'Monthly Usage Timeline' : 'Daily Usage Timeline';
  document.getElementById('timelineLegend').innerHTML = buildTimelineLegendHtml(state.chartMode);
  renderTimelineInto(document.getElementById('timelineContainer'), timelineGrouped, {
    style: 'stacked',
    mode: state.chartMode,
    plotH: 192,
  });

  document.getElementById('donutContainer').innerHTML = buildOrbitalDialSvg(summary.hitNum, 166, false);
  document.getElementById('compositionStats').innerHTML = buildCompositionStatsHtml(summary);

  const projData = groupProjects();
  document.getElementById('projectCountBadge').textContent = `${projData.rows.length} projects`;
  const toggleBtn = document.getElementById('toggleAllProjectsBtn');
  if (projData.rows.length > 10) {
    toggleBtn.classList.remove('hidden');
    toggleBtn.textContent = state.showAllProjects ? 'Show Top 10' : `Show All (${projData.rows.length})`;
  } else {
    toggleBtn.classList.add('hidden');
  }
  renderProjectListInto(document.getElementById('projectBreakdown'), projData, {
    limit: state.showAllProjects ? null : 10,
    style: 'bars',
  });

  const modData = groupModels();
  document.getElementById('modelCountBadge').textContent = `${modData.rows.length} entries`;
  renderModelListInto(document.getElementById('modelBreakdown'), modData, { style: 'bars' });

  renderDetailedConversations(convs);
}

function renderDetailedConversations(preFiltered) {
  const base = preFiltered || buildScopedConvs(getFilteredBuckets(), true);
  const filtered = sortConvs([...base]);
  const limit = state.showAllConvs ? filtered.length : 30;
  const visible = filtered.slice(0, limit);
  document.getElementById('convCountSubtitle').textContent =
    `Showing ${visible.length} of ${filtered.length} matching sessions (click row for details, or Focus to filter entire dashboard)`;
  document.getElementById('loadMoreWrap').classList.toggle('hidden', filtered.length <= limit);

  const tbody = document.getElementById('convTableBody');
  tbody.innerHTML = renderConvRowsHtml(visible);
  wireConvTable(tbody);
}

// =========================================================================
// TOOLTIP, MODAL, EXPORT, AND MASTER RENDER LOOP
// =========================================================================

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

function openDetailModal(entry) {
  if (!entry) return;
  const isScopedObj = !Array.isArray(entry);
  const c = isScopedObj ? entry.conv : entry;
  const [id, title, sub, lifeFirst, lifeLast, lifeSteps, lifeIn, lifeCr, lifeOut, lifeThink, lifeModels, isEst, proj, parentId, uiSteps] = c;
  const first = isScopedObj ? entry.first : lifeFirst;
  const last = isScopedObj ? entry.last : lifeLast;
  const steps = isScopedObj ? entry.steps : lifeSteps;
  const inp = isScopedObj ? entry.inp : lifeIn;
  const cr = isScopedObj ? entry.cr : lifeCr;
  const out = isScopedObj ? entry.out : lifeOut;
  const think = isScopedObj ? entry.think : lifeThink;
  const models = isScopedObj ? entry.models : lifeModels;
  const totalIn = inp + cr;
  const tot = totalIn + out;
  const lifeTot = lifeIn + lifeCr + lifeOut;
  const isFilteredSlice = isScopedObj && (tot < lifeTot || steps < lifeSteps);
  const hit = totalIn > 0 ? ((cr / totalIn) * 100).toFixed(1) : '0.0';
  const t = isEst ? '~' : '';
  const isFocused = state.conversationId === id;
  const cc = isScopedObj
    ? entry
    : convCostMap[id] || {
        cost: 0,
        cacheSavings: 0,
        costWithoutCache: 0,
        uncachedCost: 0,
        cacheReadCost: 0,
        outputCost: 0,
        thinkingCostShare: 0,
        hasFallback: false,
        unpricedTokens: 0,
      };
  const savePct = cc.costWithoutCache > 0 ? ((cc.cacheSavings / cc.costWithoutCache) * 100).toFixed(1) : '0.0';

  document.getElementById('modalBadges').innerHTML = `
    <span class="badge">${sub ? 'Subagent Session' : 'Main Conversation'}</span>
    <span class="badge">${esc(proj || 'No Project / General')}</span>
    ${isFilteredSlice ? '<span class="badge badge-accent">Filtered View</span>' : ''}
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
    ${isFilteredSlice ? `<div class="modal-box" style="border-color:var(--accent);color:var(--fg-2);">Showing tokens matching your active dashboard filters. Lifetime total for this chat: <strong class="tnum">${t}${fmtInt(lifeTot)}</strong> tokens across <strong class="tnum">${t}${fmtInt(lifeSteps)}</strong> calls (${esc(lifeFirst === lifeLast ? lifeFirst : `${lifeFirst} → ${lifeLast}`)}).</div>` : ''}
    ${isEst ? `<div class="modal-box" style="border-color:var(--warning);color:var(--fg-2);">Encrypted pre-June-2026 <span class="mono">.pb</span> chat. Estimated at ~${fmtInt(DATA.meta.calibTokensPerUiStep)} tokens/UI step across its ${fmtInt(uiSteps || 0)} recorded steps.</div>` : ''}
    <div class="modal-grid tnum">
      <div class="modal-box"><div class="label-muted">Total Tokens</div><div style="font-size:16px;font-weight:700;margin-top:2px;">${t}${fmtInt(tot)}</div></div>
      <div class="modal-box"><div class="label-muted">Model Calls</div><div style="font-size:16px;font-weight:700;margin-top:2px;">${t}${fmtInt(steps)}</div></div>
      <div class="modal-box"><div class="label-muted">Uncached Input</div><div style="font-weight:600;margin-top:2px;color:var(--c2);">${t}${fmtInt(inp)}</div></div>
      <div class="modal-box"><div class="label-muted">Cache Read (${hit}%)</div><div style="font-weight:600;margin-top:2px;color:var(--c1);">${t}${fmtInt(cr)}</div></div>
      <div class="modal-box"><div class="label-muted">Output (Think / Visible)</div><div style="font-weight:600;margin-top:2px;color:var(--c3);">${t}${fmtInt(out)} <span class="label-muted" style="font-weight:400;">(${t}${fmtCompact(think)} / ${t}${fmtCompact(Math.max(0, out - think))})</span></div></div>
      <div class="modal-box"><div class="label-muted">Active Dates</div><div style="font-weight:600;margin-top:2px;">${esc(first === last ? first : `${first} → ${last}`)}</div></div>
    </div>
    <div class="modal-box tnum" title="${esc(PRICING_DISCLAIMER)}">
      <div class="flex-between" style="margin-bottom:6px;"><span style="font-weight:600;">Est. API-Equivalent Value &amp; Cache Savings</span><button class="link-btn open-pricing-btn" type="button">View Rates</button></div>
      <div class="flex-between" style="margin-bottom:6px;"><div><span style="font-size:17px;font-weight:700;color:var(--c5);">~${fmtUsd(cc.cost)}</span> <span class="label-muted">Est. API-equiv.</span></div><div style="color:var(--c1);font-weight:600;">Saved ${fmtUsd(cc.cacheSavings)} (${savePct}%)</div></div>
      <div class="cost-grid-3"><div>Uncached In<div style="font-weight:600;color:var(--c2);">${fmtUsd(cc.uncachedCost)}</div></div><div>Cache Read<div style="font-weight:600;color:var(--c1);">${fmtUsd(cc.cacheReadCost)}</div></div><div>Output <span class="label-muted">(incl. ${fmtUsd(cc.thinkingCostShare, true)} think)</span><div style="font-weight:600;color:var(--c3);">${fmtUsd(cc.outputCost)}</div></div></div>
      ${cc.hasFallback ? '<div class="label-muted" style="margin-top:5px;font-size:11px;">Includes conservative fallback reference rates for unmapped/legacy models.</div>' : ''}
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

async function exportCsv(app) {
  const rows = sortConvs(buildScopedConvs(getFilteredBuckets(), state.face === 'detailed'));
  const header = [
    'conversation_id',
    'project',
    'data_source',
    'type',
    'first_date',
    'last_date',
    'model_calls',
    'uncached_input',
    'cache_read',
    'output',
    'thinking',
    'total',
    'est_api_cost_usd',
    'est_cache_savings_usd',
    'models',
    'title',
  ];
  const safeCell = (v, isNum = false) => {
    let s = String(v ?? '');
    if (!isNum && /^[=+\-@\t\r]/.test(s)) {
      s = `'${s}`;
    }
    return `"${s.replace(/"/g, '""')}"`;
  };
  const lines = [
    header.join(','),
    ...rows.map((sc) =>
      [
        safeCell(sc.id),
        safeCell(sc.proj || 'No Project / General'),
        safeCell(sc.isEst ? 'legacy_pb_estimated' : 'exact'),
        safeCell(sc.sub ? 'subagent' : 'main'),
        safeCell(sc.first),
        safeCell(sc.last),
        safeCell(sc.steps, true),
        safeCell(sc.inp, true),
        safeCell(sc.cr, true),
        safeCell(sc.out, true),
        safeCell(sc.think, true),
        safeCell(sc.total, true),
        safeCell(sc.cost.toFixed(4), true),
        safeCell(sc.cacheSavings.toFixed(4), true),
        safeCell(sc.models.join('; ')),
        safeCell(sc.title),
      ].join(',')
    ),
  ];
  const csvText = lines.join('\n');
  const filename = `antigravity-token-usage-${getTodayLocal()}.csv`;

  // Prefer native local MCP file save (sandboxed iframes often block <a download>)
  if (app?.getHostCapabilities()?.serverTools) {
    try {
      const res = await app.callServerTool({ name: 'save_export_file', arguments: { filename, text: csvText } });
      if (res?.structuredContent?.ok && res.structuredContent.savedPath) {
        const btn = document.getElementById('exportCsvBtn');
        if (btn) {
          const prev = btn.textContent;
          btn.textContent = 'Saved to Downloads!';
          btn.title = res.structuredContent.savedPath;
          setTimeout(() => { btn.textContent = prev; }, 2200);
        }
        return;
      }
    } catch {}
  }

  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

// =========================================================================
// PRICING ASSUMPTIONS & LOCAL RATE OVERRIDES MODAL
// =========================================================================

function openPricingModal() {
  const modal = document.getElementById('pricingModal');
  const body = document.getElementById('pricingModalBody');
  const observedTotals = {};
  if (DATA && Array.isArray(DATA.buckets)) {
    for (let i = 0; i < DATA.buckets.length; i++) {
      const b = DATA.buckets[i];
      observedTotals[b[2]] = (observedTotals[b[2]] || 0) + b[3] + b[4] + b[5];
    }
  }
  const observedModels = Object.keys(observedTotals).sort((a, b) => observedTotals[b] - observedTotals[a]);
  const overrideCount = Object.keys(state.pricing.overrides || {}).length;

  body.innerHTML = `
    <div class="modal-box" style="border-color:var(--accent);color:var(--fg-2);">
      <strong>Disclosure:</strong> ${esc(PRICING_DISCLAIMER)} Thinking tokens are already included inside Output tokens in Antigravity logs and are never double-charged. Reference table updated: <span class="mono">${esc(PRICING_UPDATED_AT)}</span>.
    </div>

    <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;">
      <label class="toggle-row" style="flex:1;min-width:240px;">
        <span>Apply conservative fallback rates to unmapped (<span class="mono">model-id-*</span>) &amp; legacy <span class="mono">.pb</span> models</span>
        <input id="fallbackPricingToggle" type="checkbox" ${state.pricing.includeFallback ? 'checked' : ''} />
      </label>
      ${overrideCount > 0 ? `<button id="resetRatesBtn" class="btn">Reset ${overrideCount} Override${overrideCount === 1 ? '' : 's'}</button>` : ''}
    </div>

    ${observedModels.length ? `
      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
          <strong>Models in Your Local Logs (Custom $/1M Overrides)</strong>
          <button id="saveRatesBtn" class="btn btn-primary" style="padding:3px 10px;">Apply Custom Rates</button>
        </div>
        <div class="table-wrap">
          <table class="compact-table">
            <thead>
              <tr>
                <th>Model</th>
                <th>Matched Tier</th>
                <th class="num">In $/1M</th>
                <th class="num">Cache $/1M</th>
                <th class="num">Out $/1M</th>
              </tr>
            </thead>
            <tbody id="observedRatesTbody" class="tnum">
              ${observedModels
                .map((m) => {
                  const r = resolveModelPricing(m, state.pricing.overrides);
                  const badge = r.isCustom
                    ? '<span class="badge badge-accent">Custom</span>'
                    : r.isFallback
                      ? '<span class="badge badge-warn">Fallback</span>'
                      : `<span class="badge">${esc(r.label)}</span>`;
                  return `
                    <tr data-rate-model="${esc(m)}" style="cursor:default;">
                      <td class="mono" style="max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(m)}">${esc(prettyModel(m))}</td>
                      <td>${badge}</td>
                      <td class="num"><input class="rate-input" type="number" step="0.01" min="0" data-field="in" value="${r.inputPer1M}" aria-label="Input rate for ${esc(m)}" /></td>
                      <td class="num"><input class="rate-input" type="number" step="0.005" min="0" data-field="cr" value="${r.cacheReadPer1M}" aria-label="Cache read rate for ${esc(m)}" /></td>
                      <td class="num"><input class="rate-input" type="number" step="0.05" min="0" data-field="out" value="${r.outputPer1M}" aria-label="Output rate for ${esc(m)}" /></td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    ` : ''}

    <div>
      <div style="font-weight:600;margin-bottom:6px;">Built-In Offline Reference Rates (USD / 1M Tokens)</div>
      <div class="table-wrap">
        <table class="compact-table">
          <thead>
            <tr>
              <th>Model Family</th>
              <th class="num">Input</th>
              <th class="num">Cache Read</th>
              <th class="num">Output</th>
              <th class="num">&gt;200K Tier</th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody class="tnum">
            ${[...MODEL_PRICING_RULES, LEGACY_FALLBACK_RATE, UNMAPPED_FALLBACK_RATE]
              .map(
                (r) => `
                <tr style="cursor:default;">
                  <td><strong>${esc(r.label)}</strong> <span class="label-muted">(${esc(r.family)})</span></td>
                  <td class="num">$${r.inputPer1M.toFixed(2)}</td>
                  <td class="num" style="color:var(--c1);">$${r.cacheReadPer1M.toFixed(3)}</td>
                  <td class="num">$${r.outputPer1M.toFixed(2)}</td>
                  <td class="num" style="color:var(--fg-2);">${r.longCtx ? `$${r.longCtx.inputPer1M.toFixed(2)} / $${r.longCtx.outputPer1M.toFixed(2)}` : 'Flat'}</td>
                  <td class="label-muted">${esc(r.sourceNote)}</td>
                </tr>
              `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('fallbackPricingToggle')?.addEventListener('change', (e) => {
    state.pricing.includeFallback = e.target.checked;
    rebuildConvCostMap();
    savePrefs(false);
    render();
  });

  document.getElementById('saveRatesBtn')?.addEventListener('click', () => {
    const next = {};
    document.querySelectorAll('#observedRatesTbody tr[data-rate-model]').forEach((tr) => {
      const m = tr.dataset.rateModel;
      const base = resolveModelPricing(m, null);
      const vIn = parseFloat(tr.querySelector('input[data-field="in"]')?.value);
      const vCr = parseFloat(tr.querySelector('input[data-field="cr"]')?.value);
      const vOut = parseFloat(tr.querySelector('input[data-field="out"]')?.value);
      if (
        Number.isFinite(vIn) && vIn >= 0 &&
        Number.isFinite(vCr) && vCr >= 0 &&
        Number.isFinite(vOut) && vOut >= 0
      ) {
        const changed =
          Math.abs(vIn - base.inputPer1M) > 1e-6 ||
          Math.abs(vCr - base.cacheReadPer1M) > 1e-6 ||
          Math.abs(vOut - base.outputPer1M) > 1e-6;
        if (changed) {
          next[m] = { inputPer1M: vIn, cacheReadPer1M: vCr, outputPer1M: vOut };
        }
      }
    });
    state.pricing.overrides = next;
    rebuildConvCostMap();
    savePrefs(false);
    render();
    openPricingModal();
  });

  document.getElementById('resetRatesBtn')?.addEventListener('click', () => {
    state.pricing.overrides = {};
    rebuildConvCostMap();
    savePrefs(false);
    render();
    openPricingModal();
  });

  modal.classList.remove('hidden');
}

// =========================================================================
// 1-CLICK SHARE CARD & "ANTIGRAVITY WRAPPED" MODAL (LAZY RENDERED)
// =========================================================================

function getActiveScopeLabel() {
  if (state.selectedPeriod) return `Period ${state.selectedPeriod}`;
  if (state.range === '7d') return 'Last 7 Days';
  if (state.range === '30d') return 'Last 30 Days';
  if (state.range === '2026-H2') return "Jun–Dec '26";
  if (state.range === 'legacy') return 'Legacy Period';
  if (/^\d{4}$/.test(state.range)) return state.range;
  return 'All Time';
}

function setShareStatus(msg, isWarn = false) {
  const el = document.getElementById('shareStatusMsg');
  if (!el) return;
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.style.borderColor = isWarn ? 'var(--warning)' : 'var(--success)';
  el.textContent = msg;
  el.classList.remove('hidden');
}

function syncShareModalControls() {
  document.querySelectorAll('#shareModeSeg [data-share-mode]').forEach((b) => {
    b.classList.toggle('active', b.dataset.shareMode === state.share.mode);
  });
  document.querySelectorAll('#shareThemeSeg [data-share-theme]').forEach((b) => {
    b.classList.toggle('active', b.dataset.shareTheme === state.share.theme);
  });
  document.querySelectorAll('#shareAspectSeg [data-share-aspect]').forEach((b) => {
    b.classList.toggle('active', b.dataset.shareAspect === state.share.aspect);
  });
  const yearSel = document.getElementById('shareYearSelect');
  if (yearSel) {
    yearSel.classList.toggle('hidden', state.share.mode !== 'wrapped');
    if (state.share.year) yearSel.value = state.share.year;
  }
  const priv = document.getElementById('sharePrivacyToggle');
  if (priv) priv.checked = state.share.privacyMode;
  const cost = document.getElementById('shareCostToggle');
  if (cost) cost.checked = state.share.showCost;
  const handleInp = document.getElementById('shareHandleInput');
  if (handleInp && handleInp.value !== state.share.handle) {
    handleInp.value = state.share.handle;
  }
}

function updateSharePreview() {
  if (!DATA) return;
  syncShareModalControls();

  const buckets = state.share.mode === 'wrapped' ? DATA.buckets : getFilteredBuckets();
  const stats = computeShareStats(DATA, buckets, {
    mode: state.share.mode,
    year: state.share.year,
    scopeLabel: getActiveScopeLabel(),
    includeLegacy: state.includeLegacy,
    pricingOverrides: state.pricing.overrides,
    includeFallbackPricing: state.pricing.includeFallback,
  });
  lastShareStats = stats;

  const img = document.getElementById('sharePreviewImg');
  const empty = document.getElementById('shareEmptyState');
  const hint = document.getElementById('sharePreviewHint');
  const dlBtn = document.getElementById('shareDownloadBtn');
  const cpImgBtn = document.getElementById('shareCopyImgBtn');
  const cpTxtBtn = document.getElementById('shareCopyTextBtn');

  if (stats.isEmpty) {
    lastShareCanvas = null;
    img.classList.add('hidden');
    hint.classList.add('hidden');
    empty.classList.remove('hidden');
    dlBtn.disabled = true;
    cpImgBtn.disabled = true;
    cpTxtBtn.disabled = true;
    return;
  }

  empty.classList.add('hidden');
  img.classList.remove('hidden');
  hint.classList.remove('hidden');
  dlBtn.disabled = false;
  cpImgBtn.disabled = false;
  cpTxtBtn.disabled = false;

  const canvas = renderShareCardCanvas(stats, {
    theme: state.share.theme,
    aspect: state.share.aspect,
    privacyMode: state.share.privacyMode,
    showCost: state.share.showCost,
    handle: state.share.handle,
  });
  lastShareCanvas = canvas;
  img.src = canvas.toDataURL('image/png');
}

function openShareModal() {
  if (!DATA) return;
  setShareStatus('');
  const years = getAvailableYears(DATA);
  const yearSel = document.getElementById('shareYearSelect');
  if (yearSel) {
    const list = years.length ? years : [new Date().toISOString().slice(0, 4)];
    yearSel.innerHTML = list.map((y) => `<option value="${esc(y)}">${esc(y)}</option>`).join('');
    if (!state.share.year || !list.includes(state.share.year)) {
      state.share.year = list[0];
    }
    yearSel.value = state.share.year;
  }
  document.getElementById('shareModal').classList.remove('hidden');
  updateSharePreview();
}

function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    if (!canvas) return reject(new Error('No rendered card available'));
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Could not encode PNG'));
    }, 'image/png');
  });
}

function fallbackCopyText(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

function render() {
  if (!DATA) return;
  document.getElementById('tooltip').classList.add('hidden');
  updateControls();

  const scoped = getFilteredBuckets();
  const timelineBuckets = getFilteredBuckets({ ignorePeriod: true });
  const scopedConvsAll = buildScopedConvs(scoped, false);
  lastScopedConvMap = new Map(scopedConvsAll.map((sc) => [sc.id, sc]));
  const convsForView = state.face === 'detailed' ? buildScopedConvs(scoped, true) : scopedConvsAll;
  const summary = summarizeBuckets(scoped, scopedConvsAll);
  const timelineGrouped = groupTimeline(timelineBuckets, state.granularity === 'month');

  if (state.face === 'simple') {
    renderSimpleFace(summary, timelineGrouped, scopedConvsAll);
  } else if (state.face === 'customizable') {
    renderCustomizableFace(summary, timelineGrouped, scopedConvsAll);
  } else {
    renderDetailedFace(summary, timelineGrouped, convsForView);
  }
  lastRenderWidth = window.innerWidth;
}

function initStaticControls(app) {
  appRef = app;
  // 3-Face Mode Switcher
  document.getElementById('modeSwitcher').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-face]');
    if (!btn || btn.dataset.face === state.face) return;
    state.face = btn.dataset.face;
    if (state.face === 'simple' && (state.range === '2026-H2' || state.range === 'legacy')) {
      state.range = 'all';
    }
    savePrefs(false);
    render();
  });

  // Customize Drawer Controls
  const wt = document.getElementById('widgetToggles');
  wt.innerHTML = WIDGET_META.map(
    (item) => `
      <label class="toggle-row">
        <span>${item.label}</span>
        <input type="checkbox" data-widget="${item.id}" ${state.custom.widgets[item.id] ? 'checked' : ''} />
      </label>
    `
  ).join('');

  wt.addEventListener('change', (e) => {
    const id = e.target.dataset?.widget;
    if (!id) return;
    state.custom.widgets[id] = e.target.checked;
    savePrefs(true);
    render();
  });

  document.getElementById('pickTimelineType').addEventListener('click', (e) => {
    const b = e.target.closest('[data-val]');
    if (!b) return;
    state.custom.timelineType = b.dataset.val;
    savePrefs(true);
    render();
  });
  document.getElementById('pickCompType').addEventListener('click', (e) => {
    const b = e.target.closest('[data-val]');
    if (!b) return;
    state.custom.compositionType = b.dataset.val;
    savePrefs(true);
    render();
  });
  document.getElementById('pickBreakdownType').addEventListener('click', (e) => {
    const b = e.target.closest('[data-val]');
    if (!b) return;
    state.custom.breakdownType = b.dataset.val;
    savePrefs(true);
    render();
  });
  document.getElementById('pickDensity').addEventListener('click', (e) => {
    const b = e.target.closest('[data-val]');
    if (!b) return;
    state.custom.density = b.dataset.val;
    savePrefs(true);
    render();
  });
  document.getElementById('resetCustomBtn').addEventListener('click', () => {
    state.custom = {
      ...DEFAULT_CUSTOM,
      widgets: { ...DEFAULT_CUSTOM.widgets },
    };
    savePrefs(true);
    render();
  });
  document.getElementById('customizeToggleBtn').addEventListener('click', () => {
    state.custom.drawerOpen = !state.custom.drawerOpen;
    savePrefs(false);
    render();
  });
  document.getElementById('closeDrawerBtn').addEventListener('click', () => {
    state.custom.drawerOpen = false;
    savePrefs(false);
    render();
  });

  // Global Filter Controls
  buildRangePills();
  const rp = document.getElementById('rangePills');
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
    .map((s) => `<button class="seg-btn session-pill" data-session="${s.id}">${s.label}</button>`)
    .join('');
  sp.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-session]');
    if (!btn) return;
    state.session = btn.dataset.session;
    render();
  });

  const wireGran = (el) => {
    el.innerHTML = [
      { id: 'month', label: 'Monthly' },
      { id: 'day', label: 'Daily' },
    ]
      .map((g) => `<button class="seg-btn gran-pill" data-gran="${g.id}">${g.label}</button>`)
      .join('');
    el.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-gran]');
      if (!btn) return;
      state.granularity = btn.dataset.gran;
      state.selectedPeriod = null;
      render();
    });
  };
  wireGran(document.getElementById('granularityPills'));
  wireGran(document.getElementById('simpleGranSeg'));

  const cmp = document.getElementById('chartModePills');
  cmp.innerHTML = [
    { id: 'all', label: 'All Tokens' },
    { id: 'noncached', label: 'Uncached + Out' },
    { id: 'steps', label: 'Calls' },
  ]
    .map((m) => `<button class="seg-btn mode-pill" data-mode="${m.id}">${m.label}</button>`)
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

  // Debounced search for zero jank on large histories
  let searchTimer = null;
  document.getElementById('searchInput').addEventListener('input', (e) => {
    state.search = e.target.value;
    state.showAllConvs = false;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (state.face === 'detailed') renderDetailedConversations();
    }, 110);
  });

  document.getElementById('sortSelect').addEventListener('change', (e) => {
    state.sort = e.target.value;
    if (state.face === 'detailed') renderDetailedConversations();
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
  document.getElementById('clearSessionBtn').addEventListener('click', () => {
    state.session = 'all';
    render();
  });
  document.getElementById('clearProjectBtn').addEventListener('click', () => {
    state.project = 'all';
    state.showAllConvs = false;
    render();
  });
  document.getElementById('clearModelBtn').addEventListener('click', () => {
    state.model = 'all';
    render();
  });
  document.getElementById('toggleAllProjectsBtn').addEventListener('click', () => {
    state.showAllProjects = !state.showAllProjects;
    render();
  });
  document.getElementById('loadMoreBtn').addEventListener('click', () => {
    state.showAllConvs = true;
    renderDetailedConversations();
  });
  document.getElementById('exportCsvBtn').addEventListener('click', () => exportCsv(app));
  document.getElementById('shareCardBtn').addEventListener('click', openShareModal);

  // Global delegated trigger for Pricing Table & Assumptions modal
  document.addEventListener('click', (e) => {
    if (e.target.closest('.open-pricing-btn')) {
      e.stopPropagation();
      openPricingModal();
    }
  });

  // Modals: Detail, Share Card, and Pricing
  const modal = document.getElementById('detailModal');
  document.getElementById('closeModalBtn').addEventListener('click', () => modal.classList.add('hidden'));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.classList.add('hidden');
  });

  const shareModal = document.getElementById('shareModal');
  document.getElementById('closeShareModalBtn').addEventListener('click', () => shareModal.classList.add('hidden'));
  shareModal.addEventListener('click', (e) => {
    if (e.target === shareModal) shareModal.classList.add('hidden');
  });

  const pricingModal = document.getElementById('pricingModal');
  document.getElementById('closePricingModalBtn').addEventListener('click', () => pricingModal.classList.add('hidden'));
  pricingModal.addEventListener('click', (e) => {
    if (e.target === pricingModal) pricingModal.classList.add('hidden');
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!pricingModal.classList.contains('hidden')) pricingModal.classList.add('hidden');
      else if (!shareModal.classList.contains('hidden')) shareModal.classList.add('hidden');
      else if (!modal.classList.contains('hidden')) modal.classList.add('hidden');
    }
  });

  // Share Card Modal controls
  document.getElementById('shareModeSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-share-mode]');
    if (!b || b.dataset.shareMode === state.share.mode) return;
    state.share.mode = b.dataset.shareMode;
    setShareStatus('');
    updateSharePreview();
  });
  document.getElementById('shareYearSelect').addEventListener('change', (e) => {
    state.share.year = e.target.value;
    setShareStatus('');
    updateSharePreview();
  });
  document.getElementById('shareThemeSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-share-theme]');
    if (!b || b.dataset.shareTheme === state.share.theme) return;
    state.share.theme = b.dataset.shareTheme;
    savePrefs(false);
    setShareStatus('');
    updateSharePreview();
  });
  document.getElementById('shareAspectSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-share-aspect]');
    if (!b || b.dataset.shareAspect === state.share.aspect) return;
    state.share.aspect = b.dataset.shareAspect;
    savePrefs(false);
    setShareStatus('');
    updateSharePreview();
  });
  document.getElementById('sharePrivacyToggle').addEventListener('change', (e) => {
    state.share.privacyMode = e.target.checked;
    setShareStatus('');
    updateSharePreview();
  });
  document.getElementById('shareCostToggle').addEventListener('change', (e) => {
    state.share.showCost = e.target.checked;
    setShareStatus('');
    updateSharePreview();
  });
  document.getElementById('shareHandleInput').addEventListener('input', (e) => {
    state.share.handle = String(e.target.value || '').slice(0, 36);
    clearTimeout(shareHandleTimer);
    shareHandleTimer = setTimeout(() => {
      savePrefs(false);
      updateSharePreview();
    }, 80);
  });

  document.getElementById('shareDownloadBtn').addEventListener('click', async () => {
    if (!lastShareCanvas || !lastShareStats || lastShareStats.isEmpty) return;
    const dlBtn = document.getElementById('shareDownloadBtn');
    const filename =
      state.share.mode === 'wrapped'
        ? `antigravity-wrapped-${state.share.year || '2026'}.png`
        : `antigravity-token-usage-${(state.selectedPeriod || state.range || 'all').replace(/[^a-z0-9_-]/gi, '-')}.png`;
    const dataUrl = lastShareCanvas.toDataURL('image/png');

    // 1. Prefer native local MCP file save to ~/Downloads (works reliably inside sandboxed iframes)
    if (app.getHostCapabilities()?.serverTools) {
      dlBtn.disabled = true;
      dlBtn.textContent = 'Saving...';
      try {
        const res = await app.callServerTool({
          name: 'save_export_file',
          arguments: { filename, dataBase64: dataUrl },
        });
        const sc = res?.structuredContent;
        if (sc?.ok && sc.savedPath) {
          setShareStatus(`Saved PNG to ${sc.savedPath}`);
          return;
        }
        if (sc?.error) throw new Error(sc.error);
      } catch {
        // Older server session without save_export_file — fall through to browser download
      } finally {
        dlBtn.disabled = false;
        dlBtn.textContent = 'Download PNG';
      }
    }

    // 2. Browser fallback outside Antigravity MCP host
    try {
      const blob = await canvasToPngBlob(lastShareCanvas);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setShareStatus(`Downloaded ${filename} (if blocked by sandbox, restart token-usage MCP server to enable direct Downloads saving)`);
    } catch {
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = filename;
      a.click();
      setShareStatus(`Downloaded ${filename}`);
    }
  });

  document.getElementById('shareCopyImgBtn').addEventListener('click', async () => {
    if (!lastShareCanvas || !lastShareStats || lastShareStats.isEmpty) return;
    const cpBtn = document.getElementById('shareCopyImgBtn');
    // 1. Try browser Clipboard API first
    try {
      if (navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof ClipboardItem !== 'undefined') {
        const blob = await canvasToPngBlob(lastShareCanvas);
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        setShareStatus('PNG image copied to clipboard! Paste directly into X, Discord, Reddit, or Slack.');
        return;
      }
    } catch {}

    // 2. Fallback to native OS clipboard via local MCP server tool (bypasses iframe sandbox blocks)
    if (app.getHostCapabilities()?.serverTools) {
      cpBtn.disabled = true;
      cpBtn.textContent = 'Copying...';
      try {
        const res = await app.callServerTool({
          name: 'copy_to_clipboard',
          arguments: { kind: 'png', dataBase64: lastShareCanvas.toDataURL('image/png') },
        });
        if (res?.structuredContent?.ok) {
          setShareStatus('PNG image copied to clipboard! Press Ctrl+V / Cmd+V anywhere to paste.');
          return;
        }
      } catch {} finally {
        cpBtn.disabled = false;
        cpBtn.textContent = 'Copy Image';
      }
    }

    setShareStatus(
      'Clipboard image blocked by iframe sandbox — click Download PNG or restart the token-usage MCP server to enable native clipboard.',
      true
    );
  });

  document.getElementById('shareCopyTextBtn').addEventListener('click', async () => {
    if (!lastShareStats || lastShareStats.isEmpty) return;
    const post = buildShareTextPost(lastShareStats, {
      privacyMode: state.share.privacyMode,
      showCost: state.share.showCost,
      handle: state.share.handle,
    });
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(post);
        setShareStatus('Summary text post copied to clipboard!');
        return;
      }
    } catch {}
    if (fallbackCopyText(post)) {
      setShareStatus('Summary text post copied to clipboard!');
      return;
    }
    if (app.getHostCapabilities()?.serverTools) {
      try {
        const res = await app.callServerTool({
          name: 'copy_to_clipboard',
          arguments: { kind: 'text', text: post },
        });
        if (res?.structuredContent?.ok) {
          setShareStatus('Summary text post copied to clipboard!');
          return;
        }
      } catch {}
    }
    setShareStatus('Clipboard text blocked by host — use Download PNG instead.', true);
  });

  // Live Refresh MCP tool
  const refreshBtn = document.getElementById('refreshBtn');
  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    const span = refreshBtn.querySelector('span');
    if (span) span.textContent = 'Scanning...';
    try {
      const res = await app.callServerTool({ name: 'refresh_token_usage', arguments: {} });
      if (res?.structuredContent) applyData(res.structuredContent);
    } catch (err) {
      document.getElementById('subtitle').textContent = `Refresh failed: ${err?.message || err}`;
    } finally {
      refreshBtn.disabled = false;
      if (span) span.textContent = 'Refresh Live';
    }
  });

  const wireBannerLinks = (banner, relUrl) => {
    const openRelBtn = document.getElementById('openRelBtn');
    if (openRelBtn) {
      if (!app.getHostCapabilities()?.openLinks) {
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

        try {
          const refRes = await app.callServerTool({ name: 'refresh_token_usage', arguments: {} });
          if (refRes?.structuredContent?.convs) {
            applyData(refRes.structuredContent);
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

  // Opt-in Update Checker & Installer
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
          currentVersion: info.currentVersion || '1.4.3',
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
            if (!up.ok) throw new Error(up.error || 'Unknown update error');
            const ver = up.installedVersion || info.latestVersion || 'latest';
            document.getElementById('versionBadge').textContent = `v${ver}`;
            triggerAutoReloadFn({
              targetVersion: ver,
              currentVersion: info.currentVersion || '1.4.3',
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
          <div><strong style="color:var(--success);">Up to date</strong> <span class="label-muted">(v${esc(info.currentVersion || '1.4.3')} is the latest release)</span></div>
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

  // rAF-throttled, width-guarded resize handler (only redraws visible timeline)
  let resizeRaf = 0;
  window.addEventListener('resize', () => {
    if (!DATA || Math.abs(window.innerWidth - lastRenderWidth) < 20) return;
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      lastRenderWidth = window.innerWidth;
      const tb = getFilteredBuckets({ ignorePeriod: true });
      const grouped = groupTimeline(tb, state.granularity === 'month');
      if (state.face === 'simple') {
        renderTimelineInto(document.getElementById('simpleTimelineContainer'), grouped, {
          style: 'stacked',
          mode: 'all',
          plotH: 175,
        });
      } else if (state.face === 'customizable' && state.custom.widgets.timeline) {
        const slot = document.getElementById('custTimelineSlot');
        if (slot) {
          renderTimelineInto(slot, grouped, {
            style: state.custom.timelineType,
            mode: state.chartMode,
            plotH: 170,
          });
        }
      } else if (state.face === 'detailed') {
        renderTimelineInto(document.getElementById('timelineContainer'), grouped, {
          style: 'stacked',
          mode: state.chartMode,
          plotH: 192,
        });
      }
    });
  });
}

function setLoadingState(message, isError = false) {
  const statusEl = document.getElementById('loadingStatus');
  if (statusEl) statusEl.textContent = message;
  const card = document.getElementById('loadingCard');
  if (card) card.classList.toggle('is-error', Boolean(isError));
}

// Connect via MCP Apps SDK
const app = new App({ name: 'Token Usage', version: '1.4.3' }, {});
initStaticControls(app);

app.ontoolinput = () => {
  if (!DATA) {
    setLoadingState('Scanning local Antigravity conversation logs...', false);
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
      setLoadingState(`UI error: ${ev.message}`, true);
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
            setLoadingState(`Could not load usage data: ${err?.message || err}`, true);
          }
        }
      }, 1500);
    }
  } catch (err) {
    setLoadingState(`Could not connect to MCP host: ${err?.message || err}`, true);
  }
}

boot();
