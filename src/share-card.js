// 100% client-side HTML5 Canvas 2D Share Card & "Antigravity Wrapped" generator (2x DPR).

import { computeBucketCost, fmtUsd } from '../pricing.mjs';

const SANS = 'system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif';
const MONO = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
const fmtC = (n) => ((n = +n || 0) >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(Math.round(n)));
const fmtI = (n) => Math.round(+n || 0).toLocaleString('en-US');
const prettyM = (m) => (!m ? 'Unknown' : m === 'legacy-pb-estimated' ? 'Legacy .pb (Est.)' : m === 'unknown' ? 'Unrecorded Model' : m.startsWith('model-id-') ? `Earlier Model (${m.replace('model-id-', 'ID ')})` : m);

function longestStreak(days) {
  if (!days.length) return 0;
  let best = 1, cur = 1, prev = Date.parse(days[0] + 'T00:00:00Z');
  for (let i = 1; i < days.length; i++) {
    const ms = Date.parse(days[i] + 'T00:00:00Z'), d = Math.round((ms - prev) / 864e5);
    if (d === 1) { if (++cur > best) best = cur; } else if (d > 1) cur = 1;
    prev = ms;
  }
  return best;
}

function archetype(s) {
  const avg = s.steps > 0 ? s.total / s.steps : 0;
  if (s.hitNum >= 85) return { title: 'Cache Grandmaster', tagline: `${s.hitPct}% prompt cache hit rate`, k: 'c1' };
  if (s.thinkNum >= 45) return { title: 'Deep Thinker', tagline: `${s.thinkPct}% reasoning output share`, k: 'c4' };
  if (s.subagentPct >= 35) return { title: 'Swarm Commander', tagline: `${s.subagentPct.toFixed(1)}% subagent delegation`, k: 'c5' };
  if (s.longestStreak >= 14) return { title: 'Marathon Builder', tagline: `${s.longestStreak}-day active streak`, k: 'c3' };
  if (avg >= 6e4) return { title: 'Context Architect', tagline: `${fmtC(avg)} avg tokens / call`, k: 'c4' };
  return { title: 'Cosmic Builder', tagline: `${fmtI(s.activeDays)} active days building`, k: 'c3' };
}

export function getAvailableYears(data) {
  const y = new Set();
  for (const b of data?.buckets || []) if (b[1] && /^\d{4}/.test(b[1])) y.add(b[1].slice(0, 4));
  return [...y].sort((a, b) => b.localeCompare(a));
}

