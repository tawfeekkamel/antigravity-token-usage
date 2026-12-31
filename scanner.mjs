import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import {
  computeBucketCost,
  fmtUsd,
  LONG_CONTEXT_THRESHOLD,
  PRICING_UPDATED_AT,
} from './pricing.mjs';

// Built-in Antigravity protobuf Model enum ID -> canonical model name registry.
// Sources: Antigravity official model metadata & community adapters (legacy 200-399 + MODEL_PLACEHOLDER_M{N} = 1000+N).
export const KNOWN_MODEL_ENUMS = {
  // Legacy protobuf enum IDs
  246: 'gemini-2.5-pro',
  281: 'claude-sonnet-4',
  282: 'claude-sonnet-4',
  290: 'claude-opus-4',
  291: 'claude-opus-4-thinking',
  312: 'gemini-2.5-flash',
  313: 'gemini-2.5-flash-thinking',
  327: 'gemini-2.5-pro',
  329: 'gemini-2.5-flash-thinking',
  330: 'gemini-2.5-flash-lite',
  331: 'gemini-2.5-pro',
  332: 'gemini-2.5-flash',
  333: 'claude-sonnet-4-5',
  334: 'claude-sonnet-4-5-thinking',
  340: 'claude-haiku-4-5',
  341: 'claude-haiku-4-5-thinking',
  342: 'gpt-oss-120b-medium',
  // Dynamic placeholder enum IDs (MODEL_PLACEHOLDER_M{N} => 1000 + N)
  1007: 'gemini-3-pro-high',
  1008: 'gemini-3-pro-low',
  1012: 'claude-opus-4-5-thinking',
  1016: 'gemini-3.1-pro-high',
  1018: 'gemini-3-flash',
  1019: 'tab-flash-lite-preview',
  1020: 'gemini-3.5-flash-medium',
  1021: 'gemini-3.1-flash-image',
  1026: 'claude-opus-4-6-thinking',
  1028: 'tab-jump-flash-lite-preview',
  1035: 'claude-sonnet-4-6-thinking',
  1036: 'gemini-3.1-pro-low',
  1037: 'gemini-3.1-pro-high',
  1047: 'gemini-3-flash',
  1050: 'gemini-3.1-flash-lite',
  1071: 'gemini-3.6-flash-high',
  1072: 'gemini-3.6-flash-medium',
  1073: 'gemini-3.6-flash-low',
  1084: 'gemini-3.5-flash-high',
  1132: 'gemini-3.5-flash-high',
  1133: 'gemini-3.5-flash-high',
  1187: 'gemini-3.5-flash-extra-low',
  1196: 'gemini-3.6-flash-tiered',
  1198: 'gemini-3.5-flash-lite',
  1266: 'gemini-3.6-flash',
  1298: 'gemini-3.7-flash-high',
  1299: 'gemini-3.7-flash-medium',
  1300: 'gemini-3.7-flash-low',
  1301: 'gemini-3.7-flash-tiered',
  1318: 'gemini-3.8-flash-high',
  1319: 'gemini-3.8-flash-medium',
  1320: 'gemini-3.8-flash-low',
  1322: 'gemini-3.8-flash-tiered',
  1400: 'claude-opus-5-5-low',
  1401: 'claude-opus-5-5-medium',
  1402: 'claude-opus-5-5-high',
  1403: 'claude-sonnet-5-5-low',
  1404: 'claude-sonnet-5-5-medium',
  1405: 'claude-sonnet-5-5-high',
  1416: 'gemini-4-argon-xhigh',
  1417: 'gemini-4-argon-high',
  1418: 'gemini-4-argon-medium',
  1419: 'gemini-4-argon-low',
  1421: 'gemini-4-argon',
  1427: 'gemini-4-carbon-high',
  1437: 'gemini-4-carbon-medium',
  1438: 'gemini-4-carbon-low',
  1525: 'gemini-4-hydrogen-high',
  1526: 'gemini-4-hydrogen-medium',
  1527: 'gemini-4-hydrogen-low',
  1528: 'gemini-4-hydrogen-xhigh',
  1530: 'gemini-4-hydrogen-tiered-high',
  1531: 'gemini-4-hydrogen-tiered-xhigh',
  1532: 'gemini-4-neon-high',
  1533: 'gemini-4-neon-medium',
  1534: 'gemini-4-neon-low',
  1535: 'gemini-4-neon-xhigh',
  1537: 'gemini-pro-orchestrator-neon',
  1556: 'gemini-4-helium-high',
  1557: 'gemini-4-helium-medium',
  1558: 'gemini-4-helium-low',
  1559: 'gemini-4-helium-xhigh',
  1578: 'gemini-4-hydrogen-sonar',
  1667: 'gemini-pro-orchestrator',
  1668: 'gemini-pro-orchestrator-argon',
  1669: 'gemini-flash-worker-agy',
  1670: 'gemini-4-carbon-high',
  1681: 'gemini-pro-orchestrator-argon',
};

// Normalize known transcript model aliases to match canonical KNOWN_MODEL_ENUMS names
const MODEL_NAME_ALIASES = {
  'gemini-helium-high': 'gemini-4-helium-high',
  'gemini-helium-medium': 'gemini-4-helium-medium',
  'gemini-helium-low': 'gemini-4-helium-low',
  'gemini-helium-xhigh': 'gemini-4-helium-xhigh',
};

function canonicalizeModelName(name) {
  const raw = String(name || '').trim();
  if (!raw) return 'unknown';
  return MODEL_NAME_ALIASES[raw.toLowerCase()] || raw;
}

// Local timezone YYYY-MM-DD formatter (prevents UTC midnight day-boundary skew)
export function toLocalDay(input) {
  if (!input && input !== 0) return '';
  const dt = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(dt.getTime())) return '';
  const y = dt.getFullYear();
  if (y < 2000 || y > 2100) return '';
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseDateStringToLocalDay(raw) {
  const s = String(raw || '').trim();
  if (!s || s.startsWith('0001')) return '';
  // If already plain YYYY-MM-DD without time component, preserve it directly
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = toLocalDay(s);
  if (d) return d;
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : '';
}

