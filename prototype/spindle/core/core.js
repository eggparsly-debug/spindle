/* =====================================================================
 * Spindle — render core (host-agnostic, no DOM)
 *
 * Turns a node graph + lanes into engine jobs, applies the tempo
 * guardrails, caches results. Knows nothing about Fakewalk or JUCE:
 * the caller supplies a `ctx`:
 *   ctx.engine                      SpindleEngine instance
 *   ctx.sr                          sample rate
 *   ctx.input()                     -> {channels, sr, key}   the clip/phrase being processed
 *   ctx.source(regionId, take)      -> {channels, sr, key} | null   linked clips
 *   ctx.beatToSec(b) / secToBeat(s) positions relative to clip start (tempo-map aware)
 *   ctx.clipStartBeat               absolute beat of clip start (for grid alignment)
 *   ctx.cc(num)                     -> [[sec, 0..1], ...] recorded controller data
 *   ctx.layer                       0..1 mod-wheel snapshot value for this render
 *   ctx.onProgress(done, total)
 * ===================================================================== */
(function (root) {
  const SPECS = () => root.SpindleSpecs.specs;

  /* ---------------- graph model ---------------- */
  let uid = 1;
  const newId = p => p + (uid++).toString(36) + Math.random().toString(36).slice(2, 5);
  function defaultParam(p) { return { mode: 'const', value: p.def ?? 0, points: [], seq: [], cc: 74, mod: { on: false, target: p.max ?? 1 } }; }
  function makeNode(type, x = 0, y = 0) {
    const n = { id: newId('n'), type, x, y, params: {}, time: { mode: 'free', grid: 1, quality: 'spectral' }, seed: (Math.random() * 1e9) | 0 };
    const spec = SPECS()[type];
    if (spec) { for (const p of spec.params) n.params[p.name] = defaultParam(p); n.mode = spec.mode ?? null; }
    if (type === 'source') n.source = { regionId: null, take: 'dry' };
    return n;
  }
  function defaultGraph() {
    const i = makeNode('input', 40, 120), b = makeNode('blur blur', 250, 90), o = makeNode('output', 480, 120);
    return { nodes: [i, b, o], edges: [{ from: i.id, to: b.id, port: 0 }, { from: b.id, to: o.id, port: 0 }] };
  }

  /* ---------------- lanes -> CDP values ---------------- */
  const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
  function seqToBreaks(seq, p, ctx) {
    if (!seq.length) return null;
    const notes = [...seq].sort((a, b) => a.beat - b.beat);
    const map = n => p.pitchy ? (p.unit === 'hz' ? mtof(n.pitch) : p.unit === 'midi' ? n.pitch : n.pitch - 60)
      : p.min + (p.max - p.min) * Math.min(1, Math.max(0, (n.pitch - 48) / 24));
    const pts = []; const eps = 0.002;
    notes.forEach((n, i) => {
      const s = ctx.beatToSec(n.beat), e = ctx.beatToSec(n.beat + n.len), v = map(n);
      const next = notes[i + 1];
      if (pts.length) pts.push([Math.max(pts[pts.length - 1][0], s - eps), pts[pts.length - 1][1]]); // hold until this note
      pts.push([s, v]);
      // overlapping notes glide; otherwise hold value to the note end
      if (next && next.beat < n.beat + n.len) pts.push([ctx.beatToSec(next.beat), v]); else pts.push([e, v]);
    });
    return dedupe(pts);
  }
  const dedupe = pts => pts.filter((q, i) => i === 0 || q[0] > pts[i - 1][0] || q[1] !== pts[i - 1][1]).map((q, i, a) => i && q[0] <= a[i - 1][0] ? [a[i - 1][0] + 1e-4, q[1]] : q);
  /* ---- note lists: "C3 E3 G3", "48 52 55", "F#2 Bb3" ---- */
  function parseNotes(str) {
    const out = [];
    for (const t of String(str || '').split(/[\s,]+/).filter(Boolean)) {
      if (/^-?\d+(\.\d+)?$/.test(t)) { out.push(+t); continue; }
      const m = /^([A-Ga-g])([#b♯♭]?)(-?\d)$/.exec(t); if (!m) continue;
      const base = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }[m[1].toLowerCase()];
      out.push(base + (m[2] === '#' || m[2] === '♯' ? 1 : m[2] === 'b' || m[2] === '♭' ? -1 : 0) + (+m[3] + 1) * 12);
    }
    return out.filter(n => n >= 0 && n <= 127);
  }
  // pitch_template for pitch tune: one value per line
  function noteListFile(p, lane, ctx) {
    let ns = parseNotes(lane.value);
    if (lane.mode === 'midi' && ctx.midiNotes) { const m = ctx.midiNotes(lane.midi, lane.align) || []; if (m.length) ns = [...new Set(m.map(n => n.pitch))].sort((a, b) => a - b); }
    if (!ns.length) ns = [60];
    return { file: p.name + '.txt', text: ns.join('\n') + '\n' };
  }
  // CDP pitch-field file: #HS (these pitches) / #HF (these pitches in every octave) / #THF (pitch sets changing over time)
  function pitchFieldFile(p, lane, ctx) {
    if (lane.mode === 'midi' && ctx.midiNotes) {
      const m = (ctx.midiNotes(lane.midi, lane.align) || []).filter(n => n.beat >= 0 || n.beat + n.len > 0);
      if (m.length) {
        const times = [...new Set(m.map(n => Math.max(0, n.beat)))].sort((a, b) => a - b);
        let rows = times.map(b => { const on = m.filter(n => n.beat <= b + 1e-6 && n.beat + n.len > b + 1e-6).map(n => n.pitch); return [b, on.length ? on : null]; });
        let last = rows.find(r => r[1])[1]; rows = rows.map(([b, on]) => [b, (last = on || last)]);
        const w = Math.max(...rows.map(r => r[1].length));
        const lines = rows.map(([b, on]) => [ctx.beatToSec(b), ...Array.from({ length: w }, (_, i) => on[i % on.length])]);
        if (lines[0][0] > 0) lines.unshift([0, ...lines[0].slice(1)]); else lines[0][0] = 0;
        return { file: p.name + '.txt', text: '#THF\n' + lines.map(l => l.map((x, i) => i ? x : x.toFixed(4)).join(' ')).join('\n') + '\n' };
      }
    }
    const ns = parseNotes(lane.value);
    if (!ns.length) return p.optional ? '0' : { file: p.name + '.txt', text: '#HS\n60\n' };
    return { file: p.name + '.txt', text: (lane.octaves ? '#HF' : '#HS') + '\n' + ns.join('\n') + '\n' };
  }
  /* note events for note-driven files: a Spindle synth's notes, or typed notes placed every `step` beats */
  function eventsFor(lane, ctx) {
    if (lane.mode === 'midi' && ctx.midiNotes) { const m = ctx.midiNotes(lane.midi, lane.align) || []; if (m.length) return m.filter(n => n.beat >= -1e-6).sort((a, b) => a.beat - b.beat); }
    const step = lane.step || 1; return parseNotes(lane.value).map((pitch, i) => ({ beat: i * step, len: step, pitch, vel: 100 }));
  }
  function noteFile(p, lane, ctx) {
    const ev = eventsFor(lane, ctx), root = lane.root ?? 60, t = b => ctx.beatToSec(b).toFixed(4), f = p.name + '.txt';
    if (!ev.length) return { file: f, text: '0\n' };
    if (p.format === 'times') return { file: f, text: [...new Set(ev.map(n => t(n.beat)))].join('\n') + '\n' };
    if (p.format === 'sequence') return { file: f, text: ev.map(n => `${t(n.beat)} ${n.pitch - root} ${(n.vel / 127).toFixed(3)}`).join('\n') + '\n' };
    if (p.format === 'semilist') return { file: f, text: ev.map(n => n.pitch - root).join('\n') + '\n' };
    if (p.format === 'pitchamp') { const ps = [...new Set(ev.map(n => n.pitch))]; return { file: f, text: ps.map(x => `${x} 1`).join('\n') + '\n' }; }   // filter iterated: pitch amp
    if (p.format === 'varibank' || p.format === 'template') {   // chords over time, every line the same width
      const rows = chordRows(lane, ctx, ev), w = Math.max(...rows.map(r => r[1].length));
      const line = ([sec, on]) => [sec.toFixed(4), ...Array.from({ length: w }, (_, i) => p.format === 'varibank' ? `${on[i % on.length]} ${i < on.length ? 1 : 0}` : on[i % on.length])].join(' ');
      const L = rows.map(line); if (rows.length === 1) L.push(line([600, rows[0][1]]));   // varibank and tunevary want at least two times
      return { file: f, text: L.join('\n') + '\n' };
    }
    if (p.format === 'oscdata') { const ps = [...new Set(ev.map(n => n.pitch))]; return { file: f, text: ps.map(x => `${x} ${(0.8 / Math.sqrt(ps.length)).toFixed(3)}`).join('\n') + '\n' }; }
    return { file: f, text: ev.map(n => n.pitch).join('\n') + '\n' };
  }
  // the notes sounding at each change: [[sec, [pitches]]], typed notes = one chord held from 0
  function chordRows(lane, ctx, ev) {
    if (!(lane.mode === 'midi' && ev.length)) return [[0, ev.length ? [...new Set(ev.map(n => n.pitch))] : [60]]];
    const times = [...new Set(ev.map(n => Math.max(0, n.beat)))].sort((a, b) => a - b);
    let last = null; const rows = times.map(b => { const on = ev.filter(n => n.beat <= b + 1e-6 && n.beat + n.len > b + 1e-6).map(n => n.pitch); last = on.length ? on : last || [ev[0].pitch]; return [ctx.beatToSec(b), last]; });
    rows[0][0] = 0; return rows;
  }
  /* data files Spindle writes from a node's own settings (P = resolved params: beats already turned into seconds) */
  const GEN = {
    taps(P, ctx) {   // tapdelay: "time amp pan", spaced in beats, alternating sides
      const n = Math.max(1, Math.round(P.tapcount ?? 6)), out = [];
      for (let k = 1; k <= n; k++) out.push(`${(k * (P.spacing ?? 0.375)).toFixed(4)} ${Math.pow(P.decay ?? 0.7, k - 1).toFixed(4)} ${((k % 2 ? -1 : 1) * (P.spread ?? 0.8)).toFixed(3)}`);
      return out.join('\n') + '\n';
    },
    repeats(P, ctx) {   // repeater: "start end count delay" at every Nth hit
      const a = ctx.inputs && ctx.inputs[0], L = a ? a.channels[0].length / a.sr : 4, seg = P.seglen ?? 0.125, gap = P.gap ?? 0.125;   // pos params arrive already in seconds
      let hits = a ? onsets(a).map(s => s / a.sr) : [0]; if (!hits.length) hits = [0];
      const every = Math.max(1, Math.round(P.every ?? 2)), rows = [];
      hits.forEach((h, i) => { if (i % every) return; const s = Math.max(0.01, h), e = Math.min(L - 0.01, s + seg); if (e - s > 0.02 && (!rows.length || s >= rows[rows.length - 1][1])) rows.push([s, e]); });
      if (!rows.length) rows.push([0.01, Math.min(L - 0.01, 0.01 + seg)]);
      return rows.map(([s, e]) => `${s.toFixed(4)} ${e.toFixed(4)} ${Math.round(P.count ?? 3)} ${gap.toFixed(4)}`).join('\n') + '\n';
    },
  };
  /* CDP texture notedata: line 1 = the source sound's pitch; then #N blocks of "time instr pitch amp dur" */
  function textureData(p, lane, ctx, mode, srcpitch) {
    const ev = eventsFor(lane, ctx), t = b => ctx.beatToSec(b).toFixed(4), block = list => `#${list.length}\n` + list.join('\n');
    const field = [...new Set(ev.map(n => n.pitch))].sort((a, b) => a - b).map(x => `0 1 ${x} 0 0`);
    const line = ev.map(n => `${t(n.beat)} 1 ${n.pitch} ${n.vel} ${(ctx.beatToSec(n.beat + n.len) - ctx.beatToSec(n.beat)).toFixed(4)}`);
    const parts = [String(srcpitch)];
    if (p.kind === 'field') { if (mode !== 5) parts.push(block(field.length ? field : ['0 1 60 0 0'])); }
    else if (p.kind === 'timed') { parts.push(block(line)); if (mode !== 5) parts.push(block(field)); }
    else if (p.kind === 'motif') { if (mode !== 5) parts.push(block(field)); parts.push(block(line)); }
    else if (p.kind === 'decor') { parts.push(block(line)); if (mode !== 5) parts.push(block(field)); }
    return { file: 'notedata.txt', text: parts.join('\n') + '\n' };
  }
  /* heads/tails marks for distmore: alternating head/tail times from detected transients or the beat grid */
  function markList(p, lane, ctx) {
    let times;
    const a = ctx.inputs && ctx.inputs[0];
    if ((lane.value || 'onsets') === 'onsets' && a) times = onsets(a).map(s => s / a.sr);
    else { const g = lane.grid || 1, L = a ? a.channels[0].length / a.sr : ctx.beatToSec(16); times = []; for (let b = 0; ctx.beatToSec(b) < L; b += p.single ? g : g / 2) times.push(ctx.beatToSec(b)); }
    const L = a ? a.channels[0].length / a.sr : Infinity;
    times = times.filter(x => x < L - 0.2).filter((x, i, T) => i === 0 || x - T[i - 1] > 0.2);   // at least 2 splices per segment, none crammed at the end
    if (p.single) { times = times.filter(x => x >= 0.02); return { file: p.name + '.txt', text: (times.length ? times : [Math.min(0.5, L / 2)]).map(x => x.toFixed(4)).join('\n') + '\n' }; }   // plain cut points
    const marks = []; times.forEach((x, i) => { const next = times[i + 1] ?? (a ? a.channels[0].length / a.sr : x + 1); marks.push(x, x + Math.min(0.1, (next - x) / 2)); });   // head = the attack, tail = what follows
    return { file: 'marks.txt', text: [...new Set(marks.map(x => x.toFixed(4)))].join('\n') + '\n' };
  }
  /* pitch-to-MIDI: CDP pitch track ([[sec, hz]]) -> notes in beats.
     median-smooth, cut where the rounded pitch changes and holds, drop blips, velocity from loudness */
  function pitchToNotes(track, audio, secToBeat, { minSec = 0.09, smooth = 5, bend = 0.6 } = {}) {
    const pts = track.map(([t, hz]) => [t, hz > 0 ? 69 + 12 * Math.log2(hz / 440) : null]);
    const sm = pts.map(([t], i) => { const w = pts.slice(Math.max(0, i - (smooth >> 1)), i + (smooth >> 1) + 1).map(x => x[1]).filter(x => x != null).sort((a, b) => a - b);
      return [t, pts[i][1] == null || !w.length ? null : w[w.length >> 1]]; });
    const raw = []; let cur = null;
    const close = t => { if (cur) { cur.end = t; raw.push(cur); cur = null; } };
    for (let i = 0; i < sm.length; i++) { const [t, m] = sm[i];
      if (m == null) { close(t); continue; }
      if (cur && Math.abs(m - cur.pitch) < bend) { cur.sum += m; cur.k++; continue; }      // still the same note (a little vibrato allowed)
      close(t); cur = { start: t, pitch: Math.round(m), sum: m, k: 1 }; }
    close(sm.length ? sm[sm.length - 1][0] : 0);
    const merged = [];
    for (const n of raw.filter(n => n.end - n.start >= minSec)) { const l = merged[merged.length - 1];
      if (l && l.pitch === n.pitch && n.start - l.end < 0.05) l.end = n.end; else merged.push({ ...n }); }
    const c = audio && audio.channels[0], rms = (a, b) => { if (!c) return 0.5; let s = 0, k = 0; for (let i = Math.floor(a * audio.sr); i < Math.min(c.length, b * audio.sr); i += 4) { s += c[i] * c[i]; k++; } return k ? Math.sqrt(s / k) : 0; };
    const loud = merged.map(n => rms(n.start, n.end)), top = Math.max(1e-6, ...loud);
    return merged.map((n, i) => { const b0 = secToBeat(n.start); return { beat: +b0.toFixed(4), len: +Math.max(0.0625, secToBeat(n.end) - b0).toFixed(4), pitch: Math.max(0, Math.min(127, n.pitch)), vel: Math.round(40 + 87 * Math.sqrt(loud[i] / top)) }; });
  }
  const CONV = new Set(['pos', 'beatms', 'permin', 'hzbeats']);   // entered in beats, sent to CDP in its own units
  function resolveParam(p, lane, ctx) {
    if (p.unit === 'notefile') return noteFile(p, lane, ctx);
    if (p.unit === 'numlist') { const ns = String(lane.value ?? p.def).split(/[\s,]+/).filter(x => x && isFinite(+x)); return { file: p.name + '.txt', text: (ns.length ? ns : ['1']).join('\n') + '\n' }; }
    if (p.unit === 'marklist') return markList(p, lane, ctx);
    if (p.unit === 'text') return String(lane.value ?? p.def);
    if (p.unit === 'texdata') return null;   // assembled in buildJob, once the source pitch is known
    if (p.unit === 'pitchlist') return noteListFile(p, lane, ctx);
    if (p.unit === 'pfield') return pitchFieldFile(p, lane, ctx);
    if (p.unit === 'literal') return String(lane.value ?? p.def);
    if (p.unit === 'gen') return null;   // written in buildJob from the node's other params
    if (p.unit === 'peakrel') { const a = ctx.inputs && ctx.inputs[0]; let pk = 0; if (a) for (const c of a.channels) for (let i = 0; i < c.length; i += 2) pk = Math.max(pk, Math.abs(c[i])); return +((pk || 1) * (lane.value ?? p.def) * 0.999).toFixed(6); }
    if (p.unit === 'indur') { const a = ctx.inputs && ctx.inputs[0]; return a ? +(a.channels[0].length / a.sr).toFixed(4) : 4; }
    let v;
    const conv = x => p.unit === 'pos' ? ctx.beatToSec(x) : p.unit === 'beatms' ? ctx.beatToSec(x) * 1000
      : p.unit === 'permin' ? 60 / Math.max(1e-4, ctx.beatToSec(x)) : p.unit === 'hzbeats' ? 1 / Math.max(1e-4, ctx.beatToSec(x)) : x;     // positions and rates entered in beats
    if (!p.brk || lane.mode === 'const') v = conv(lane.mode === 'env' && lane.points.length ? lane.points[0][1] : lane.value);
    else if (lane.mode === 'env') v = lane.points.length ? lane.points.map(([b, x]) => [ctx.beatToSec(b), conv(x)]) : conv(lane.value);
    else if (lane.mode === 'seq') v = seqToBreaks(lane.seq, p, ctx) ?? lane.value;
    else if (lane.mode === 'midi') { const ns = ctx.midiNotes ? ctx.midiNotes(lane.midi, lane.align) : null; v = (ns && ns.length ? seqToBreaks(ns, p, ctx) : null) ?? lane.value; }
    else if (lane.mode === 'cc') { const c = ctx.cc ? ctx.cc(lane.cc) : null; v = c && c.length ? c.map(([t, x]) => [t, p.min + (p.max - p.min) * x]) : lane.value; }
    if (Array.isArray(v) && (lane.mode === 'seq' || lane.mode === 'midi' || lane.mode === 'cc') && CONV.has(p.unit)) v = v.map(([t, x]) => [t, conv(Math.min(p.max, Math.max(p.min, x)))]);
    if (lane.mod && lane.mod.on && ctx.layer != null) {           // mod-wheel snapshot layer
      const L = ctx.layer, tgt = conv(lane.mod.target);
      v = Array.isArray(v) ? v.map(([t, x]) => [t, x + (tgt - x) * L]) : v + (tgt - v) * L;
    }
    if (p.unit === 'int') v = Array.isArray(v) ? v.map(([t, x]) => [t, Math.round(x)]) : Math.round(v);
    if (p.unit === 'bool') v = +lane.value ? 1 : 0;
    if (p.odd) { const odd = x => { const r = Math.round(x); return r % 2 ? r : r + 1; }; v = Array.isArray(v) ? v.map(([t, x]) => [t, odd(x)]) : odd(v); }
    if (Array.isArray(v)) v = brkClean(v, p);
    if (p.underPeak && typeof v === 'number' && ctx.inputs && ctx.inputs[0]) {   // CDP refuses a gain that would clip: keep it just under
      let pk = 0; for (const c of ctx.inputs[0].channels) for (let i = 0; i < c.length; i += 2) pk = Math.max(pk, Math.abs(c[i]));
      if (pk > 0) v = Math.max(1, Math.min(v, 0.95 / pk));
    }
    return v;
  }
  /* CDP breakpoint files: times from 0, strictly increasing, values inside the param's range */
  function brkClean(pts, p) {
    const free = CONV.has(p.unit), lo = free ? -Infinity : p.min ?? -Infinity, hi = free ? Infinity : p.max ?? Infinity, out = [];
    for (const [t, x] of pts) { const tt = Math.max(0, t), xx = Math.min(hi, Math.max(lo, x)); if (out.length && tt <= out[out.length - 1][0]) { if (tt === out[out.length - 1][0]) out[out.length - 1][1] = xx; else out.push([out[out.length - 1][0] + 1e-4, xx]); } else out.push([tt, xx]); }
    if (!out.length) return p.def; if (out[0][0] > 0) out.unshift([0, out[0][1]]);
    return out.length === 1 ? out[0][1] : out;
  }
  function buildJob(node, inputs, ctx) {
    const spec = SPECS()[node.type], params = {}, mode = node.mode ?? spec.mode ?? null;
    const rctx = { ...ctx, inputs };
    for (const p of root.SpindleSpecs.paramsFor(spec, mode)) {
      let v = resolveParam(p, node.params[p.name] || defaultParam(p), rctx);
      const lo = p.minByMode && p.minByMode[mode]; if (lo != null) v = Array.isArray(v) ? v.map(([t, x]) => [t, Math.max(lo, x)]) : Math.max(lo, v);   // CDP range that depends on the mode
      params[p.name] = v;
    }
    for (const p of root.SpindleSpecs.paramsFor(spec, mode)) if (p.unit === 'gen') params[p.name] = { file: p.name + '.txt', text: GEN[p.gen](params, rctx) };
    for (const p of root.SpindleSpecs.paramsFor(spec, mode)) if (p.unit === 'texdata') params[p.name] = textureData(p, node.params[p.name] || defaultParam(p), rctx, mode, params.srcpitch ?? 60);
    return { key: node.type, program: spec.program || node.type, mode, params, inputs, seed: node.seed };
  }

  /* ---------------- audio utilities ---------------- */
  const len = a => a.channels[0].length;
  function sliceAudio(a, s, e) { return { sr: a.sr, channels: a.channels.map(c => c.slice(s, e)) }; }
  function shiftParams(params, offSec) {   // re-time breakpoints for a slice that starts offSec into the input
    const o = {};
    for (const k in params) {
      const v = params[k]; if (!Array.isArray(v)) { o[k] = v; continue; }
      const at = t => { if (t <= v[0][0]) return v[0][1]; for (let i = 1; i < v.length; i++) if (t <= v[i][0]) { const [t0, a] = v[i - 1], [t1, b] = v[i]; return a + (b - a) * (t - t0) / ((t1 - t0) || 1); } return v[v.length - 1][1]; };
      const pts = [[0, at(offSec)], ...v.filter(([t]) => t > offSec).map(([t, x]) => [t - offSec, x])];
      o[k] = pts.length === 1 ? pts[0][1] : pts;
    }
    return o;
  }
  function trimPad(a, n) { return { sr: a.sr, channels: a.channels.map(c => { if (c.length === n) return c; const o = new Float32Array(n); o.set(c.subarray(0, Math.min(n, c.length))); return o; }) }; }
  function deClick(a, ms = 2) {
    const k = Math.min(Math.floor(a.sr * ms / 1000), len(a) >> 1);
    for (const c of a.channels) for (let i = 0; i < k; i++) { const g = i / k; c[i] *= g; c[c.length - 1 - i] *= g; }
    return a;
  }
  function concat(parts, total) {
    const nch = Math.max(...parts.map(p => p.audio.channels.length));
    const out = Array.from({ length: nch }, () => new Float32Array(total));
    for (const { at, audio } of parts) audio.channels.forEach((c, k) => out[k].set(c.subarray(0, Math.max(0, Math.min(c.length, total - at))), at));
    if (nch > 1) parts.forEach(({ at, audio }) => { if (audio.channels.length === 1) out.slice(1).forEach(o => o.set(audio.channels[0].subarray(0, Math.max(0, total - at)), at)); });
    return { sr: parts[0].audio.sr, channels: out };
  }
  function mixMono(a) { const m = new Float32Array(len(a)); for (const c of a.channels) for (let i = 0; i < m.length; i++) m[i] += c[i] / a.channels.length; return m; }

  /* onset detection for Beat-lock: spectral-flux with adaptive threshold */
  function onsets(a, minGapSec = 0.06) {
    const x = mixMono(a), N = 1024, H = 256, sr = a.sr, nat = root.SpindleNative && root.SpindleNative.onsetFlux;
    const an = nat ? root.SpindleNative.onsetFlux(x) : SpindleCDPJSModule().pvAnal(x, sr, N);   // the VST computes the flux in C++
    const flux = nat ? an.flux : an.frames.map((f, i) => { if (!i) return 0; const p = an.frames[i - 1]; let s = 0; for (let v = 0; v < f.length; v += 2) { const d = f[v] - p[v]; if (d > 0) s += d; } return s; });
    const out = [0]; const W = 8; let last = 0;
    const fmax = Math.max(...flux), floor = fmax * 0.12;
    for (let i = 1; i < flux.length - 1; i++) {
      let m = 0; for (let j = Math.max(0, i - W); j < Math.min(flux.length, i + W); j++) m += flux[j]; m /= 2 * W;
      const t = i * an.D;
      if (flux[i] > Math.max(m * 1.6, floor) && flux[i] >= flux[i - 1] && flux[i] >= flux[i + 1] && (t - last) / sr > minGapSec) { out.push(t); last = t; }
    }
    return out.filter(t => t < x.length);
  }

  /* ---------------- the tempo guardrails ---------------- */
  async function fitTo(audio, target, quality, ctx) {
    const n = len(audio);
    if (!target || Math.abs(n - target) / target < 0.004) return trimPad(audio, target);
    let out;
    if (quality === 'tape') out = await ctx.engine.run({ key: 'modify speed', program: 'modify speed', mode: 2, inputs: [audio], params: { transpos: 12 * Math.log2(n / target) } });
    else out = await ctx.engine.run({ key: 'stretch time', program: 'stretch time', mode: 1, inputs: [audio], params: { timestretch: target / n } });
    return trimPad(out, target);
  }
  function gridCuts(n, ctx, grid) {
    const sr = ctx.sr, cuts = [0], startB = ctx.clipStartBeat || 0;
    let b = Math.ceil((startB + 1e-6) / grid) * grid - startB;
    for (; ; b += grid) { const s = Math.round(ctx.beatToSec(b) * sr); if (s >= n) break; if (s > cuts[cuts.length - 1] + sr * 0.01) cuts.push(s); }
    return cuts;
  }
  async function runTimed(node, ins, ctx) {
    const spec = SPECS()[node.type], tm = node.time || { mode: 'free' };
    const inN = len(ins[0]);
    if (tm.mode === 'free' || !spec.ports) return ctx.engine.run(buildJob(node, ins, ctx));
    if (tm.mode === 'fit' || tm.mode === 'snap') {
      const out = await ctx.engine.run(buildJob(node, ins, ctx));
      let target = inN;
      if (tm.mode === 'snap') { const outBeats = ctx.secToBeat(len(out) / ctx.sr); const g = tm.grid || 1;
        target = Math.round(ctx.beatToSec(Math.max(g, Math.round(outBeats / g) * g)) * ctx.sr); }
      return fitTo(out, target, tm.quality, ctx);
    }
    // per-slice (grid) or beat-lock (transients): process each segment, fit it back into its own slot
    const cuts = tm.mode === 'beatlock' ? onsets(ins[0]) : gridCuts(inN, ctx, tm.grid || 1);
    const parts = [], full = buildJob(node, ins, ctx);
    for (let i = 0; i < cuts.length; i++) {
      const s = cuts[i], e = cuts[i + 1] ?? inN; if (e - s < 64) continue;
      const segIns = ins.map(a => sliceAudio(a, s, Math.min(e, len(a))));
      const job = { ...full, inputs: segIns, params: shiftParams(full.params, s / ctx.sr), seed: full.seed + i };
      const out = await ctx.engine.run(job);
      parts.push({ at: s, audio: deClick(await fitTo(out, e - s, tm.quality, ctx)) });
    }
    return parts.length ? concat(parts, inN) : ctx.engine.run(full);
  }

  /* ---------------- graph evaluation with caching ---------------- */
  function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
  class Renderer {
    constructor() { this.cache = new Map(); }
    async render(graph, ctx) {
      const byId = new Map(graph.nodes.map(n => [n.id, n]));
      const out = graph.nodes.find(n => n.type === 'output'); if (!out) throw new Error('no Output node');
      const memo = new Map(), order = [];
      // count work for progress
      const seen = new Set(); const visit = id => { if (seen.has(id)) return; seen.add(id); graph.edges.filter(e => e.to === id).forEach(e => visit(e.from)); order.push(id); };
      visit(out.id);
      const total = order.filter(id => SPECS()[byId.get(id)?.type]).length; let done = 0;
      const evalNode = async id => {
        if (memo.has(id)) return memo.get(id);
        const node = byId.get(id); let res;
        const ports = graph.edges.filter(e => e.to === id).sort((a, b) => a.port - b.port);
        if (node.type === 'input') res = ctx.input();
        else if (node.type === 'source') res = node.source.regionId ? ctx.source(node.source.regionId, node.source.take) : null;
        else if (node.type === 'output') res = ports.length ? await evalNode(ports[0].from) : null;
        else {
          const spec = SPECS()[node.type];
          const ins = [];
          for (let p = 0; p < spec.ports; p++) { const e = ports.find(x => x.port === p); ins.push(e ? await evalNode(e.from) : null); }
          if (ins.some(x => !x)) throw new Error(`${spec.label}: input ${ins.findIndex(x => !x) + 1} is not connected`);
          const job = buildJob(node, ins.map(({ channels, sr }) => ({ channels, sr })), ctx);
          const key = hash(JSON.stringify([node.type, job.mode, job.params, job.seed, node.time, ins.map(i => i.key)]));
          if (this.cache.has(key)) res = this.cache.get(key);
          else {
            const a = await runTimed(node, ins.map(({ channels, sr }) => ({ channels, sr })), ctx);
            res = { ...a, key }; this.cache.set(key, res);
            if (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value);
          }
          ctx.onProgress && ctx.onProgress(++done, total);
        }
        memo.set(id, res); return res;
      };
      const r = await evalNode(out.id);
      if (!r) throw new Error('Output is not connected');
      return r;
    }
  }

  /* mono/stereo cleanup + peak safety for playback */
  function finalise(a, nch = 2) {
    if (root.SpindleNative && root.SpindleNative.finalise) { const r = root.SpindleNative.finalise(a.channels, nch); return { sr: a.sr, channels: r.channels, peak: r.peak }; }
    const chs = []; for (let k = 0; k < nch; k++) chs.push(Float32Array.from(a.channels[Math.min(k, a.channels.length - 1)]));
    let pk = 0; for (const c of chs) for (let i = 0; i < c.length; i++) pk = Math.max(pk, Math.abs(c[i]));
    if (pk > 0.99) for (const c of chs) for (let i = 0; i < c.length; i++) c[i] *= 0.99 / pk;
    return { sr: a.sr, channels: chs, peak: pk };
  }

  root.SpindleCore = { parseNotes, makeNode, defaultGraph, defaultParam, buildJob, Renderer, finalise, onsets, seqToBreaks, resolveParam, mtof, pitchToNotes };
})(typeof window !== 'undefined' ? window : globalThis);
