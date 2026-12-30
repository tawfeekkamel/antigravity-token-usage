import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';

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

function extractUsageFromGenMeta(buf) {
  const top = parseProtoShallow(buf);
  if (!top) return null;
  const f1 = top.find((x) => x.f === 1 && x.w === 2);
  if (!f1) return null;
  const inner = parseProtoShallow(f1.buf);
  if (!inner) return null;
  const f4 = inner.find((x) => x.f === 4 && x.w === 2);
  if (!f4) return null;
  const u = parseProtoShallow(f4.buf);
  if (!u) return null;
  const getVar = (num) => u.find((p) => p.f === num && p.w === 0)?.v || 0;
  const getStr = (num) => u.find((p) => p.f === num && p.w === 2)?.buf.toString('utf8') || '';
  const f2 = top.find((x) => x.f === 2 && x.w === 2);
  const stepIndices = f2 ? readPackedVarints(f2.buf) : [];
  return {
    modelId: getVar(1),
    input: getVar(2),
    output: getVar(3),
    cacheRead: getVar(5),
    thinking: getVar(9),
    responseOut: getVar(10),
    respId: getStr(11) || getStr(7),
    stepIndices,
  };
}

function extractStepTimestamp(buf) {
  const top = parseProtoShallow(buf);
  if (!top) return null;
  const f1 = top.find((x) => x.f === 1 && x.w === 2);
  if (!f1) return null;
  const ts = parseProtoShallow(f1.buf);
  if (!ts) return null;
  const sec = ts.find((x) => x.f === 1 && x.w === 0);
  if (!sec || sec.v < 1577836800 || sec.v > 2100000000) return null;
  return new Date(sec.v * 1000).toISOString();
}

function readTranscriptSteps(tPath) {
  let hasUserInput = false;
  let preview = '';
  const steps = [];
  if (!fs.existsSync(tPath)) return { hasUserInput, preview, steps };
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
        model: o.model || 'unknown',
        day: o.created_at ? String(o.created_at).slice(0, 10) : '',
      });
    }
  }
  return { hasUserInput, preview, steps };
}