function shiftLocalDay(isoDay, deltaDays) {
  const [y, m, d] = isoDay.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

// In-memory memoization caches keyed by file path -> { sig, value }
// Keeps refresh scans under ~25 ms while immediately picking up live WAL changes.
const summaryDbCache = new Map();
const dbParseCache = new Map();
const transcriptParseCache = new Map();

export function clearScanCache() {
  summaryDbCache.clear();
  dbParseCache.clear();
  transcriptParseCache.clear();
}

function getFileSig(filePath, includeWal = false) {
  let st;
  try {
    st = fs.statSync(filePath);
  } catch {
    return null;
  }
  let sig = `${st.mtimeMs}:${st.size}`;
  if (includeWal) {
    try {
      const wst = fs.statSync(`${filePath}-wal`);
      sig += `|${wst.mtimeMs}:${wst.size}`;
    } catch {
      sig += '|0';
    }
  }
  return { sig, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs || st.mtimeMs };
}

function parseProtoShallow(buf) {
  const fields = [];
  let i = 0;
  while (i < buf.length) {
    let tag = 0n;
    let shift = 0n;
    while (i < buf.length) {
      const b = buf[i++];
      tag |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7n;
      if (shift > 63n) return null;
    }
    const f = Number(tag >> 3n);
    const w = Number(tag & 7n);
    if (f <= 0 || f > 100000) return null;
    if (w === 0) {
      let val = 0n;
      shift = 0n;
      while (i < buf.length) {
        const b = buf[i++];
        val |= BigInt(b & 0x7f) << shift;
        if ((b & 0x80) === 0) break;
        shift += 7n;
        if (shift > 63n) return null;
      }
      fields.push({ f, w, v: Number(val) });
    } else if (w === 1) {
      if (i + 8 > buf.length) return null;
      i += 8;
      fields.push({ f, w });
    } else if (w === 2) {
      let len = 0n;
      shift = 0n;
      while (i < buf.length) {
        const b = buf[i++];
        len |= BigInt(b & 0x7f) << shift;
        if ((b & 0x80) === 0) break;
        shift += 7n;
        if (shift > 35n) return null;
      }
      const n = Number(len);
      if (n < 0 || i + n > buf.length) return null;
      fields.push({ f, w, buf: buf.subarray(i, i + n) });
      i += n;
    } else if (w === 5) {
      if (i + 4 > buf.length) return null;
      i += 4;
      fields.push({ f, w });
    } else {
      return null;
    }
  }
  return fields;
}

function readPackedVarints(buf) {
  const out = [];
  let i = 0;
  while (i < buf.length) {
    let val = 0n;
    let shift = 0n;
    while (i < buf.length) {
      const b = buf[i++];
      val |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7n;
      if (shift > 63n) return out;
    }
    out.push(Number(val));
  }
  return out;
}

function extractUsageFields(uBuf) {
  const u = parseProtoShallow(uBuf);
  if (!u) return null;
  const getVar = (num) => u.find((p) => p.f === num && p.w === 0)?.v || 0;
  const getStr = (num) => u.find((p) => p.f === num && p.w === 2)?.buf.toString('utf8') || '';
  const input = getVar(2);
  const output = getVar(3);
  const cacheRead = getVar(5);
  if (!input && !output && !cacheRead) return null;
  return {
    modelId: getVar(1),
    input,
    output,
    cacheRead,
    thinking: getVar(9),
    responseOut: getVar(10),
    respId: getStr(11) || getStr(7),
  };
}

function extractUsageFromGenMeta(buf) {
  const top = parseProtoShallow(buf);
  if (!top) return null;
  const f1 = top.find((x) => x.f === 1 && x.w === 2);
  if (!f1) return null;
  const inner = parseProtoShallow(f1.buf);
  if (!inner) return null;
  const f4 = inner.find((x) => x.f === 4 && x.w === 2);
  if (!f4) return null;
  const usage = extractUsageFields(f4.buf);
  if (!usage) return null;
  const f2 = top.find((x) => x.f === 2 && x.w === 2);
  const stepIndices = f2 ? readPackedVarints(f2.buf) : [];
  return { ...usage, stepIndices };
}

function parseStepMetadata(buf) {
  const top = parseProtoShallow(buf);
  if (!top) return { sec: 0, day: '', usage: null };

  let sec = 0;
  let day = '';
  const f1 = top.find((x) => x.f === 1 && x.w === 2);
  if (f1) {
    const ts = parseProtoShallow(f1.buf);
    const s = ts?.find((x) => x.f === 1 && x.w === 0);
    if (s && s.v >= 1577836800 && s.v <= 2100000000) {
      sec = s.v;
      day = toLocalDay(sec * 1000);
    }
  }

  let usage = null;
  const f9 = top.find((x) => x.f === 9 && x.w === 2);
  if (f9) {
    usage = extractUsageFields(f9.buf);
  }
  if (!usage) {
    const f28 = top.find((x) => x.f === 28 && x.w === 2);
    if (f28) {
      const inner = parseProtoShallow(f28.buf);
      const f2 = inner?.find((x) => x.f === 2 && x.w === 2);
      if (f2) usage = extractUsageFields(f2.buf);
    }
  }

  return { sec, day, usage };
}

function extractParentRef(buf) {
  const top = parseProtoShallow(buf);
  if (!top) return null;
  const getStr = (num) => top.find((p) => p.f === num && p.w === 2)?.buf.toString('utf8')?.trim() || '';
  const getVar = (num) => top.find((p) => p.f === num && p.w === 0)?.v || 0;
  const parentConvId = getStr(6) || getStr(1);
  if (!parentConvId) return null;
  return {
    parentConvId,
    forkStep: getVar(2),
  };
}

const HOME_DIR_NORM = path.resolve(os.homedir()).replace(/[\\/]+$/, '').toLowerCase();
const HOME_BASE_LOWER = path.basename(HOME_DIR_NORM).toLowerCase();

function isHomePathOrUser(rawPath) {
  const cleaned = String(rawPath || '').trim().replace(/^file:\/\/\/?/i, '').replace(/[\\/]+$/, '');
  if (!cleaned) return false;
  const resolved = cleaned.replace(/\//g, path.sep).toLowerCase();
  if (resolved === HOME_DIR_NORM) return true;
  if (path.resolve(cleaned).replace(/[\\/]+$/, '').toLowerCase() === HOME_DIR_NORM) return true;
  return false;
}

function parseWorkspaceName(workspaceUrisRaw) {
  if (!workspaceUrisRaw) return '';
  let arr = [];
  if (typeof workspaceUrisRaw === 'string') {
    const trimmed = workspaceUrisRaw.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) arr = parsed;
      } catch {
        arr = [trimmed];
      }
    } else {
      arr = [trimmed];
    }
  } else if (Array.isArray(workspaceUrisRaw)) {
    arr = workspaceUrisRaw;
  }

  for (const uri of arr) {
    if (typeof uri !== 'string' || !uri.trim()) continue;
    let decoded = uri.trim();
    try {
      decoded = decodeURIComponent(decoded);
    } catch {}
    const cleaned = decoded.replace(/^file:\/\/\/?/i, '').replace(/[\\/]+$/, '');
    if (!cleaned) continue;
    if (isHomePathOrUser(cleaned)) continue;
    const parts = cleaned.split(/[\\/]/).filter(Boolean);
    if (parts.length > 0) {
      const base = parts[parts.length - 1].trim();
      // Skip bare drive letters like "C:" or OS home username when the entire URI was home
      if (/^[a-z]:$/i.test(base)) continue;
      if (base) return base;
    }
  }
  return '';
}