export function computeShareStats(data, buckets, opts = {}) {
  const { mode = 'active', year = '', scopeLabel = 'All Time', includeLegacy = true, pricingOverrides = null, includeFallbackPricing = true } = opts;
  let scoped = buckets;
  if (mode === 'wrapped' && year && data) {
    scoped = data.buckets.filter((b) => {
      const c = data.convs[b[0]];
      return c && (includeLegacy || c[11] !== 1) && b[1] && b[1].startsWith(year);
    });
  }

  let inp = 0, cr = 0, out = 0, think = 0, steps = 0, exactTot = 0, estTot = 0, mainTok = 0, subTok = 0;
  let exactIn = 0, exactCr = 0, exactOut = 0, exactThink = 0;
  let estApiCost = 0, cacheSavings = 0, costWithoutCache = 0, hasFallbackPricing = false;
  const dayMap = {}, monthMap = {}, modelMap = {}, projMap = {}, convIds = new Set();
  const pOpts = { overrides: pricingOverrides, includeFallback: includeFallbackPricing };

  for (const b of scoped) {
    const [ci, day, model, bIn, bCr, bOut, bThink, bSteps] = b;
    const c = data?.convs?.[ci], tot = bIn + bCr + bOut;
    inp += bIn; cr += bCr; out += bOut; think += bThink; steps += bSteps;
    const cost = computeBucketCost(b, pOpts);
    estApiCost += cost.estimatedApiCost;
    cacheSavings += cost.cacheSavings;
    costWithoutCache += cost.costWithoutCache;
    if (cost.isFallback && !cost.unpriced) hasFallbackPricing = true;
    modelMap[model] = (modelMap[model] || 0) + tot;
    if (day && day !== 'unknown') {
      const dr = dayMap[day] || (dayMap[day] = { day, total: 0, steps: 0 });
      dr.total += tot; dr.steps += bSteps;
      const ym = day.slice(0, 7);
      monthMap[ym] = (monthMap[ym] || 0) + tot;
    }
    if (c) {
      convIds.add(c[0]);
      if (c[11] === 1) {
        estTot += tot;
      } else {
        exactTot += tot;
        exactIn += bIn; exactCr += bCr; exactOut += bOut; exactThink += bThink;
      }
      if (c[2] === 1) subTok += tot; else mainTok += tot;
      const p = c[12] || 'No Project / General';
      projMap[p] = (projMap[p] || 0) + tot;
    }
  }

  const totalIn = inp + cr, total = totalIn + out;
  // Compute Cache Hit % and Thinking % strictly on exact tokens when exact data exists (matching backend summarizeUsage)
  const useExactRates = exactTot > 0;
  const rateIn = useExactRates ? exactIn : inp;
  const rateCr = useExactRates ? exactCr : cr;
  const rateOut = useExactRates ? exactOut : out;
  const rateThink = useExactRates ? exactThink : think;
  const hitNum = rateIn + rateCr > 0 ? (rateCr / (rateIn + rateCr)) * 100 : 0;
  const thinkNum = rateOut > 0 ? (rateThink / rateOut) * 100 : 0;
  const subagentPct = total > 0 ? (subTok / total) * 100 : 0;
  const savingsPct = costWithoutCache > 0 ? (cacheSavings / costWithoutCache) * 100 : 0;
  const days = Object.keys(dayMap).sort();
  let peakDay = null;
  for (const d of days) if (!peakDay || dayMap[d].total > peakDay.total) peakDay = dayMap[d];

  const topM = Object.entries(modelMap).sort((a, b) => b[1] - a[1])[0];
  const projs = Object.entries(projMap).sort((a, b) => b[1] - a[1]);
  const realProjs = projs.filter(([k]) => k !== 'No Project / General');
  const projCount = realProjs.length;
  const months = Object.keys(monthMap).sort();
  let series = [], seriesUnit = 'day';
  if (mode === 'wrapped' && year) {
    seriesUnit = 'month';
    series = [...'JFMAMJJASOND'].map((label, i) => {
      const key = `${year}-${String(i + 1).padStart(2, '0')}`;
      return { key, label, value: monthMap[key] || 0 };
    });
  } else if (months.length >= 4) {
    seriesUnit = 'month';
    series = months.slice(-12).map((k) => ({ key: k, label: k.slice(5), value: monthMap[k] || 0 }));
  } else {
    series = days.slice(-24).map((d) => ({ key: d, label: d.slice(8), value: dayMap[d]?.total || 0 }));
  }

  const dateSpan = mode === 'wrapped' && year
    ? `${year} Year in Review`
    : !days.length ? scopeLabel : days.length === 1 ? days[0] : `${scopeLabel} · ${days[0]} → ${days[days.length - 1]}`;

  const s = {
    isEmpty: total <= 0, mode, year, dateSpan, inp, cr, out, think, visibleOut: Math.max(0, out - think),
    exactIn, exactCr, exactOut, exactThink,
    steps, totalIn, total, exactTot, estTot, includesLegacy: estTot > 0, mainTok, subTok, subagentPct,
    hitNum, hitPct: hitNum.toFixed(1), thinkNum, thinkPct: thinkNum.toFixed(1),
    estApiCost, cacheSavings, costWithoutCache, savingsPct, hasFallbackPricing,
    activeDays: days.length, longestStreak: longestStreak(days), peakDay, sessionCount: convIds.size,
    topModel: topM ? prettyM(topM[0]) : '—', topProject: realProjs[0]?.[0] || '—', projectsTouched: projCount, series, seriesUnit,
  };
  s.archetype = archetype(s);
  return s;
}

