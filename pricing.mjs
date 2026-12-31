// Offline public API token reference pricing registry & cost/cache-savings engine.
// 100% local, zero external requests, zero runtime dependencies.

export const PRICING_UPDATED_AT = '2026-06';

export const LONG_CONTEXT_THRESHOLD = 200_000;

export const PRICING_DISCLAIMER =
  'Estimated from public API token pricing (including >200K long-context tiers where applicable) for comparison — does not reflect actual Antigravity subscription billing. Note: Anthropic cache-write surcharges (1.25x/2x) are merged into uncached input in Antigravity logs.';

// Compact rule specs:
// [id, family, label, patterns, inputPer1M, cacheReadPer1M, outputPer1M, sourceNote, longCtxRates?]
// longCtxRates = [inputPer1MHigh, cacheReadPer1MHigh, outputPer1MHigh] applied when call (input + cacheRead) > 200K.
// Ordered most-specific to most-general. Antigravity `output` already includes `thinking` (never double-charged).
const RAW_RULES = [
  ['gemini-flash-lite', 'Google Gemini', 'Gemini Flash-Lite', ['flash-lite', 'flash_lite'], 0.1, 0.01, 0.4, 'Gemini 2.5/3.x Flash-Lite ref.'],
  ['gemini-2-0-flash', 'Google Gemini', 'Gemini 2.0 Flash', ['gemini-2.0-flash', 'gemini-2-0-flash'], 0.1, 0.025, 0.4, 'Gemini 2.0 Flash ref.'],
  ['gemini-flash-image', 'Google Gemini', 'Gemini Flash Image', ['flash-image', 'flash_image', 'gemini-3.1-flash-image'], 0.3, 0.03, 30, 'Gemini Flash Image generation ref.'],
  ['gemini-flash-tiered', 'Google Gemini', 'Gemini Flash (Tiered)', ['gemini-3.8-flash-tiered', 'gemini-3.7-flash-tiered', 'gemini-3.6-flash-tiered', 'gemini-flash-tiered', 'flash-tiered'], 0.3, 0.03, 2.5, 'Gemini 3.x Flash tiered ref. (2x in / 1.5x out >200K).', [0.6, 0.06, 3.75]],
  ['gemini-flash', 'Google Gemini', 'Gemini Flash', ['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.1-flash', 'gemini-3-flash', 'gemini-2.5-flash', 'gemini-flash', 'tab-flash', 'tab-jump-flash'], 0.3, 0.03, 2.5, 'Gemini 2.5/3.x Flash ref.'],
  ['gemini-2-5-pro', 'Google Gemini', 'Gemini 2.5 Pro', ['gemini-2.5-pro', 'gemini-2-5-pro'], 1.25, 0.125, 10, 'Gemini 2.5 Pro ref. (<=200K / >200K).', [2.5, 0.25, 15]],
  ['gemini-frontier-balanced-tiered', 'Google Gemini', 'Gemini Hydrogen / Carbon (Tiered)', ['gemini-4-hydrogen-tiered', 'gemini-hydrogen-tiered', 'gemini-4-carbon-tiered', 'gemini-carbon-tiered'], 0.5, 0.05, 3, 'Gemini balanced tiered ref. (>200K tier).', [1, 0.1, 4.5]],
  ['gemini-frontier-balanced', 'Google Gemini', 'Gemini Hydrogen / Carbon', ['gemini-4-hydrogen', 'gemini-hydrogen', 'gemini-4-carbon', 'gemini-carbon', 'orchestrator (carbon)', 'orchestrator-carbon', 'carbon-orchestrator'], 0.5, 0.05, 3, 'Gemini balanced-tier ref.'],
  ['gemini-frontier-pro', 'Google Gemini', 'Gemini Pro / Frontier', ['gemini-3.1-pro', 'gemini-3-pro', 'gemini-pro-orchestrator', 'gemini-4-neon', 'gemini-neon', 'gemini-helium', 'gemini-4-helium', 'gemini-4-argon', 'gemini-argon', 'orchestrator', 'gemini-pro'], 2, 0.2, 12, 'Gemini 3.x/4 Pro & Frontier ref. (<=200K / >200K).', [4, 0.4, 18]],
  ['claude-opus-4-5', 'Anthropic Claude', 'Claude Opus 4.5–5.5', ['opus-5-5', 'opus-5.5', 'opus-4-6', 'opus-4.6', 'opus-4-5', 'opus-4.5', 'claude-4.6-opus', 'claude-4.5-opus'], 5, 0.5, 25, 'Claude Opus 4.5–5.5 ref.'],
  ['claude-opus', 'Anthropic Claude', 'Claude Opus', ['claude-opus', 'opus'], 15, 1.5, 75, 'Claude Opus ref.'],
  ['claude-sonnet', 'Anthropic Claude', 'Claude Sonnet', ['claude-sonnet', 'sonnet'], 3, 0.3, 15, 'Claude Sonnet 3.5–5.5 ref. (<=200K / >200K).', [6, 0.6, 22.5]],
  ['claude-haiku-4-5', 'Anthropic Claude', 'Claude Haiku 4.5', ['haiku-4-5', 'haiku-4.5', 'claude-4.5-haiku', 'claude-4-5-haiku', 'claude-haiku-4'], 1, 0.1, 5, 'Claude Haiku 4.5 ref.'],
  ['claude-haiku', 'Anthropic Claude', 'Claude Haiku 3.5', ['claude-haiku', 'haiku'], 0.8, 0.08, 4, 'Claude Haiku 3.5 ref.'],
  ['openai-gpt-oss', 'OpenAI', 'GPT-OSS 120B', ['gpt-oss'], 0.15, 0.075, 0.6, 'OpenAI GPT-OSS 120B ref.'],
  ['openai-gpt-5-mini', 'OpenAI', 'GPT-5 Mini / Nano', ['gpt-5-mini', 'gpt-5-nano'], 0.25, 0.025, 2, 'OpenAI GPT-5 mini ref.'],
  ['openai-gpt-5', 'OpenAI', 'GPT-5', ['gpt-5'], 1.25, 0.125, 10, 'OpenAI GPT-5 ref.'],
  ['openai-gpt-4-mini', 'OpenAI', 'GPT-4o / 4.1 Mini', ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4.1-nano'], 0.4, 0.1, 1.6, 'OpenAI GPT-4.1/4o mini ref.'],
  ['openai-gpt-4', 'OpenAI', 'GPT-4o / 4.1', ['gpt-4.1', 'gpt-4o', 'gpt-4'], 2, 0.5, 8, 'OpenAI GPT-4.1/4o ref.'],
  ['openai-o-mini', 'OpenAI', 'OpenAI o3/o4-mini', ['o4-mini', 'o3-mini', 'o1-mini'], 1.1, 0.275, 4.4, 'OpenAI o3/o4-mini ref.'],
  ['openai-o-series', 'OpenAI', 'OpenAI o3 / o1', ['o3-pro', 'o3', 'o1'], 2, 0.5, 8, 'OpenAI o3 ref.'],
  ['gemini-generic', 'Google Gemini', 'Gemini (General)', ['gemini'], 1.25, 0.125, 10, 'Gemini Pro-tier conservative ref. (<=200K / >200K).', [2.5, 0.25, 15]],
];

export const MODEL_PRICING_RULES = RAW_RULES.map(
  ([id, family, label, patterns, inputPer1M, cacheReadPer1M, outputPer1M, sourceNote, longCtxRates]) => ({
    id,
    family,
    label,
    patterns,
    inputPer1M,
    cacheReadPer1M,
    outputPer1M,
    longCtx: longCtxRates
      ? {
          inputPer1M: longCtxRates[0],
          cacheReadPer1M: longCtxRates[1],
          outputPer1M: longCtxRates[2],
        }
      : null,
    sourceNote,
    isFallback: false,
  })
);

export const LEGACY_FALLBACK_RATE = {
  id: 'legacy-pb-fallback',
  family: 'Fallback',
  label: 'Legacy .pb Est. (Fallback)',
  inputPer1M: 1.25,
  cacheReadPer1M: 0.125,
  outputPer1M: 10,
  longCtx: null,
  sourceNote: 'Conservative Pro-tier fallback for legacy .pb estimates.',
  isFallback: true,
  isLegacy: true,
};

export const UNMAPPED_FALLBACK_RATE = {
  id: 'unmapped-fallback',
  family: 'Fallback',
  label: 'Unmapped Model (Fallback)',
  inputPer1M: 1.25,
  cacheReadPer1M: 0.125,
  outputPer1M: 10,
  longCtx: null,
  sourceNote: 'Conservative Pro-tier fallback for model-id-* / unknown.',
  isFallback: true,
  isUnmapped: true,
};

const safeRate = (v, fb) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : fb);