export function scanTokenUsage() {
  const roots = [
    { name: 'antigravity', dir: path.join(os.homedir(), '.gemini', 'antigravity') },
    { name: 'antigravity-cli', dir: path.join(os.homedir(), '.gemini', 'antigravity-cli') },
  ];

  // 1. Read conversation_summaries.db (titles, parent IDs, step counts, legacy .pb metadata)
  const summaries = {};
  for (const root of roots) {
    const sumPath = path.join(root.dir, 'conversation_summaries.db');
    if (!fs.existsSync(sumPath)) continue;
    try {
      const db = new DatabaseSync(sumPath, { readOnly: true });
      const rows = db
        .prepare(
          'SELECT conversation_id, title, preview, step_count, last_modified_time, parent_conversation_id FROM conversation_summaries'
        )
        .all();
      for (const r of rows) {
        const lm = String(r.last_modified_time || '');
        summaries[r.conversation_id] = {
          title: String(r.title || r.preview || '').trim(),
          stepCount: Number(r.step_count || 0),
          lastMod: lm.startsWith('0001') ? '' : lm.slice(0, 10),
          parentId: r.parent_conversation_id || '',
          root: root.name,
        };
      }
      db.close();
    } catch {
      // Ignore unreadable summary DB
    }
  }

  // 2. Collect all .db files oldest-first so deduplicating forked respIds credits the original session
  const allDbFiles = [];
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
      let mtime = 0;
      try {
        mtime = fs.statSync(full).mtimeMs;
      } catch {
        continue;
      }
      allDbFiles.push({ id: f.slice(0, -3), full, root, mtime });
    }
  }
  allDbFiles.sort((a, b) => a.mtime - b.mtime);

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
    const { id, full, root } = item;
    const tPath = path.join(root.dir, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
    const tr = readTranscriptSteps(tPath);
    let hasUserInput = tr.hasUserInput;

    let db;
    try {
      db = new DatabaseSync(full, { readOnly: true });
    } catch {
      continue;
    }

    const stepTsMap = {};
    let dbLastDay = '';
    let genRows = [];
    try {
      for (const sr of db.prepare('SELECT idx, step_type, metadata FROM steps WHERE metadata IS NOT NULL').all()) {
        if (sr.step_type === 14) hasUserInput = true;
        const ts = extractStepTimestamp(Buffer.from(sr.metadata));
        if (ts) {
          const day = ts.slice(0, 10);
          stepTsMap[sr.idx] = day;
          if (!dbLastDay || day > dbLastDay) dbLastDay = day;
        }
      }
      genRows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx').all();
    } catch {
      genRows = [];
    } finally {
      try {
        db.close();
      } catch {}
    }

    const fallbackDay = dbLastDay || summaries[id]?.lastMod || new Date(item.mtime).toISOString().slice(0, 10);
    const calls = [];

    for (let gi = 0; gi < genRows.length; gi++) {
      const u = extractUsageFromGenMeta(Buffer.from(genRows[gi].data));
      if (!u || (!u.input && !u.output && !u.cacheRead)) continue;
      totalRawCalls++;

      const tm = tr.steps[gi];
      if (tm && tm.model && tm.model !== 'unknown' && tm.input === u.input && tm.output === u.output) {
        enumToName[u.modelId] = tm.model;
      }

      if (u.respId && seenRespIds.has(u.respId)) {
        dedupedCalls++;
        continue;
      }
      if (u.respId) seenRespIds.add(u.respId);

      let day = '';
      for (const si of u.stepIndices) {
        if (stepTsMap[si]) {
          day = stepTsMap[si];
          break;
        }
      }
      if (!day && tm?.day) day = tm.day;
      if (!day) day = fallbackDay;

      calls.push({ ...u, day });
    }

    if (calls.length === 0) continue;

    parsedExactIds.add(id);
    const sum = summaries[id];
    const isSub = sum?.parentId ? 1 : hasUserInput ? 0 : 1;
    const title = (sum?.title || tr.preview || (isSub ? '(Subagent session)' : '(Untitled chat)')).slice(0, 90);

    if (sum && sum.stepCount > 0 && !isSub) {
      calibSteps += sum.stepCount;
      for (const c of calls) {
        calibIn += c.input;
        calibCr += c.cacheRead;
        calibOut += c.output;
        calibThink += c.thinking;
        calibCalls++;
      }
    }

    dbEntries.push({ id, title, isSub, calls });
  }

  // 3. Fallback: scan transcript.jsonl for any brain/<id> not already parsed from .db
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
      const tr = readTranscriptSteps(tPath);
      if (tr.steps.length === 0) continue;
      parsedExactIds.add(id);
      const sum = summaries[id];
      const isSub = sum?.parentId ? 1 : tr.hasUserInput ? 0 : 1;
      const title = (sum?.title || tr.preview || (isSub ? '(Subagent session)' : '(Untitled chat)')).slice(0, 90);
      fallbackEntries.push({ id, title, isSub, steps: tr.steps });
    }
  }

  // 4. Aggregate buckets and conversations
  // Bucket tuple: [0:day, 1:model, 2:sub, 3:in, 4:cr, 5:out, 6:think, 7:steps, 8:isEst]
  // Conv tuple:   [0:id, 1:title, 2:sub, 3:first, 4:last, 5:steps, 6:in, 7:cr, 8:out, 9:think, 10:models, 11:isEst, 12?:uiSteps]
  const buckets = {};
  const convs = [];
  const resolveModel = (id) => enumToName[id] || (id ? `model-id-${id}` : 'unknown');

  const addEntry = (id, title, isSub, calls, isEst, uiSteps) => {
    let cIn = 0;
    let cCr = 0;
    let cOut = 0;
    let cThink = 0;
    let first = '';
    let last = '';
    const mMap = {};

    for (const c of calls) {
      const mName = c.modelName;
      cIn += c.input;
      cCr += c.cacheRead;
      cOut += c.output;
      cThink += c.thinking || 0;
      if (c.day) {
        if (!first || c.day < first) first = c.day;
        if (!last || c.day > last) last = c.day;
      }
      mMap[mName] = (mMap[mName] || 0) + (c.input + c.cacheRead + c.output);
      const bk = `${c.day || 'unknown'}|${mName}|${isSub}|${isEst}`;
      if (!buckets[bk]) buckets[bk] = [c.day || 'unknown', mName, isSub, 0, 0, 0, 0, 0, isEst];
      buckets[bk][3] += c.input;
      buckets[bk][4] += c.cacheRead;
      buckets[bk][5] += c.output;
      buckets[bk][6] += c.thinking || 0;
      buckets[bk][7] += c.callCount || 1;
    }

    const topModels = Object.entries(mMap)
      .sort((a, b) => b[1] - a[1])
      .map((x) => x[0]);
    const totalCalls = calls.reduce((acc, c) => acc + (c.callCount || 1), 0);
    const row = [id, title, isSub, first, last, totalCalls, cIn, cCr, cOut, cThink, topModels, isEst];
    if (uiSteps !== undefined) row.push(uiSteps);
    convs.push(row);
  };

  for (const e of dbEntries) {
    addEntry(
      e.id,
      e.title,
      e.isSub,
      e.calls.map((c) => ({ ...c, modelName: resolveModel(c.modelId) })),
      0
    );
  }

  for (const e of fallbackEntries) {
    addEntry(
      e.id,
      e.title,
      e.isSub,
      e.steps.map((s) => ({ ...s, modelName: s.model || 'unknown' })),
      0
    );
  }

  // 5. Add legacy .pb-only chats from conversation_summaries.db using calibrated rates
  const rateIn = calibSteps > 0 ? calibIn / calibSteps : 3500;
  const rateCr = calibSteps > 0 ? calibCr / calibSteps : 31000;
  const rateOut = calibSteps > 0 ? calibOut / calibSteps : 320;
  const rateThink = calibSteps > 0 ? calibThink / calibSteps : 130;
  const rateCalls = calibSteps > 0 ? calibCalls / calibSteps : 0.35;

  const dbIdSet = new Set(allDbFiles.map((x) => x.id));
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
      if (dbIdSet.has(id) || parsedExactIds.has(id)) continue;
      const sum = summaries[id];
      const uiSteps = sum?.stepCount || 0;
      if (uiSteps <= 0) continue;
      let day = sum?.lastMod || '';
      if (!day) {
        try {
          day = fs.statSync(path.join(convDir, f)).mtime.toISOString().slice(0, 10);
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
      const isSub = sum?.parentId ? 1 : 0;
      const title = (sum?.title || '(Legacy .pb chat)').slice(0, 90);
      addEntry(
        id,
        title,
        isSub,
        [{ day, modelName: 'legacy-pb-estimated', input: estIn, cacheRead: estCr, output: estOut, thinking: estThink, callCount: estCalls }],
        1,
        uiSteps
      );
    }
  }

  convs.sort((a, b) => b[6] + b[7] + b[8] - (a[6] + a[7] + a[8]));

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
      calibTokensPerUiStep: Math.round(rateIn + rateCr + rateOut),
    },
    buckets: Object.values(buckets).sort((a, b) => a[0].localeCompare(b[0])),
    convs,
  };
}