const PAL = {
  light: {
    bg: ['#f4f9ff', '#e7f0fa'], neb: ['rgba(2,132,199,.14)', 'rgba(124,58,237,.1)', 'rgba(5,150,105,.09)'],
    card: 'rgba(255,255,255,.85)', soft: 'rgba(241,246,252,.86)', bd: 'rgba(148,163,184,.36)', spec: 'rgba(255,255,255,.95)',
    pill: 'rgba(2,132,199,.1)', pillBd: 'rgba(2,132,199,.34)', save: 'rgba(5,150,105,.1)',
    fg1: '#0f172a', fg2: '#334155', fg3: '#64748b', track: 'rgba(148,163,184,.28)',
    c1: '#059669', c2: '#db2777', c3: '#7c3aed', c4: '#0284c7', c5: '#d97706', accent: '#0284c7', dark: 0,
  },
  dark: {
    bg: ['#080b12', '#101724'], neb: ['rgba(56,189,248,.18)', 'rgba(167,139,250,.16)', 'rgba(52,211,153,.12)'],
    card: 'rgba(22,29,40,.82)', soft: 'rgba(15,21,31,.78)', bd: 'rgba(148,163,184,.22)', spec: 'rgba(255,255,255,.1)',
    pill: 'rgba(56,189,248,.14)', pillBd: 'rgba(142,213,255,.38)', save: 'rgba(52,211,153,.12)',
    fg1: '#eef4fa', fg2: '#b8c5d3', fg3: '#8796a6', track: 'rgba(148,163,184,.22)',
    c1: '#34d399', c2: '#f472b6', c3: '#a78bfa', c4: '#38bdf8', c5: '#fbbf24', accent: '#8ed5ff', dark: 1,
  },
};

function rrect(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

function fit(ctx, text, maxW) {
  const s = String(text ?? '');
  if (maxW <= 8) return '';
  if (ctx.measureText(s).width <= maxW) return s;
  let lo = 0, hi = s.length;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ctx.measureText(s.slice(0, m) + '…').width <= maxW) lo = m; else hi = m - 1; }
  return lo > 0 ? s.slice(0, lo) + '…' : '…';
}

function drawText(ctx, text, x, y, font, color, align = 'left', maxW = 0, base = 'top') {
  ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = base;
  ctx.fillText(maxW > 0 ? fit(ctx, text, maxW) : String(text), x, y);
}

function card(ctx, x, y, w, h, p, r = 18) {
  rrect(ctx, x, y, w, h, r); ctx.fillStyle = p.card; ctx.fill(); ctx.lineWidth = 1; ctx.strokeStyle = p.bd; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(x + r, y + .75); ctx.lineTo(x + w - r, y + .75); ctx.strokeStyle = p.spec; ctx.stroke();
}

function pillRight(ctx, rx, y, text, p, bg, bd, col, maxW = 220, mono = 0) {
  ctx.font = `600 13px ${mono ? MONO : SANS}`;
  const t = fit(ctx, text, maxW - 24), w = Math.min(maxW, ctx.measureText(t).width + 24), x = rx - w;
  rrect(ctx, x, y, w, 28, 14); ctx.fillStyle = bg; ctx.fill(); ctx.lineWidth = 1; ctx.strokeStyle = bd; ctx.stroke();
  drawText(ctx, t, x + 12, y + 14.5, ctx.font, col, 'left', 0, 'middle');
  return x - 10;
}