function findOverride(overrides, raw, lower) {
  if (!overrides || typeof overrides !== 'object' || !raw) return null;
  if (Object.prototype.hasOwnProperty.call(overrides, raw)) return overrides[raw];
  if (Object.prototype.hasOwnProperty.call(overrides, lower)) return overrides[lower];
  for (const key of Object.keys(overrides)) {
    if (key.trim().toLowerCase() === lower) return overrides[key];
  }
  return null;
}

export function resolveModelPricing(modelName, overrides = null) {
  const raw = String(modelName || '').trim();
  const lower = raw.toLowerCase();

  const ov = findOverride(overrides, raw, lower);
  if (ov) {
    const inputPer1M = safeRate(ov.inputPer1M, UNMAPPED_FALLBACK_RATE.inputPer1M);
    const cacheReadPer1M = safeRate(ov.cacheReadPer1M, UNMAPPED_FALLBACK_RATE.cacheReadPer1M);
    const outputPer1M = safeRate(ov.outputPer1M, UNMAPPED_FALLBACK_RATE.outputPer1M);
    const longCtx =
      ov.longCtx && typeof ov.longCtx === 'object'
        ? {
            inputPer1M: safeRate(ov.longCtx.inputPer1M, inputPer1M),
            cacheReadPer1M: safeRate(ov.longCtx.cacheReadPer1M, cacheReadPer1M),
            outputPer1M: safeRate(ov.longCtx.outputPer1M, outputPer1M),
          }
        : null;
    return {
      id: `custom:${raw}`,
      family: 'Custom',
      label: `${raw} (Custom)`,
      inputPer1M,
      cacheReadPer1M,
      outputPer1M,
      longCtx,
      sourceNote: 'User-configured local rate override.',
      isFallback: false,
      isCustom: true,
    };
  }

  if (lower === 'legacy-pb-estimated') return LEGACY_FALLBACK_RATE;
  if (!lower || lower === 'unknown' || lower.startsWith('model-id-')) return UNMAPPED_FALLBACK_RATE;

  for (let i = 0; i < MODEL_PRICING_RULES.length; i++) {
    const rule = MODEL_PRICING_RULES[i];
    for (let j = 0; j < rule.patterns.length; j++) {
      const pat = rule.patterns[j];
      if (pat.length <= 2) {
        if (new RegExp(`(^|[^a-z0-9])${pat}([^a-z0-9]|$)`).test(lower)) return rule;
      } else if (lower.includes(pat)) {
        return rule;
      }
    }
  }
  return UNMAPPED_FALLBACK_RATE;
}