function readTranscriptSteps(tPath) {
  const info = getFileSig(tPath, false);
  if (!info) return { hasUserInput: false, preview: '', steps: [] };
  const cached = transcriptParseCache.get(tPath);
  if (cached && cached.sig === info.sig) return cached.value;

  let hasUserInput = false;
  let preview = '';
  const steps = [];
  let raw = '';
  try {
    raw = fs.readFileSync(tPath, 'utf8');
  } catch {
    return { hasUserInput, preview, steps };
  }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o.type === 'USER_INPUT' && typeof o.content === 'string') {
      hasUserInput = true;
      if (!preview) {
        const m = o.content.match(/<USER_REQUEST>\s*([\s\S]*?)(?:<\/USER_REQUEST>|$)/);
        preview = (m ? m[1] : o.content).replace(/\s+/g, ' ').trim().slice(0, 85);
      }
    }
    if (
      o.input_tokens !== undefined ||
      o.cache_read_tokens !== undefined ||
      o.output_tokens !== undefined
    ) {
      steps.push({
        input: o.input_tokens || 0,
        cacheRead: o.cache_read_tokens || 0,
        output: o.output_tokens || 0,
        thinking: 0,
        model: canonicalizeModelName(o.model || 'unknown'),
        day: o.created_at ? parseDateStringToLocalDay(o.created_at) : '',
      });
    }
  }
  const value = { hasUserInput, preview, steps };
  transcriptParseCache.set(tPath, { sig: info.sig, value });
  return value;
}

function readConvDb(fullPath, mtimeMs) {
  const info = getFileSig(fullPath, true);
  if (!info) return null;
  const cached = dbParseCache.get(fullPath);
  if (cached && cached.sig === info.sig) return cached.value;

  let db;
  try {
    db = new DatabaseSync(fullPath, { readOnly: true });
  } catch {
    return null;
  }

  let trajectoryType = 0;
  const parentRefs = [];
  let hasUserInput = false;
  let minStepSec = Infinity;
  let dbLastDay = '';
  const stepTsMap = {};
  const stepSecMap = {};
  const stepCalls = [];
  const genCalls = [];

  try {
    try {
      const tm = db.prepare('SELECT trajectory_type FROM trajectory_meta LIMIT 1').get();
      if (tm && tm.trajectory_type !== undefined) trajectoryType = Number(tm.trajectory_type) || 0;
    } catch {}

    try {
      for (const pr of db.prepare('SELECT data FROM parent_references ORDER BY idx').all()) {
        if (!pr.data) continue;
        const parsed = extractParentRef(Buffer.from(pr.data));
        if (parsed) parentRefs.push(parsed);
      }
    } catch {}

    try {
      for (const sr of db.prepare('SELECT idx, step_type, metadata FROM steps WHERE metadata IS NOT NULL ORDER BY idx').all()) {
        if (sr.step_type === 14) hasUserInput = true;
        const parsed = parseStepMetadata(Buffer.from(sr.metadata));
        if (parsed.sec > 0) {
          stepSecMap[sr.idx] = parsed.sec;
          if (parsed.sec < minStepSec) minStepSec = parsed.sec;
        }
        if (parsed.day) {
          stepTsMap[sr.idx] = parsed.day;
          if (!dbLastDay || parsed.day > dbLastDay) dbLastDay = parsed.day;
        }
        if (parsed.usage) {
          stepCalls.push({
            ...parsed.usage,
            stepIndices: [sr.idx],
            day: parsed.day,
            source: 'step',
          });
        }
      }
    } catch {}

    try {
      const genRows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx').all();
      for (let gi = 0; gi < genRows.length; gi++) {
        const u = extractUsageFromGenMeta(Buffer.from(genRows[gi].data));
        if (!u) continue;
        let day = '';
        for (const si of u.stepIndices) {
          if (stepTsMap[si]) {
            day = stepTsMap[si];
            break;
          }
        }
        genCalls.push({ ...u, day, source: 'gen' });
      }
    } catch {}
  } finally {
    try {
      db.close();
    } catch {}
  }

  // Merge gen_metadata calls (preferred) + any extra calls only present in steps.metadata (e.g. CHECKPOINT)
  const localRespIds = new Set();
  const localStepSig = new Set();
  const rawCalls = [];

  for (const c of genCalls) {
    rawCalls.push(c);
    if (c.respId) localRespIds.add(c.respId);
    for (const si of c.stepIndices) {
      localStepSig.add(`${si}|${c.input}|${c.cacheRead}|${c.output}`);
    }
  }
  for (const c of stepCalls) {
    if (c.respId && localRespIds.has(c.respId)) continue;
    const si = c.stepIndices[0];
    if (!c.respId && localStepSig.has(`${si}|${c.input}|${c.cacheRead}|${c.output}`)) continue;
    if (c.respId) localRespIds.add(c.respId);
    rawCalls.push(c);
  }

  const maxForkStep = parentRefs.reduce((mx, r) => Math.max(mx, r.forkStep || 0), 0);
  let firstOwnStepSec = Infinity;
  if (maxForkStep > 0) {
    for (const [k, sec] of Object.entries(stepSecMap)) {
      if (Number(k) >= maxForkStep && sec < firstOwnStepSec) firstOwnStepSec = sec;
    }
  }
  if (!Number.isFinite(firstOwnStepSec)) firstOwnStepSec = minStepSec;

  const value = {
    trajectoryType,
    parentRefs,
    maxForkStep,
    hasUserInput,
    minStepSec: Number.isFinite(minStepSec) ? minStepSec : Math.floor((mtimeMs || 0) / 1000),
    firstOwnStepSec: Number.isFinite(firstOwnStepSec) ? firstOwnStepSec : Math.floor((mtimeMs || 0) / 1000),
    dbLastDay,
    rawCalls,
  };
  dbParseCache.set(fullPath, { sig: info.sig, value });
  return value;
}