export function summarizeUsage(data, opts = {}) {
  const { days, month, model, includeLegacy = true, sessionType = 'all' } = opts;
  const allDays = [...new Set(data.buckets.map((b) => b[0]).filter((d) => d && d !== 'unknown'))].sort();
  const maxDay = allDays[allDays.length - 1] || new Date().toISOString().slice(0, 10);
  let cutoffDay = null;
  if (days && Number(days) > 0) {
    const dt = new Date(maxDay + 'T00:00:00Z');
    dt.setUTCDate(dt.getUTCDate() - (Number(days) - 1));
    cutoffDay = dt.toISOString().slice(0, 10);
  }

  let exactIn = 0, exactCr = 0, exactOut = 0, exactThink = 0, exactCalls = 0;
  let estTot = 0, estCalls = 0;
  const byModel = {};

  for (const b of data.buckets) {
    const [day, m, sub, inp, cr, out, think, steps, isEst] = b;
    if (!includeLegacy && isEst === 1) continue;
    if (sessionType === 'main' && sub === 1) continue;
    if (sessionType === 'sub' && sub === 0) continue;
    if (model && model !== 'all' && m !== model) continue;
    if (cutoffDay && (!day || day === 'unknown' || day < cutoffDay)) continue;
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
    byModel[m] = (byModel[m] || 0) + (inp + cr + out);
  }

  const exactTot = exactIn + exactCr + exactOut;
  const fmtM = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : `${(n / 1e3).toFixed(1)}K`);
  const hitRate = exactIn + exactCr > 0 ? ((exactCr / (exactIn + exactCr)) * 100).toFixed(1) : '0.0';
  const topModels = Object.entries(byModel)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([m, t]) => `${m}: ${fmtM(t)}`)
    .join(', ');

  const parts = [
    `Exact (.db/transcript): ${fmtM(exactTot)} tokens across ${exactCalls.toLocaleString('en-US')} model calls (Uncached In: ${fmtM(exactIn)}, Cache Read: ${fmtM(exactCr)} [${hitRate}% hit], Output: ${fmtM(exactOut)} incl. ${fmtM(exactThink)} thinking).`,
  ];
  if (includeLegacy && estTot > 0) {
    parts.push(`Legacy encrypted .pb estimates: ~${fmtM(estTot)} tokens (~${estCalls.toLocaleString('en-US')} est. calls). Combined: ~${fmtM(exactTot + estTot)} tokens.`);
  }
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
    },
  };
}