function drawLogo(ctx, x, y, sz, p) {
  ctx.save();
  rrect(ctx, x, y, sz, sz, sz * .26); ctx.fillStyle = p.card; ctx.fill(); ctx.strokeStyle = p.bd; ctx.lineWidth = 1.2; ctx.stroke();
  ctx.translate(x, y); ctx.scale(sz / 64, sz / 64);
  ctx.save(); ctx.beginPath(); ctx.arc(32, 32, 23, 0, Math.PI * 2); ctx.setLineDash([5, 4]); ctx.strokeStyle = p.fg3; ctx.globalAlpha = .6; ctx.lineWidth = 2.4; ctx.stroke(); ctx.restore();
  const poly = (pts, c) => { ctx.beginPath(); pts.forEach(([a, b], i) => i ? ctx.lineTo(a, b) : ctx.moveTo(a, b)); ctx.closePath(); ctx.fillStyle = c; ctx.fill(); };
  poly([[32, 13], [48, 22], [32, 32]], p.c4);
  poly([[32, 13], [16, 22], [32, 32]], p.c1);
  poly([[16, 22], [32, 32], [48, 22], [48, 42], [32, 51], [16, 42]], p.c3);
  ctx.beginPath(); [[32, 13], [48, 22], [48, 42], [32, 51], [16, 42], [16, 22]].forEach(([a, b], i) => i ? ctx.lineTo(a, b) : ctx.moveTo(a, b)); ctx.closePath();
  ctx.strokeStyle = p.fg1; ctx.lineWidth = 2.8; ctx.lineJoin = 'round'; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(32, 32); ctx.lineTo(32, 51); ctx.moveTo(32, 32); ctx.lineTo(16, 22); ctx.moveTo(32, 32); ctx.lineTo(48, 22);
  ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.stroke();
  ctx.beginPath(); ctx.arc(32, 9, 3.2, 0, Math.PI * 2); ctx.fillStyle = p.fg1; ctx.fill();
  ctx.restore();
}