export function scanTokenUsage() {
  const roots = [
    { name: 'antigravity', dir: path.join(os.homedir(), '.gemini', 'antigravity') },
    { name: 'antigravity-cli', dir: path.join(os.homedir(), '.gemini', 'antigravity-cli') },
  ];

  // 1. Read conversation_summaries.db (titles, projects, workspace URIs, parent links, nesting_depth, legacy .pb step counts)
  const summaries = {};
  const parentLinks = {};
  const ftsProjects = {};
  let hasNestingCol = false;

  const readSummaryDb = (sumPath, rootName) => {
    const info = getFileSig(sumPath, true);
    if (!info) return null;
    const cached = summaryDbCache.get(sumPath);
    if (cached && cached.sig === info.sig) return cached.value;

    const localFts = {};
    const localParents = {};
    const localSums = {};
    let localHasNesting = false;
    try {
      const db = new DatabaseSync(sumPath, { readOnly: true });
      try {
        for (const r of db.prepare('SELECT DISTINCT conversation_id, project, workspace FROM conversations_fts').all()) {
          let p = String(r.project || '').trim();
          let w = String(r.workspace || '').trim();
          if (p && (/[\\/:]/.test(p) || isHomePathOrUser(p))) {
            p = parseWorkspaceName(p);
          }
          if (w) {
            w = parseWorkspaceName(w);
          }
          const cleanP = isIgnoredProject(p) ? '' : p;
          const cleanW = isIgnoredProject(w) ? '' : w;
          if (cleanP || cleanW) {
            localFts[r.conversation_id] = cleanP || cleanW;
          }
        }
      } catch {}

      try {
        for (const r of db.prepare('SELECT conversation_id, parent_id FROM conversation_parents').all()) {
          if (r.conversation_id && r.parent_id && r.conversation_id !== r.parent_id) {
            localParents[r.conversation_id] = r.parent_id;
          }
        }
      } catch {}

      let rows = [];
      try {
        rows = db
          .prepare(
            'SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris, project_id, parent_conversation_id, nesting_depth, agent_name FROM conversation_summaries'
          )
          .all();
        localHasNesting = true;
      } catch {
        rows = db
          .prepare(
            'SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris, project_id, parent_conversation_id FROM conversation_summaries'
          )
          .all();
      }
      for (const r of rows) {
        const wsName = parseWorkspaceName(r.workspace_uris);
        const ftsName = localFts[r.conversation_id] || '';
        const parentId =
          r.parent_conversation_id && r.parent_conversation_id !== r.conversation_id
            ? r.parent_conversation_id
            : localParents[r.conversation_id] || '';
        if (parentId) localParents[r.conversation_id] = parentId;
        localSums[r.conversation_id] = {
          title: String(r.title || r.preview || '').trim(),
          stepCount: Number(r.step_count || 0),
          lastMod: parseDateStringToLocalDay(r.last_modified_time),
          parentId,
          nestingDepth: Number(r.nesting_depth || 0),
          agentName: String(r.agent_name || '').trim(),
          project: ftsName || wsName || '',
          projectId: r.project_id || '',
          root: rootName,
        };
      }
      db.close();
    } catch {
      return null;
    }
    const value = { localFts, localParents, localSums, localHasNesting };
    summaryDbCache.set(sumPath, { sig: info.sig, value });
    return value;
  };

  for (const root of roots) {
    const sumPath = path.join(root.dir, 'conversation_summaries.db');
    const res = readSummaryDb(sumPath, root.name);
    if (!res) continue;
    if (res.localHasNesting) hasNestingCol = true;
    Object.assign(ftsProjects, res.localFts);
    Object.assign(parentLinks, res.localParents);
    Object.assign(summaries, res.localSums);
  }

  // 2. Discover all .db files and read cached metadata + parent_references BEFORE sorting
  const allDbFiles = [];
  const activeDbPaths = new Set();
  const activeTranscriptPaths = new Set();

  for (const root of roots) {
    const convDir = path.join(root.dir, 'conversations');
    if (!fs.existsSync(convDir)) continue;
    let files = [];
    try {
      files = fs.readdirSync(convDir);
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.endsWith('.db')) continue;
      const full = path.join(convDir, f);
      let st;
      try {
        st = fs.statSync(full);
      } catch {
        continue;
      }
      activeDbPaths.add(full);
      const id = f.slice(0, -3);
      const parsed = readConvDb(full, st.mtimeMs);
      if (!parsed) continue;
      // Merge parent_references from .db into parentLinks (direct fork parent!)
      const lastRef = parsed.parentRefs.length > 0 ? parsed.parentRefs[parsed.parentRefs.length - 1] : null;
      if (lastRef?.parentConvId && lastRef.parentConvId !== id) {
        parentLinks[id] = lastRef.parentConvId;
      }
      allDbFiles.push({
        id,
        full,
        root,
        mtime: st.mtimeMs,
        birthtime: st.birthtimeMs || st.mtimeMs,
        parsed,
      });
    }
  }

  // Canonicalize project names (separator + case normalization while keeping prettiest casing)
  const canonicalProjectMap = new Map();
  function isIgnoredProject(raw) {
    const cleaned = String(raw || '').trim();
    if (!cleaned) return true;
    if (isHomePathOrUser(cleaned)) return true;
    const lower = cleaned.toLowerCase();
    if (
      lower === 'outside-of-project' ||
      lower === 'default-cli-project' ||
      lower === 'cli project' ||
      lower === 'cli-project' ||
      lower === HOME_BASE_LOWER
    ) {
      return true;
    }
    return false;
  }

  const normalizeProject = (raw) => {
    let cleaned = String(raw || '').trim();
    if (!cleaned) return '';
    if (/[\\/:]/.test(cleaned) || isHomePathOrUser(cleaned)) {
      cleaned = parseWorkspaceName(cleaned);
    }
    if (isIgnoredProject(cleaned)) return '';
    // Unify separator variants like "Peace Way Travel" vs "Peace-Way-Travel"
    const key = cleaned.toLowerCase().replace(/[-_\s]+/g, ' ').trim();
    if (!key) return '';
    if (!canonicalProjectMap.has(key)) {
      canonicalProjectMap.set(key, cleaned);
    } else {
      // Prefer a human-readable spaced/title-cased variant over hyphenated/slugged variant
      const existing = canonicalProjectMap.get(key);
      if ((existing.includes('-') || existing.includes('_')) && !cleaned.includes('-') && !cleaned.includes('_')) {
        canonicalProjectMap.set(key, cleaned);
      }
    }
    return canonicalProjectMap.get(key);
  };

  // Pre-seed canonicalProjectMap so every conversation gets the exact same canonical display name
  for (const s of Object.values(summaries)) {
    if (s.project) normalizeProject(s.project);
  }
  for (const p of Object.values(ftsProjects)) {
    if (p) normalizeProject(p);
  }

  const getDirectParent = (id) => {
    const p = parentLinks[id] || summaries[id]?.parentId || '';
    return p && p !== id ? p : '';
  };

  const resolveProject = (id) => {
    let cur = id;
    const seen = new Set();
    for (let depth = 0; depth < 10 && cur && !seen.has(cur); depth++) {
      seen.add(cur);
      const direct = normalizeProject(summaries[cur]?.project || ftsProjects[cur] || '');
      if (direct) return direct;
      cur = getDirectParent(cur);
    }
    return 'No Project / General';
  };

  // Compute fork/ancestor DAG depth so parent sessions ALWAYS precede child forks during respId deduplication
  const depthMemo = new Map();
  const getAncestorDepth = (id) => {
    if (depthMemo.has(id)) return depthMemo.get(id);
    const visiting = new Set();
    let cur = id;
    let d = 0;
    while (cur && !visiting.has(cur) && d < 16) {
      visiting.add(cur);
      const p = getDirectParent(cur);
      if (!p) break;
      d++;
      cur = p;
    }
    depthMemo.set(id, d);
    return d;
  };

  allDbFiles.sort((a, b) => {
    const da = getAncestorDepth(a.id);
    const db = getAncestorDepth(b.id);
    if (da !== db) return da - db;
    if (a.parsed.minStepSec !== b.parsed.minStepSec) return a.parsed.minStepSec - b.parsed.minStepSec;
    if (a.parsed.maxForkStep !== b.parsed.maxForkStep) return a.parsed.maxForkStep - b.parsed.maxForkStep;
    if (a.parsed.firstOwnStepSec !== b.parsed.firstOwnStepSec) return a.parsed.firstOwnStepSec - b.parsed.firstOwnStepSec;
    if (a.birthtime !== b.birthtime) return a.birthtime - b.birthtime;
    return a.id.localeCompare(b.id);
  });

  // 3. Process .db files in topological ancestor-first order
  const enumToName = {};
  const dbEntries = [];
  const parsedExactIds = new Set();
  const seenRespIds = new Set();
  let totalRawCalls = 0;
  let dedupedCalls = 0;
  let calibSteps = 0;
  let calibIn = 0;
  let calibCr = 0;
  let calibOut = 0;
  let calibThink = 0;
  let calibCalls = 0;

  for (const item of allDbFiles) {
    const { id, root, parsed } = item;
    const tPath = path.join(root.dir, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
    activeTranscriptPaths.add(tPath);
    const tr = readTranscriptSteps(tPath);
    const hasUserInput = tr.hasUserInput || parsed.hasUserInput;

    // Index transcript steps by (input, cacheRead, output) tuple instead of brittle array index
    const trByTuple = new Map();
    for (const ts of tr.steps) {
      const k = `${ts.input}|${ts.cacheRead}|${ts.output}`;
      let list = trByTuple.get(k);
      if (!list) {
        list = [];
        trByTuple.set(k, list);
      }
      list.push(ts);
    }

    const fallbackDay =
      parsed.dbLastDay || summaries[id]?.lastMod || toLocalDay(item.mtime) || 'unknown';
    const calls = [];
    let sessionDeduped = 0;

    for (const u of parsed.rawCalls) {
      totalRawCalls++;

      const tupleKey = `${u.input}|${u.cacheRead}|${u.output}`;
      const matchList = trByTuple.get(tupleKey);
      const tm = matchList && matchList.length > 0 ? matchList.shift() : null;
      if (u.modelId > 0 && tm && tm.model && tm.model !== 'unknown' && !KNOWN_MODEL_ENUMS[u.modelId]) {
        enumToName[u.modelId] = canonicalizeModelName(tm.model);
      }

      if (u.respId && seenRespIds.has(u.respId)) {
        dedupedCalls++;
        sessionDeduped++;
        continue;
      }
      if (u.respId) seenRespIds.add(u.respId);

      const day = u.day || tm?.day || fallbackDay;
      // Preserve transcript model name when step-level call has modelId=0 (e.g. f28.f2 CHECKPOINT)
      const fallbackModelName = !u.modelId && tm?.model && tm.model !== 'unknown' ? tm.model : '';
      calls.push({ ...u, day, fallbackModelName });
    }

    if (calls.length === 0) continue;

    parsedExactIds.add(id);
    const sum = summaries[id];
    const directParentId = getDirectParent(id);
    const isQuoteSideChat = parsed.trajectoryType === 22;
    const isTrueSubagent =
      (sum?.nestingDepth || 0) >= 1 || (!hasUserInput && !isQuoteSideChat);
    const isSub = isTrueSubagent ? 1 : 0;
    const project = resolveProject(id);
    const title = (sum?.title || tr.preview || (isSub ? '(Subagent session)' : '(Untitled chat)')).slice(0, 90);

    // Calibrate legacy .pb rates strictly on clean, unforked root main conversations
    const isForked = parsed.parentRefs.length > 0 || Boolean(directParentId) || sessionDeduped > 0;
    if (sum && sum.stepCount > 0 && !isSub && !isForked) {
      calibSteps += sum.stepCount;
      for (const c of calls) {
        calibIn += c.input;
        calibCr += c.cacheRead;
        calibOut += c.output;
        calibThink += c.thinking;
        calibCalls++;
      }
    }

    dbEntries.push({ id, title, isSub, project, parentId: directParentId, calls });
  }

  // 4. Fallback: scan transcript.jsonl for any brain/<id> not already parsed from .db
  const fallbackEntries = [];
  for (const root of roots) {
    const brainDir = path.join(root.dir, 'brain');
    if (!fs.existsSync(brainDir)) continue;
    let dirs = [];
    try {
      dirs = fs.readdirSync(brainDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    } catch {
      continue;
    }
    for (const d of dirs) {
      const id = d.name;
      if (parsedExactIds.has(id)) continue;
      const tPath = path.join(brainDir, id, '.system_generated', 'logs', 'transcript.jsonl');
      activeTranscriptPaths.add(tPath);
      const tr = readTranscriptSteps(tPath);
      if (tr.steps.length === 0) continue;
      parsedExactIds.add(id);
      const sum = summaries[id];
      const directParentId = getDirectParent(id);
      const isSub = (sum?.nestingDepth || 0) >= 1 || !tr.hasUserInput ? 1 : 0;
      const project = resolveProject(id);
      const title = (sum?.title || tr.preview || (isSub ? '(Subagent session)' : '(Untitled chat)')).slice(0, 90);
      fallbackEntries.push({ id, title, isSub, project, parentId: directParentId, steps: tr.steps });
    }
  }

  // Evict stale deleted files from memoization caches
  for (const k of dbParseCache.keys()) {
    if (!activeDbPaths.has(k)) dbParseCache.delete(k);
  }
  for (const k of transcriptParseCache.keys()) {
    if (!activeTranscriptPaths.has(k)) transcriptParseCache.delete(k);
  }

  // 5. Build conversations list & compact per-conversation (convIdx, day, model) buckets
  // Conv tuple:
  //   [0:id, 1:title, 2:sub, 3:first, 4:last, 5:steps, 6:in, 7:cr, 8:out, 9:think, 10:models, 11:isEst, 12:project, 13:directParentId, 14?:uiSteps]
  // Bucket tuple:
  //   [0:convIdx, 1:day, 2:model, 3:in, 4:cr, 5:out, 6:think, 7:steps, 8?:in200k, 9?:cr200k, 10?:out200k, 11?:think200k, 12?:steps200k]
  const rawEntries = [];
  const resolveModel = (id, fallbackName = '') =>
    KNOWN_MODEL_ENUMS[id] ||
    enumToName[id] ||
    (fallbackName ? canonicalizeModelName(fallbackName) : '') ||
    (id ? `model-id-${id}` : 'unknown');

  const collectEntry = (id, title, isSub, project, parentId, calls, isEst, uiSteps) => {
    let cIn = 0;
    let cCr = 0;
    let cOut = 0;
    let cThink = 0;
    let first = '';
    let last = '';
    const mMap = {};
    const localBuckets = {};

    for (const c of calls) {
      const mName = c.modelName;
      const day = c.day || 'unknown';
      const cnt = c.callCount || 1;
      cIn += c.input;
      cCr += c.cacheRead;
      cOut += c.output;
      cThink += c.thinking || 0;
      if (day !== 'unknown') {
        if (!first || day < first) first = day;
        if (!last || day > last) last = day;
      }
      mMap[mName] = (mMap[mName] || 0) + (c.input + c.cacheRead + c.output);
      const bk = `${day}|${mName}`;
      if (!localBuckets[bk]) {
        localBuckets[bk] = [day, mName, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      }
      const lb = localBuckets[bk];
      lb[2] += c.input;
      lb[3] += c.cacheRead;
      lb[4] += c.output;
      lb[5] += c.thinking || 0;
      lb[6] += cnt;

      // Track per-call >200K prompt-token tier subset for exact calls
      if (!isEst && cnt === 1 && c.input + c.cacheRead > LONG_CONTEXT_THRESHOLD) {
        lb[7] += c.input;
        lb[8] += c.cacheRead;
        lb[9] += c.output;
        lb[10] += c.thinking || 0;
        lb[11] += 1;
      }
    }

    const topModels = Object.entries(mMap)
      .sort((a, b) => b[1] - a[1])
      .map((x) => x[0]);
    const totalCalls = calls.reduce((acc, c) => acc + (c.callCount || 1), 0);
    const convRow = [
      id,
      title,
      isSub,
      first,
      last,
      totalCalls,
      cIn,
      cCr,
      cOut,
      cThink,
      topModels,
      isEst,
      project,
      parentId || '',
    ];
    if (uiSteps !== undefined) convRow.push(uiSteps);
    rawEntries.push({
      total: cIn + cCr + cOut,
      convRow,
      localBuckets: Object.values(localBuckets),
    });
  };

  for (const e of dbEntries) {
    collectEntry(
      e.id,
      e.title,
      e.isSub,
      e.project,
      e.parentId,
      e.calls.map((c) => ({ ...c, modelName: resolveModel(c.modelId, c.fallbackModelName) })),
      0
    );
  }

  for (const e of fallbackEntries) {
    collectEntry(
      e.id,
      e.title,
      e.isSub,
      e.project,
      e.parentId,
      e.steps.map((s) => ({ ...s, modelName: canonicalizeModelName(s.model || 'unknown') })),
      0
    );
  }

  // 6. Add legacy .pb-only chats from conversation_summaries.db using clean calibrated rates
  const rateIn = calibSteps > 0 ? calibIn / calibSteps : 4800;
  const rateCr = calibSteps > 0 ? calibCr / calibSteps : 41500;
  const rateOut = calibSteps > 0 ? calibOut / calibSteps : 550;
  const rateThink = calibSteps > 0 ? calibThink / calibSteps : 200;
  const rateCalls = calibSteps > 0 ? calibCalls / calibSteps : 0.45;

  let legacyPbCount = 0;
  let legacyPbSteps = 0;

  for (const root of roots) {
    const convDir = path.join(root.dir, 'conversations');
    if (!fs.existsSync(convDir)) continue;
    let files = [];
    try {
      files = fs.readdirSync(convDir);
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.endsWith('.pb')) continue;
      const id = f.slice(0, -3);
      // Only skip if we actually extracted exact calls for this ID (never drop because of an empty 0-call .db stub)
      if (parsedExactIds.has(id)) continue;
      const sum = summaries[id];
      const uiSteps = sum?.stepCount || 0;
      if (uiSteps <= 0) continue;
      let day = sum?.lastMod || '';
      if (!day) {
        try {
          day = toLocalDay(fs.statSync(path.join(convDir, f)).mtimeMs);
        } catch {
          day = 'unknown';
        }
      }
      legacyPbCount++;
      legacyPbSteps += uiSteps;
      const estIn = Math.round(uiSteps * rateIn);
      const estCr = Math.round(uiSteps * rateCr);
      const estOut = Math.round(uiSteps * rateOut);
      const estThink = Math.round(uiSteps * rateThink);
      const estCalls = Math.max(1, Math.round(uiSteps * rateCalls));
      const directParentId = getDirectParent(id);
      const isSub = hasNestingCol
        ? (sum?.nestingDepth || 0) >= 1
          ? 1
          : 0
        : directParentId
          ? 1
          : 0;
      const project = resolveProject(id);
      const title = (sum?.title || '(Legacy .pb chat)').slice(0, 90);
      collectEntry(
        id,
        title,
        isSub,
        project,
        directParentId,
        [{ day, modelName: 'legacy-pb-estimated', input: estIn, cacheRead: estCr, output: estOut, thinking: estThink, callCount: estCalls }],
        1,
        uiSteps
      );
    }
  }

  rawEntries.sort((a, b) => b.total - a.total);
  const convs = [];
  const buckets = [];
  let longCtxCalls = 0;
  for (let idx = 0; idx < rawEntries.length; idx++) {
    convs.push(rawEntries[idx].convRow);
    for (const lb of rawEntries[idx].localBuckets) {
      if (lb[11] > 0) {
        longCtxCalls += lb[11];
        buckets.push([idx, lb[0], lb[1], lb[2], lb[3], lb[4], lb[5], lb[6], lb[7], lb[8], lb[9], lb[10], lb[11]]);
      } else {
        buckets.push([idx, lb[0], lb[1], lb[2], lb[3], lb[4], lb[5], lb[6]]);
      }
    }
  }

  const projectSet = new Set(convs.map((c) => c[12]).filter((p) => p && p !== 'No Project / General'));

  return {
    generatedAt: new Date().toISOString(),
    meta: {
      exactSessions: dbEntries.length + fallbackEntries.length,
      dbSessions: dbEntries.length,
      transcriptFallbackSessions: fallbackEntries.length,
      legacyPbSessions: legacyPbCount,
      legacyPbUiSteps: legacyPbSteps,
      totalRawCalls,
      dedupedCalls,
      uniqueExactCalls: totalRawCalls - dedupedCalls + fallbackEntries.reduce((a, e) => a + e.steps.length, 0),
      longCtxCalls,
      calibTokensPerUiStep: Math.round(rateIn + rateCr + rateOut),
      projectCount: projectSet.size,
      localToday: toLocalDay(new Date()),
    },
    buckets,
    convs,
  };
}

export function isConvOrDescendant(convId, targetId, convById) {
  if (!targetId) return true;
  const target = targetId.toLowerCase();
  let cur = (convId || '').toLowerCase();
  const seen = new Set();
  for (let depth = 0; depth < 12 && cur && !seen.has(cur); depth++) {
    if (cur === target) return true;
    seen.add(cur);
    const parent = convById[cur]?.[13];
    if (!parent) break;
    cur = parent.toLowerCase();
  }
  return false;
}

export function summarizeUsage(data, opts = {}) {
  const {
    days,
    range,
    month,
    model,
    project,
    conversationId,
    includeLegacy = true,
    sessionType = 'all',
    pricingOverrides = null,
    includeFallbackPricing = true,
  } = opts;

  const today = toLocalDay(new Date());
  let cutoffDay = null;
  let upperDay = null;
  let effectiveRange = range || 'all';

  if (days && Number(days) > 0) {
    cutoffDay = shiftLocalDay(today, -(Number(days) - 1));
    upperDay = today;
  } else if (effectiveRange === '7d') {
    cutoffDay = shiftLocalDay(today, -6);
    upperDay = today;
  } else if (effectiveRange === '30d') {
    cutoffDay = shiftLocalDay(today, -29);
    upperDay = today;
  } else if (effectiveRange === '2026-H2') {
    cutoffDay = '2026-06-01';
    upperDay = '2026-12-31';
  } else if (effectiveRange === 'legacy') {
    upperDay = '2026-05-31';
  } else if (/^\d{4}$/.test(effectiveRange)) {
    cutoffDay = `${effectiveRange}-01-01`;
    upperDay = `${effectiveRange}-12-31`;
  }

  const projNeedle = project && project !== 'all' ? project.toLowerCase() : null;
  const convNeedle = conversationId ? conversationId.toLowerCase() : null;
  const convById = {};
  for (const c of data.convs || []) {
    convById[(c[0] || '').toLowerCase()] = c;
  }

  // Case-insensitive model matching (exact match if present in data, else substring match)
  let modelNeedle = model && model !== 'all' ? String(model).trim().toLowerCase() : null;
  let modelExactMatch = false;
  if (modelNeedle) {
    for (const b of data.buckets || []) {
      if ((b[2] || '').toLowerCase() === modelNeedle) {
        modelExactMatch = true;
        break;
      }
    }
  }

  const pOpts = { overrides: pricingOverrides, includeFallback: includeFallbackPricing };

  let exactIn = 0, exactCr = 0, exactOut = 0, exactThink = 0, exactCalls = 0;
  let estTot = 0, estCalls = 0;
  let estApiCost = 0, estCacheSavings = 0, estCostWithoutCache = 0;
  let exactMatchedCost = 0, fallbackEstimatedCost = 0;
  const byModel = {};
  const byProject = {};

  for (const b of data.buckets) {
    const [convIdx, day, m, inp, cr, out, think, steps] = b;
    const c = data.convs[convIdx];
    if (!c) continue;
    const [id, , sub, , , , , , , , , isEst, proj] = c;

    if (!includeLegacy && isEst === 1) continue;
    if (sessionType === 'main' && sub === 1) continue;
    if (sessionType === 'sub' && sub === 0) continue;
    if (modelNeedle) {
      const ml = (m || '').toLowerCase();
      if (modelExactMatch ? ml !== modelNeedle : !ml.includes(modelNeedle)) continue;
    }
    if (projNeedle && (proj || 'No Project / General').toLowerCase() !== projNeedle) continue;
    if (convNeedle && !isConvOrDescendant(id, convNeedle, convById)) continue;
    if (cutoffDay && (!day || day === 'unknown' || day < cutoffDay)) continue;
    if (upperDay && (!day || day === 'unknown' || day > upperDay)) continue;
    if (month && (!day || !day.startsWith(month))) continue;

    if (isEst === 1) {
      estTot += inp + cr + out;
      estCalls += steps;
    } else {
      exactIn += inp;
      exactCr += cr;
      exactOut += out;
      exactThink += think;
      exactCalls += steps;
    }
    const costInfo = computeBucketCost(b, pOpts);
    estApiCost += costInfo.estimatedApiCost;
    estCacheSavings += costInfo.cacheSavings;
    estCostWithoutCache += costInfo.costWithoutCache;
    if (costInfo.isFallback) fallbackEstimatedCost += costInfo.estimatedApiCost;
    else exactMatchedCost += costInfo.estimatedApiCost;

    byModel[m] = (byModel[m] || 0) + (inp + cr + out);
    byProject[proj] = (byProject[proj] || 0) + (inp + cr + out);
  }

  const exactTot = exactIn + exactCr + exactOut;
  const fmtM = (n) => {
    const v = Number(n) || 0;
    if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
    if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
    if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
    return String(Math.round(v));
  };
  const hitRate = exactIn + exactCr > 0 ? ((exactCr / (exactIn + exactCr)) * 100).toFixed(1) : '0.0';
  const topProjects = Object.entries(byProject)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([p, t]) => `${p}: ${fmtM(t)}`)
    .join(', ');
  const topModels = Object.entries(byModel)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([m, t]) => `${m}: ${fmtM(t)}`)
    .join(', ');

  const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const parts = [
    `Exact (.db/transcript): ${fmtM(exactTot)} tokens across ${exactCalls.toLocaleString('en-US')} model calls (Uncached In: ${fmtM(exactIn)}, Cache Read: ${fmtM(exactCr)} [${hitRate}% hit], Output: ${fmtM(exactOut)} incl. ${fmtM(exactThink)} thinking).`,
  ];
  if (includeLegacy && estTot > 0) {
    parts.push(`Legacy encrypted .pb estimates: ~${fmtM(estTot)} tokens (~${estCalls.toLocaleString('en-US')} est. calls). Combined: ~${fmtM(exactTot + estTot)} tokens.`);
  }
  parts.push(
    `Est. API-equivalent value: ~${fmtUsd(estApiCost)} (caching saved ~${fmtUsd(estCacheSavings)}; public API ref. rates incl. >200K tiers, not subscription billing).`
  );
  if (topProjects) parts.push(`Top projects: ${topProjects}.`);
  if (topModels) parts.push(`Top models: ${topModels}.`);

  return {
    text: parts.join(' '),
    totals: {
      exactInput: exactIn,
      exactCacheRead: exactCr,
      exactOutput: exactOut,
      exactThinking: exactThink,
      exactTotal: exactTot,
      exactCalls,
      legacyEstimatedTotal: estTot,
      combinedTotal: exactTot + estTot,
      estApiCostUsd: round2(estApiCost),
      estCacheSavingsUsd: round2(estCacheSavings),
      estCostWithoutCacheUsd: round2(estCostWithoutCache),
      exactMatchedCostUsd: round2(exactMatchedCost),
      fallbackEstimatedCostUsd: round2(fallbackEstimatedCost),
      hasFallbackPricing: fallbackEstimatedCost > 0,
      pricingUpdatedAt: PRICING_UPDATED_AT,
      topProjects: Object.entries(byProject)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([name, total]) => ({ name, total })),
    },
  };
}