export function computeTokenCost(modelName, inp, cr, out, think = 0, opts = {}) {
  const { overrides = null, includeFallback = true, longCtx = null, applyLongContextTier = true } = opts || {};
  const sIn = Math.max(0, Number(inp) || 0);
  const sCr = Math.max(0, Number(cr) || 0);
  const sOut = Math.max(0, Number(out) || 0);
  const sThink = Math.max(0, Math.min(sOut, Number(think) || 0));

  const rate = resolveModelPricing(modelName, overrides);
  const isFallback = Boolean(rate.isFallback);

  if (isFallback && !includeFallback) {
    return {
      rate,
      isFallback: true,
      unpriced: true,
      uncachedInputCost: 0,
      cacheReadCost: 0,
      outputCost: 0,
      thinkingCostShare: 0,
      estimatedApiCost: 0,
      costWithoutCache: 0,
      cacheSavings: 0,
      longCtxTokens: 0,
      longCtxApplied: false,
    };
  }

  let hIn = 0;
  let hCr = 0;
  let hOut = 0;
  let hThink = 0;
  if (longCtx) {
    hIn = Math.max(0, Math.min(sIn, Number(longCtx.inp) || 0));
    hCr = Math.max(0, Math.min(sCr, Number(longCtx.cr) || 0));
    hOut = Math.max(0, Math.min(sOut, Number(longCtx.out) || 0));
    hThink = Math.max(0, Math.min(hOut, Math.min(sThink, Number(longCtx.think) || 0)));
  }

  const useTier = Boolean(applyLongContextTier && rate.longCtx && (hIn > 0 || hCr > 0 || hOut > 0));
  const lIn = useTier ? sIn - hIn : sIn;
  const lCr = useTier ? sCr - hCr : sCr;
  const lOut = useTier ? sOut - hOut : sOut;
  const lThink = useTier ? Math.max(0, Math.min(lOut, sThink - hThink)) : sThink;

  const rHigh = useTier ? rate.longCtx : rate;

  const uncachedInputCost = (lIn / 1e6) * rate.inputPer1M + (useTier ? (hIn / 1e6) * rHigh.inputPer1M : 0);
  const cacheReadCost = (lCr / 1e6) * rate.cacheReadPer1M + (useTier ? (hCr / 1e6) * rHigh.cacheReadPer1M : 0);
  const outputCost = (lOut / 1e6) * rate.outputPer1M + (useTier ? (hOut / 1e6) * rHigh.outputPer1M : 0);
  const thinkingCostShare = (lThink / 1e6) * rate.outputPer1M + (useTier ? (hThink / 1e6) * rHigh.outputPer1M : 0);

  const estimatedApiCost = uncachedInputCost + cacheReadCost + outputCost;
  const costWithoutCache =
    ((lIn + lCr) / 1e6) * rate.inputPer1M +
    (useTier ? ((hIn + hCr) / 1e6) * rHigh.inputPer1M : 0) +
    outputCost;
  const cacheSavings = Math.max(0, costWithoutCache - estimatedApiCost);

  return {
    rate,
    isFallback,
    unpriced: false,
    uncachedInputCost,
    cacheReadCost,
    outputCost,
    thinkingCostShare,
    estimatedApiCost,
    costWithoutCache,
    cacheSavings,
    longCtxTokens: hIn + hCr + hOut,
    longCtxApplied: useTier,
  };
}

export function computeBucketCost(b, opts = {}) {
  if (!b) return computeTokenCost('', 0, 0, 0, 0, opts);
  const hasLong = b.length >= 12 && ((b[8] || 0) > 0 || (b[9] || 0) > 0 || (b[10] || 0) > 0);
  const longCtx = hasLong
    ? { inp: b[8] || 0, cr: b[9] || 0, out: b[10] || 0, think: b[11] || 0 }
    : null;
  return computeTokenCost(b[2], b[3], b[4], b[5], b[6], longCtx ? { ...opts, longCtx } : opts);
}

export function fmtUsd(amount, compact = false) {
  const v = Number(amount);
  if (!Number.isFinite(v) || v <= 0) return '$0.00';
  if (v < 0.01) return '<$0.01';
  if (compact) {
    if (v >= 999_950) return '$' + (v / 1e6).toFixed(2) + 'M';
    if (v >= 9_999.5) return '$' + (v / 1e3).toFixed(1) + 'K';
    if (v >= 999.5) return '$' + Math.round(v).toLocaleString('en-US');
    if (v >= 99.995) return '$' + Math.round(v);
    return '$' + v.toFixed(2);
  }
  if (v >= 999.995) return '$' + Math.round(v).toLocaleString('en-US');
  return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