export function renderShareCardCanvas(s, opts = {}) {
  const { theme = 'dark', aspect = 'landscape', privacyMode = true, showCost = true, handle = '' } = opts;
  const sq = aspect === 'square', W = sq ? 1080 : 1200, H = sq ? 1080 : 675, p = PAL[theme === 'light' ? 'light' : 'dark'];
  const canvas = document.createElement('canvas');
  canvas.width = W * 2; canvas.height = H * 2;
  const ctx = canvas.getContext('2d');
  ctx.scale(2, 2);

  // Background + nebula + subtle stars
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, p.bg[0]); bg.addColorStop(1, p.bg[1]);
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  [[.82, .14, .48, p.neb[0]], [.16, .86, .46, p.neb[1]], [.55, .52, .36, p.neb[2]]].forEach(([cx, cy, r, c]) => {
    const g = ctx.createRadialGradient(cx * W, cy * H, 0, cx * W, cy * H, r * W);
    g.addColorStop(0, c); g.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  });
  if (p.dark) {
    [[6,11,1.3],[14,28,1],[23,8,1.5],[37,18,1.1],[52,7,1.4],[68,13,1],[77,6,1.6],[91,19,1.2],[94,42,1.1],[9,64,1.2],[19,91,1.4],[44,89,1.1],[73,92,1.3],[89,84,1.5],[61,78,1],[31,54,1],[83,61,1.2],[4,83,1.4]].forEach(([sx, sy, sr], i) => {
      ctx.beginPath(); ctx.arc(sx * W / 100, sy * H / 100, sr, 0, Math.PI * 2);
      ctx.fillStyle = i % 3 === 0 ? 'rgba(142,213,255,.38)' : i % 3 === 1 ? 'rgba(167,139,250,.34)' : 'rgba(255,255,255,.32)'; ctx.fill();
    });
  }
  ctx.strokeStyle = p.bd; ctx.lineWidth = 2; ctx.strokeRect(1, 1, W - 2, H - 2);

  // Header
  const pad = sq ? 44 : 40, cW = W - pad * 2, isW = s.mode === 'wrapped', lSz = sq ? 52 : 48;
  drawLogo(ctx, pad, pad, lSz, p);
  drawText(ctx, isW ? `${s.year || '2026'} Antigravity Wrapped` : 'Antigravity Token Usage', pad + lSz + 16, pad + 2, `700 ${sq ? 30 : 28}px ${SANS}`, p.fg1, 'left', cW - 360);
  drawText(ctx, s.includesLegacy ? `${s.dateSpan} · Includes est. legacy .pb` : s.dateSpan, pad + lSz + 16, pad + (sq ? 36 : 33), `500 14px ${SANS}`, p.fg3, 'left', cW - 360);
  let rx = W - pad;
  if (handle?.trim()) rx = pillRight(ctx, rx, pad + 10, handle.trim(), p, p.card, p.bd, p.fg2, 204, 1);
  if (isW) pillRight(ctx, rx, pad + 10, `✦ ${s.archetype.title}`, p, p.pill, p[s.archetype.k] || p.c3, p.fg1, 230);
  else pillRight(ctx, rx, pad + 10, '100% Local Telemetry', p, p.pill, p.pillBd, p.accent, 185);

  const drawHero = (x, y, w, h) => {
    card(ctx, x, y, w, h, p, sq ? 20 : 18);
    const px = sq ? 26 : 24;
    drawText(ctx, 'TOTAL TOKENS PROCESSED', x + px, y + (sq ? 24 : 20), `600 ${sq ? 14 : 13}px ${SANS}`, p.fg3);
    drawText(ctx, fmtC(s.total), x + px - 2, y + (sq ? 48 : 42), `800 ${sq ? 76 : 66}px ${SANS}`, p.fg1);
    const cw = (w - px * 2) / 3, subY = y + (sq ? 150 : 126);
    [['Model Calls', fmtI(s.steps), p.c4], ['Active Days', fmtI(s.activeDays), p.c1], ['Output Tokens', fmtC(s.out), p.c3]].forEach(([l, v, c], i) => {
      drawText(ctx, l, x + px + i * cw, subY, `500 ${sq ? 13 : 12}px ${SANS}`, p.fg3);
      drawText(ctx, v, x + px + i * cw, subY + (sq ? 20 : 18), `700 ${sq ? 25 : 22}px ${SANS}`, c, 'left', cw - 8);
    });
    const bx = x + px, by = y + h - (sq ? 30 : 28), bw = w - px * 2, bh = sq ? 10 : 9;
    rrect(ctx, bx, by, bw, bh, bh / 2); ctx.fillStyle = p.track; ctx.fill();
    if (s.total > 0) {
      const w1 = (s.cr / s.total) * bw, w2 = (s.inp / s.total) * bw;
      ctx.save(); rrect(ctx, bx, by, bw, bh, bh / 2); ctx.clip();
      ctx.fillStyle = p.c1; ctx.fillRect(bx, by, w1, bh);
      ctx.fillStyle = p.c2; ctx.fillRect(bx + w1, by, w2, bh);
      ctx.fillStyle = p.c3; ctx.fillRect(bx + w1 + w2, by, Math.max(0, bw - w1 - w2), bh);
      ctx.restore();
    }
  };

  const drawDial = (x, y, w, h) => {
    card(ctx, x, y, w, h, p, sq ? 20 : 18);
    const cx = x + w / 2, cy = y + (sq ? 114 : 98), r = sq ? 78 : 66, sw = Math.max(9, r * .17), cl = Math.max(0, Math.min(100, s.hitNum));
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.strokeStyle = p.track; ctx.lineWidth = sw; ctx.stroke();
    ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, r - sw - 5, 0, Math.PI * 2); ctx.setLineDash([3, 4]); ctx.strokeStyle = p.c4; ctx.globalAlpha = .42; ctx.lineWidth = 1.4; ctx.stroke(); ctx.restore();
    if (cl > 0) {
      const end = -Math.PI / 2 + (cl / 100) * Math.PI * 2;
      ctx.beginPath(); ctx.arc(cx, cy, r, -Math.PI / 2, end); ctx.strokeStyle = p.c1; ctx.lineWidth = sw; ctx.lineCap = 'round'; ctx.stroke();
      ctx.beginPath(); ctx.arc(cx + r * Math.cos(end), cy + r * Math.sin(end), sw * .48, 0, Math.PI * 2); ctx.fillStyle = p.c4; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = p.bg[0]; ctx.stroke();
    }
    drawText(ctx, `${cl.toFixed(1)}%`, cx, cy - r * .08, `700 ${Math.round(r * .4)}px ${SANS}`, p.fg1, 'center', 0, 'middle');
    drawText(ctx, 'Cache Hit', cx, cy + r * .25, `600 ${Math.round(r * .19)}px ${SANS}`, p.fg3, 'center', 0, 'middle');
    drawText(ctx, `${fmtC(s.cr)} cached`, cx, y + (sq ? 210 : 180), `600 ${sq ? 14 : 13}px ${SANS}`, p.fg2, 'center');
    drawText(ctx, `${fmtC(s.inp)} uncached in`, cx, y + (sq ? 231 : 198), `500 ${sq ? 12.5 : 11.5}px ${SANS}`, p.fg3, 'center');
  };

  const drawCost = (x, y, w, h) => {
    card(ctx, x, y, w, h, p, sq ? 20 : 18);
    const px = sq ? 26 : 20;
    if (showCost) {
      drawText(ctx, sq ? 'EST. API-EQUIVALENT VALUE & CACHE SAVINGS' : 'EST. API-EQUIV. VALUE', x + px, y + (sq ? 18 : 20), `600 ${sq ? 13 : 12}px ${SANS}`, p.fg3);
      drawText(ctx, `~${fmtUsd(s.estApiCost, true)}`, x + px, y + (sq ? 44 : 42), `800 ${sq ? 46 : 44}px ${SANS}`, p.c5, 'left', sq ? w - 480 : w - 40);
      const sbX = sq ? x + w - 452 : x + 20, sbY = sq ? y + 24 : y + 104, sbW = sq ? 430 : w - 40, sbH = sq ? h - 48 : 62;
      rrect(ctx, sbX, sbY, sbW, sbH, sq ? 14 : 12); ctx.fillStyle = p.save; ctx.fill();
      ctx.save(); ctx.strokeStyle = p.c1; ctx.globalAlpha = .5; ctx.lineWidth = 1; ctx.stroke(); ctx.restore();
      drawText(ctx, `${fmtUsd(s.cacheSavings, true)} saved`, sbX + (sq ? 20 : 12), sbY + (sq ? 16 : 10), `${sq ? 800 : 700} ${sq ? 32 : 22}px ${SANS}`, p.c1, 'left', sbW - 28);
      drawText(ctx, sq ? `via prompt caching (${s.savingsPct.toFixed(1)}% off ${fmtUsd(s.costWithoutCache, true)} uncached)` : `by prompt caching (${s.savingsPct.toFixed(0)}% off API equiv.)`, sbX + (sq ? 20 : 12), sbY + (sq ? 60 : 38), `500 ${sq ? 13.5 : 12}px ${SANS}`, p.fg2, 'left', sbW - 28);
      drawText(ctx, 'Public API ref. rates · Not actual billing', x + px, y + (sq ? 104 : h - 28), `500 ${sq ? 12.5 : 11}px ${SANS}`, p.fg3, 'left', sq ? 480 : w - 40);
    } else {
      drawText(ctx, sq ? 'TOKEN COMPOSITION SUMMARY' : 'TOKEN BREAKDOWN', x + px, y + 20, `600 ${sq ? 13 : 12}px ${SANS}`, p.fg3);
      const rows = [['Cache Read', fmtC(s.cr), p.c1], ['Uncached In', fmtC(s.inp), p.c2], ['Thinking Out', fmtC(s.think), p.c4], ['Visible Out', fmtC(s.visibleOut), p.c3]];
      if (sq) {
        const iw = (w - px * 2) / 4;
        rows.forEach(([k, v, c], i) => { drawText(ctx, k, x + px + i * iw, y + 54, `500 13px ${SANS}`, p.fg3); drawText(ctx, v, x + px + i * iw, y + 78, `700 28px ${SANS}`, c); });
      } else {
        rows.forEach(([k, v, c], i) => {
          const ry = y + 52 + i * 38;
          ctx.beginPath(); ctx.arc(x + 26, ry + 8, 4.5, 0, Math.PI * 2); ctx.fillStyle = c; ctx.fill();
          drawText(ctx, k, x + 38, ry + 1, `500 13px ${SANS}`, p.fg2);
          drawText(ctx, v, x + w - 20, ry, `700 15px ${SANS}`, p.fg1, 'right');
        });
      }
    }
  };

  const drawSpark = (x, y, w, h) => {
    card(ctx, x, y, w, h, p, sq ? 20 : 18);
    const px = sq ? 24 : 20;
    drawText(ctx, isW ? `Monthly Activity (${s.year})` : s.seriesUnit === 'month' ? 'Monthly Activity Trend' : 'Daily Activity Trend', x + px, y + (sq ? 18 : 16), `600 ${sq ? 14 : 13}px ${SANS}`, p.fg2);
    if (s.peakDay) drawText(ctx, `Peak: ${s.peakDay.day} (${fmtC(s.peakDay.total)})`, x + w - px, y + (sq ? 19 : 17), `500 ${sq ? 13 : 12}px ${SANS}`, p.fg3, 'right', 300);
    if (!s.series.length) return;
    const sx = x + px, sy = y + (sq ? 52 : 46), sw = w - px * 2, sh = h - (sq ? 68 : 60), pH = sh - 22;
    const maxV = Math.max(1, ...s.series.map((d) => d.value)), n = s.series.length, g = n > 16 ? 4 : 6, bw = Math.max(6, (sw - g * (n - 1)) / n), step = n <= 12 ? 1 : Math.ceil(n / 8);
    ctx.beginPath(); ctx.moveTo(sx, sy + pH); ctx.lineTo(sx + sw, sy + pH); ctx.strokeStyle = p.track; ctx.lineWidth = 1; ctx.stroke();
    s.series.forEach((it, i) => {
      const bx = sx + i * (bw + g), bh = it.value > 0 ? Math.max(.08, it.value / maxV) * (pH - 4) : 0;
      if (bh > 0) {
        const gr = ctx.createLinearGradient(bx, sy + pH - bh, bx, sy + pH);
        gr.addColorStop(0, p.c4); gr.addColorStop(.55, p.c3); gr.addColorStop(1, p.c1);
        rrect(ctx, bx, sy + pH - bh, bw, bh, Math.min(4, bw / 2)); ctx.fillStyle = gr; ctx.fill();
      } else { rrect(ctx, bx, sy + pH - 2, bw, 2, 1); ctx.fillStyle = p.track; ctx.fill(); }
      if (i % step === 0 || i === n - 1) drawText(ctx, it.label, bx + bw / 2, sy + pH + 6, `500 11px ${MONO}`, p.fg3, 'center');
    });
  };

  const drawHl = (x, y, w, h) => {
    const items = [
      ['THINKING OUTPUT', `${s.thinkPct}%`, `${fmtC(s.think)} reasoning tokens`, p.c4, 0],
      ['TOP MODEL', s.topModel, `${fmtI(s.sessionCount)} sessions analyzed`, p.c3, 1],
      isW ? ['LONGEST STREAK', `${s.longestStreak} ${s.longestStreak === 1 ? 'day' : 'days'}`, `Subagent share: ${s.subagentPct.toFixed(1)}%`, p.c1, 0] : ['SUBAGENT SHARE', `${s.subagentPct.toFixed(1)}%`, `${s.longestStreak}-day longest streak`, p.c1, 0],
      privacyMode ? ['PROJECTS TOUCHED', fmtI(s.projectsTouched), 'Privacy mode: names hidden', p.c5, 0] : ['TOP PROJECT', s.topProject, `${fmtI(s.projectsTouched)} total projects`, p.c5, 1],
    ];
    const pi = sq ? 0 : 18, gp = sq ? 18 : 12, cw = (w - pi * 2 - gp) / 2, ch = (h - pi * 2 - gp) / 2;
    if (!sq) card(ctx, x, y, w, h, p, 18);
    items.forEach(([l, v, sub, c, lng], i) => {
      const cx = x + pi + (i % 2) * (cw + gp), cy = y + pi + Math.floor(i / 2) * (ch + gp), tx = cx + (sq ? 22 : 14);
      if (sq) card(ctx, cx, cy, cw, ch, p, 18); else { rrect(ctx, cx, cy, cw, ch, 12); ctx.fillStyle = p.soft; ctx.fill(); ctx.strokeStyle = p.bd; ctx.lineWidth = 1; ctx.stroke(); }
      drawText(ctx, l, tx, cy + (sq ? 16 : 12), `600 ${sq ? 12 : 11}px ${SANS}`, p.fg3);
      drawText(ctx, v, tx, cy + (sq ? (lng ? 42 : 38) : (lng ? 34 : 30)), `700 ${sq ? (lng ? 22 : 30) : (lng ? 17 : 23)}px ${SANS}`, c, 'left', cw - (sq ? 44 : 28));
      drawText(ctx, sub, tx, cy + ch - (sq ? 28 : 24), `500 ${sq ? 13 : 11.5}px ${SANS}`, p.fg3, 'left', cw - (sq ? 44 : 28));
    });
  };

  if (!sq) {
    const r1Y = pad + 72, r1H = 224, g = 16, hW = 540, dW = 248, r2Y = r1Y + r1H + g, r2H = H - r2Y - 48;
    drawHero(pad, r1Y, hW, r1H);
    drawDial(pad + hW + g, r1Y, dW, r1H);
    drawCost(pad + hW + dW + g * 2, r1Y, W - pad - (pad + hW + dW + g * 2), r1H);
    drawSpark(pad, r2Y, hW, r2H);
    drawHl(pad + hW + g, r2Y, W - pad - (pad + hW + g), r2H);
  } else {
    const g = 18, r1Y = pad + 78, r1H = 264, hW = 620, r2Y = r1Y + r1H + g, r2H = 148, r3Y = r2Y + r2H + g, r3H = 234, r4Y = r3Y + r3H + g;
    drawHero(pad, r1Y, hW, r1H);
    drawDial(pad + hW + g, r1Y, cW - hW - g, r1H);
    drawCost(pad, r2Y, cW, r2H);
    drawHl(pad, r3Y, cW, r3H);
    drawSpark(pad, r4Y, cW, H - r4Y - 56);
  }

  const fY = H - (sq ? 26 : 22);
  drawText(ctx, '100% local · github.com/tawfeekkamel/antigravity-token-usage', pad, fY, `500 12.5px ${MONO}`, p.fg3, 'left', 0, 'middle');
  const rf = isW ? `${s.archetype.title} · ${s.archetype.tagline}` : `${s.exactTot > 0 ? fmtC(s.exactTot) + ' exact' : ''}${s.includesLegacy ? (s.exactTot > 0 ? ' + ' : '') + '~' + fmtC(s.estTot) + ' legacy est.' : ''}`;
  drawText(ctx, rf, W - pad, fY, `500 12px ${SANS}`, p.fg3, 'right', 420, 'middle');
  return canvas;
}

export function buildShareTextPost(s, opts = {}) {
  const { privacyMode = true, showCost = true, handle = '' } = opts;
  const isW = s.mode === 'wrapped';
  const lines = [
    (isW ? `✨ My ${s.year || '2026'} Antigravity Wrapped (${s.archetype.title})` : `📊 My Antigravity Token Usage (${s.dateSpan})`) + (handle?.trim() ? ` — ${handle.trim()}` : ''),
    `• ${fmtC(s.total)} tokens across ${fmtI(s.steps)} model calls (${fmtI(s.activeDays)} active days)`,
    `• ${s.hitPct}% prompt cache hit rate (${fmtC(s.cr)} cached reads)`,
  ];
  if (showCost) lines.push(`• ~${fmtUsd(s.estApiCost, true)} est. API-equivalent value — prompt caching saved ~${fmtUsd(s.cacheSavings, true)} (${s.savingsPct.toFixed(0)}%)`);
  lines.push(`• ${s.thinkPct}% thinking output · Top model: ${s.topModel}`);
  if (isW) lines.push(`• Longest streak: ${s.longestStreak} ${s.longestStreak === 1 ? 'day' : 'days'}${s.peakDay ? ` · Peak day: ${s.peakDay.day} (${fmtC(s.peakDay.total)})` : ''} · Subagent share: ${s.subagentPct.toFixed(1)}%`);
  lines.push(!privacyMode && s.topProject && s.topProject !== '—' ? `• Top project: ${s.topProject} (${fmtI(s.projectsTouched)} projects touched)` : `• Projects touched: ${fmtI(s.projectsTouched)}`);
  if (s.includesLegacy) lines.push('(Includes calibrated legacy .pb estimates)');
  lines.push('100% local & read-only: https://github.com/tawfeekkamel/antigravity-token-usage');
  return lines.join('\n');
}
