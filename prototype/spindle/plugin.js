/* =====================================================================
 * Spindle — plugin processing (talks to the host only via HOST_API)
 *
 * Two kinds, as in the real plugin:
 *   'regionfx'   ARA Region FX: renders its clip through the node graph.
 *   'instrument' VSTi: MIDI in. Mode "bank" pre-renders a playable note
 *                bank (with mod-wheel snapshot layers); mode "phrase"
 *                captures a MIDI pass and renders the whole phrase.
 * Both share one DocController per project, which is how instances see
 * each other's clips (linked sources for morphing).
 * ===================================================================== */
(function (root) {
  const Core = root.SpindleCore, SPECS = root.SpindleSpecs.specs;
  let ENGINE = null; const engine = () => ENGINE || (ENGINE = root.SpindleEngine.create({ prefer: 'wasm' }));
  const localCDP = () => root.__spCDP || (root.__spCDP = SpindleCDPJSModule());
  const clone = o => JSON.parse(JSON.stringify(o));
  const NOTE = n => ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][n % 12] + (Math.floor(n / 12) - 1);

  /* ---------------- shared document controller ---------------- */
  /* Everything that can be linked lives here: clips with Spindle on them (ARA regions) and
   Spindle synths (their phrase audio, dry or processed, and their captured notes). */
  const isSynthId = id => typeof id === 'string' && id.startsWith('syn-');
  class DocController {
    constructor(api) { this.api = api; this.insts = new Set(); this.dryCache = new Map(); api.on(ev => this.onHost(ev)); }
    add(i) { this.insts.add(i); this.refreshEditors(); } remove(i) { this.insts.delete(i); this.refreshEditors(); if (i.kind === 'instrument') this.changed(i.state.uid, 'linked synth removed'); }
    regionInst(id) { for (const i of this.insts) if (i.kind === 'regionfx' && i.regionId === id) return i; return null; }
    synth(id) { for (const i of this.insts) if (i.kind === 'instrument' && i.state.uid === id) return i; return null; }
    synths() { return [...this.insts].filter(i => i.kind === 'instrument'); }
    regions() { return this.api.regions(); }
    sources() {
      return [...this.api.regions().map(r => ({ id: r.id, kind: 'clip', name: r.name, detail: r.trackName })),
        ...this.synths().map(s => ({ id: s.state.uid, kind: 'synth', name: s.displayName(), detail: s.state.phrase.notes.length ? `synth phrase · ${s.state.phrase.notes.length} notes` : 'synth · no phrase captured yet' }))];
    }
    sourceInfo(id) { return this.sources().find(s => s.id === id) || null; }
    dry(id) {
      if (isSynthId(id)) { const s = this.synth(id); return s ? s.phraseDry() : null; }
      const r = this.api.region(id); if (!r) return null;
      const key = `${id}|${r.sourceId}|${r.offsetSec.toFixed(4)}|${r.durationSec.toFixed(4)}`;
      if (!this.dryCache.has(key)) { const a = this.api.read(r.sourceId, r.offsetSec, r.durationSec); if (!a) return null; this.dryCache.set(key, { ...a, key }); }
      return this.dryCache.get(key);
    }
    processed(id) {
      if (isSynthId(id)) { const s = this.synth(id); if (!s) return null; return s.state.mode === 'phrase' && s.render ? { channels: s.render.channels, sr: s.render.sr, key: s.renderKey } : s.phraseDry(); }
      const i = this.regionInst(id); return i && i.render ? { channels: i.render.channels, sr: i.render.sr, key: i.renderKey } : this.dry(id);
    }
    // anything that has notes: Spindle synths (captured phrase) and clips whose melody was extracted
    noteSources() {
      return [...this.synths().map(s => ({ id: s.state.uid, name: '♪ ' + s.displayName(), kind: 'synth' })),
        ...[...this.insts].filter(i => i.kind === 'regionfx' && i.state.melody && i.state.melody.notes.length).map(i => ({ id: i.regionId, name: '♫ ' + (i.region ? i.region.name : 'clip') + ' melody', kind: 'melody' }))];
    }
    // their notes, shifted onto another instance's timeline (beats from its start)
    notes(id, startBeat, align = 'timeline') {
      let list, from;
      const s = this.synth(id);
      if (s) { list = s.state.phrase.notes; from = s.state.phrase.startBeat; }
      else { const r = this.regionInst(id); if (!r || !r.state.melody || !r.region) return null; list = r.state.melody.notes; from = r.region.startBeat; }
      const off = align === 'start' ? 0 : from - startBeat; return list.map(n => ({ ...n, beat: n.beat + off })).filter(n => n.beat + n.len > 0);
    }
    reads(i, id) { return i.state.graph.nodes.some(n => (n.type === 'source' && n.source.regionId === id) || Object.values(n.params || {}).some(l => l.mode === 'midi' && l.midi === id)); }
    dependents(id) { return [...this.insts].filter(i => i.regionId !== id && i.state.uid !== id && this.reads(i, id)); }
    changed(id, why) { this.dependents(id).forEach(d => d.invalidate(why)); this.refreshEditors(); }
    onHost(ev) {
      if (ev.type === 'tempo') this.insts.forEach(i => i.invalidate('tempo'));
      if (ev.type === 'region') { const i = this.regionInst(ev.regionId); if (i) i.rebind(); this.dependents(ev.regionId).forEach(d => d !== i && d.invalidate('linked clip changed')); }
      if (ev.type === 'regions') { this.insts.forEach(i => { if (i.state.graph.nodes.some(n => n.type === 'source' && n.source.regionId && !this.sourceInfo(n.source.regionId))) i.invalidate('linked clip removed'); }); this.refreshEditors(); }
    }
    rendered(id, prevKey, newKey) { if (prevKey === newKey) return; this.dependents(id).forEach(d => { if (d.state.graph.nodes.some(n => n.type === 'source' && n.source.regionId === id && n.source.take === 'processed')) d.invalidate('linked render updated'); }); this.refreshEditors(); }
    refreshEditors() { this.insts.forEach(i => i.editor && i.editor.refresh()); }
  }

  /* ---------------- live stage: runs in real time after the render ---------------- */
  class LiveStage {
    constructor(sr) { this.sr = sr; this.z = [[0, 0], [0, 0]]; }
    run(L, R, n, p) {
      const cut = p.cutoff ?? 1, res = p.res ?? 0, drv = p.drive ?? 0;
      if (cut >= 0.999 && drv <= 0.001) return;
      const fc = 40 * Math.pow(18000 / 40, cut), g = Math.tan(Math.PI * Math.min(fc, this.sr * 0.45) / this.sr), k = 2 - 1.94 * res;
      const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2, d = 1 + drv * 9, dn = Math.tanh(d);
      [L, R].forEach((x, c) => { let [ic1, ic2] = this.z[c];
        for (let i = 0; i < n; i++) { let v0 = x[i]; if (cut < 0.999) { const v3 = v0 - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3; ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2; v0 = v2; }
          x[i] = drv > 0.001 ? Math.tanh(v0 * d) / dn : v0; }
        this.z[c] = [ic1, ic2]; });
    }
  }

  /* ---------------- base ---------------- */
  class Base {
    constructor(host, dc, kind) {
      this.host = host; this.dc = dc; this.kind = kind; this.sr = host.sampleRate;
      this.renderer = new Core.Renderer(); this.render = null; this.renderKey = null; this.tok = 0;
      this.stat = { text: 'idle', cls: '', progress: null }; this.live = new LiveStage(this.sr);
      this.tmpL = new Float32Array(4096); this.tmpR = new Float32Array(4096);
      dc.add(this);
    }
    prepare({ sampleRate }) { this.sr = sampleRate; if (this.kind === 'instrument') this.invalidate('loaded'); }
    setStatus(text, cls = '', progress = null) { this.stat = { text, cls, progress }; this.host.redraw(); this.editor && this.editor.status(); }
    status() { return this.stat; }
    getState() { return clone(this.state); }
    setState(s) { Object.assign(this.state, clone(s)); this.invalidate('state'); this.editor && this.editor.refresh(); }
    changed(what = 'edit') { this.invalidate(what); }
    invalidate(why) { clearTimeout(this.deb); this.deb = setTimeout(() => this.doRender(why), 220); this.setStatus('queued', 'busy', 0); }
    openEditor(el) { this.editor = new root.SpindleEditor(this, el); }
    closeEditor() { if (this.editor) this.editor.destroy(); this.editor = null; }
    dispose() { this.closeEditor(); this.dc.remove(this); this.tok++; clearTimeout(this.deb); }
    regionsForLinking() { const me = this.kind === 'regionfx' ? this.regionId : this.state.uid; return this.dc.sources().filter(r => r.id !== me); }
    linkCtx(startBeat) { return { source: (id, take) => take === 'processed' ? this.dc.processed(id) : this.dc.dry(id), midiNotes: (id, align) => this.dc.notes(id, startBeat, align) }; }
    ccIn(num, val) {   // live controller handling incl. learn
      if (this.learn) { this.state.ccMap[num] = this.learn; this.learn = null; this.editor && this.editor.refresh(); return; }
      const tgt = num === 1 ? 'layer' : this.state.ccMap[num];
      if (tgt === 'layer') this.layerNow = val / 127;
      else if (tgt) this.state.live[tgt] = val / 127;
      this.editor && this.editor.liveTick();
    }
  }

  /* =================== Region FX (ARA) =================== */
  class RegionFx extends Base {
    constructor(host, dc, regionId) {
      super(host, dc, 'regionfx'); this.regionId = regionId;
      this.state = { graph: Core.defaultGraph(), sourceMode: 'process', tail: 'cut', live: { cutoff: 1, res: 0.1, drive: 0 }, ccMap: {}, sel: null, lane: null };
      this.state.sel = this.state.graph.nodes[1].id;
    }
    bindRegion(r) { this.region = r; this.invalidate('bound'); }
    rebind() { this.region = this.host.ara.region(this.regionId) || this.region; this.invalidate('clip moved or trimmed'); }
    lengthBeats() { const r = this.region; return r ? this.host.time.secToBeat(r.startSec + r.durationSec) - r.startBeat : 4; }
    ctx(extra = {}) {
      const r = this.region, T = this.host.time, base = T.beatToSec(r.startBeat);
      return { engine: engine(), sr: this.sr, input: () => this.dc.dry(this.regionId), source: (id, take) => take === 'processed' ? this.dc.processed(id) : this.dc.dry(id),
        beatToSec: b => T.beatToSec(r.startBeat + b) - base, secToBeat: s => T.secToBeat(base + s) - r.startBeat, clipStartBeat: r.startBeat, cc: () => null, layer: null, ...this.linkCtx(r.startBeat), ...extra };
    }
    async doRender() {
      if (!this.region) return; const tok = ++this.tok;
      this.setStatus('rendering', 'busy', 0);
      try {
        const r = await this.renderer.render(this.state.graph, this.ctx({ onProgress: (d, t) => tok === this.tok && this.setStatus(`rendering ${d}/${t}`, 'busy', d / t) }));
        if (tok !== this.tok) return;
        const prev = this.renderKey; this.render = Core.finalise(r); this.renderKey = r.key + ':' + tok;
        const extra = this.render.channels[0].length / this.render.sr - this.region.durationSec;
        this.setStatus(`ready · ${(this.render.channels[0].length / this.render.sr).toFixed(2)}s${Math.abs(extra) > 0.01 ? (extra > 0 ? ` (+${extra.toFixed(2)}s tail)` : ` (${extra.toFixed(2)}s short)`) : ''}`, 'ok', 1);
        this.dc.rendered(this.regionId, prev, r.key);
        this.host.published && this.host.published(this);   // the VST hands the render to its audio thread here
      } catch (e) { if (tok === this.tok) this.setStatus(e.message, 'err', null); }
      this.editor && this.editor.drawLane();
    }
    tailSec() { return this.state.tail === 'ring' && this.render && this.region ? Math.max(0, this.render.channels[0].length / this.render.sr - this.region.durationSec) : 0; }
    process({ out, frames, sec }) {
      const r = this.region; if (!r || this.state.sourceMode === 'silent') return;
      const a = this.state.sourceMode === 'dry' || !this.render ? this.dc.dry(this.regionId) : this.render; if (!a) return;
      const L = this.tmpL, R = this.tmpR; L.fill(0, 0, frames); R.fill(0, 0, frames);
      const i0 = Math.round((sec - r.startSec) * a.sr), lim = this.state.tail === 'ring' ? a.channels[0].length : Math.min(a.channels[0].length, Math.round(r.durationSec * a.sr));
      const cl = a.channels[0], cr = a.channels[1] || cl, fade = Math.round(0.004 * a.sr);
      for (let i = 0; i < frames; i++) { const k = i0 + i; if (k < 0 || k >= lim) continue; const g = Math.min(1, (lim - k) / fade); L[i] = cl[k] * g; R[i] = cr[k] * g; }
      this.live.run(L, R, frames, this.state.live);
      for (let i = 0; i < frames; i++) { out[0][i] += L[i]; out[1][i] += R[i]; }
    }
    bounce() { if (!this.render) return false; return this.host.ext && this.host.ext.bounceToClip ? this.host.ext.bounceToClip(this.regionId, this.render, this.region.name) : false; }
    // pitch-to-MIDI: CDP's pitch tracker over the dry clip, turned into notes other Spindles can follow
    async extractMelody(take = 'dry') {
      const a = take === 'processed' && this.render ? this.render : this.dc.dry(this.regionId); if (!a) throw new Error('no audio');
      this.setStatus('finding the melody', 'busy', null);
      try {
        const track = await engine().extractPitch(a), c = this.ctx();
        const notes = Core.pitchToNotes(track, a, c.secToBeat);
        this.state.melody = { notes, take, voiced: track.filter(r => r[1] > 0).length / Math.max(1, track.length) };
        this.setStatus(notes.length ? `melody · ${notes.length} notes` : 'no clear melody found (needs one pitched voice at a time)', notes.length ? 'ok' : 'err', 1);
        this.dc.changed(this.regionId, 'melody changed'); if (this.dc.reads(this, this.regionId)) this.invalidate('own melody changed'); return notes;
      } catch (e) { this.setStatus(e.message, 'err', null); throw e; }
    }
    melodyToClip() { const m = this.state.melody; if (!m || !m.notes.length) return false; return this.host.ext && this.host.ext.createMidiClip ? this.host.ext.createMidiClip(this.regionId, m.notes, (this.region ? this.region.name : 'Clip') + ' melody') : false; }
  }

  /* =================== Instrument (VSTi) =================== */
  function instrumentGraph() {
    const i = Core.makeNode('input', 30, 70), w = Core.makeNode('distort repeat2', 200, 20), b = Core.makeNode('blur blur', 390, 95), o = Core.makeNode('output', 590, 70);
    w.params.multiplier.value = 2; w.params.cyclecnt.value = 3; w.params.multiplier.mod = { on: true, target: 6 };
    b.params.blurring.value = 6; b.params.blurring.mod = { on: true, target: 60 };
    return { nodes: [i, w, b, o], edges: [{ from: i.id, to: w.id, port: 0 }, { from: w.id, to: b.id, port: 0 }, { from: b.id, to: o.id, port: 0 }] };
  }
  class Instrument extends Base {
    constructor(host, dc) {
      super(host, dc, 'instrument');
      const g = instrumentGraph();
      this.state = { graph: g, mode: 'bank', synth: { wave: 3, amp: 0.45 }, bank: { lo: 48, hi: 84, step: 3, layers: 3, noteBeats: 2, release: 0.25 },
        uid: 'syn-' + Math.random().toString(36).slice(2, 9), phrase: { capture: false, notes: [], cc: {}, startBeat: 0, lenBeats: 0 }, live: { cutoff: 1, res: 0.1, drive: 0 }, ccMap: { 74: 'cutoff', 71: 'res', 73: 'drive' }, sel: g.nodes[2].id, lane: null };
      this.bank = null; this.voices = []; this.layerNow = 0; this.wasPlaying = false; this.cap = null;
    }
    displayName() { const c = this.host.channelInfo && this.host.channelInfo(); return (c && c.name) || 'Spindle Synthside'; }
    phraseDry() {   // the captured phrase played by the synth source, before any processing
      const P = this.state.phrase; if (!P.notes.length) return null;
      const key = 'phrase' + JSON.stringify(P.notes) + JSON.stringify(this.state.synth) + P.startBeat + ':' + P.lenBeats + ':' + this.host.time.beatToSec(P.startBeat + P.lenBeats);
      if (this._dry && this._dry.key === key) return this._dry;
      const tc = this.tempoCtx(P.startBeat), lenSec = tc.beatToSec(P.lenBeats), n = Math.ceil(lenSec * this.sr), mix = new Float32Array(n);
      for (const nt of P.notes) { const st = Math.round(tc.beatToSec(nt.beat) * this.sr), d = tc.beatToSec(nt.beat + nt.len) - tc.beatToSec(nt.beat);
        const a = this.synthNote(nt.pitch, d, nt.vel / 127); for (let i = 0; i < a.length && st + i < n; i++) if (st + i >= 0) mix[st + i] += a[i]; }
      return (this._dry = { channels: [mix], sr: this.sr, key });
    }
    lengthBeats() { return this.state.mode === 'phrase' ? Math.max(1, this.state.phrase.lenBeats || 4) : this.state.bank.noteBeats; }
    tempoCtx(startBeat) { const T = this.host.time, base = T.beatToSec(startBeat); return { beatToSec: b => T.beatToSec(startBeat + b) - base, secToBeat: s => T.secToBeat(base + s) - startBeat, clipStartBeat: startBeat }; }
    synthNote(pitch, dur, vel = 1) {
      const s = this.state.synth, a = localCDP().run({ program: 'synth wave', mode: s.wave, sr: this.sr, inputs: [], params: { dur, freq: Core.mtof(pitch), amp: s.amp * vel } }).channels[0];
      const at = Math.round(0.005 * this.sr), rl = Math.round(0.04 * this.sr);
      for (let i = 0; i < at && i < a.length; i++) a[i] *= i / at; for (let i = 0; i < rl && i < a.length; i++) a[a.length - 1 - i] *= i / rl;
      return a;
    }
    ccCurve(num, lenSec) { const ev = this.state.phrase.cc[num]; if (!ev || !ev.length) return null; return ev.map(e => [e.sec, e.v / 127]).concat([[lenSec, ev[ev.length - 1].v / 127]]); }
    async doRender() {
      const tok = ++this.tok;
      if (this.state.mode === 'phrase') return this.renderPhrase(tok);
      const B = this.state.bank, pitches = []; for (let p = B.lo; p <= B.hi; p += B.step) pitches.push(p);
      const L = Math.max(1, B.layers), total = pitches.length * L; let done = 0;
      const tc = this.tempoCtx(0), dur = tc.beatToSec(B.noteBeats), synthKey = JSON.stringify(this.state.synth) + dur.toFixed(3);
      const layers = [];
      this.setStatus(`building bank 0/${total}`, 'busy', 0);
      try {
        for (let li = 0; li < L; li++) {
          const map = new Map();
          for (const p of pitches) {
            const input = { channels: [this.synthNote(p, dur)], sr: this.sr, key: 'n' + p + synthKey };
            const r = await this.renderer.render(this.state.graph, { engine: engine(), sr: this.sr, ...tc, input: () => input,
              ...this.linkCtx(0), cc: () => null, layer: L > 1 ? li / (L - 1) : 0 });
            if (tok !== this.tok) return;
            map.set(p, Core.finalise(r)); done++; this.setStatus(`building bank ${done}/${total}`, 'busy', done / total);
          }
          layers.push(map);
        }
        this.bank = { pitches, layers }; this.setStatus(`bank ready · ${pitches.length} notes × ${L} layer${L > 1 ? 's' : ''}`, 'ok', 1);
        this.host.publishedBank && this.host.publishedBank(this);   // the VST hands the bank to its voice engine here
      } catch (e) { if (tok === this.tok) this.setStatus(e.message, 'err'); }
      this.editor && this.editor.drawLane();
    }
    async renderPhrase(tok) {
      const P = this.state.phrase; if (!P.notes.length) { this.setStatus('phrase mode: arm Capture, then play a MIDI pass', '', null); return; }
      const tc = this.tempoCtx(P.startBeat), lenSec = tc.beatToSec(P.lenBeats), input = this.phraseDry();
      this.setStatus('rendering phrase', 'busy', 0);
      try {
        const r = await this.renderer.render(this.state.graph, { engine: engine(), sr: this.sr, ...tc, input: () => input,
          ...this.linkCtx(P.startBeat), cc: num => this.ccCurve(num, lenSec), layer: null,
          onProgress: (d, t) => tok === this.tok && this.setStatus(`rendering phrase ${d}/${t}`, 'busy', d / t) });
        if (tok !== this.tok) return;
        const prev = this.renderKey; this.render = Core.finalise(r); this.renderKey = r.key + ':' + tok; this.setStatus(`phrase ready · ${P.notes.length} notes · ${P.lenBeats} beats`, 'ok', 1);
        this.dc.rendered(this.state.uid, prev, r.key);
        this.host.published && this.host.published(this);
      } catch (e) { if (tok === this.tok) this.setStatus(e.message, 'err'); }
      this.editor && this.editor.drawLane();
    }
    noteOn(p, vel) {
      const B = this.bank;
      if (this.voices.length > 24) this.voices.shift();
      if (B) { let bp = B.pitches[0]; for (const q of B.pitches) if (Math.abs(q - p) < Math.abs(bp - p)) bp = q;
        this.voices.push({ p, pos: 0, rate: Math.pow(2, (p - bp) / 12), g: vel / 127, env: 1, rel: false, src: B.layers.map(m => m.get(bp)) }); }
      else this.voices.push({ p, osc: 0, g: vel / 127 * this.state.synth.amp, env: 1, rel: false, f: Core.mtof(p) });   // dry fallback while bank builds
    }
    noteOff(p) { for (const v of this.voices) if (v.p === p && !v.rel) v.rel = true; }
    process({ out, frames, sec, playing, midi }) {
      const L = this.tmpL, R = this.tmpR; L.fill(0, 0, frames); R.fill(0, 0, frames);
      const P = this.state.phrase, T = this.host.time;
      // transport edge: finish a capture pass
      if (this.wasPlaying && !playing && this.cap) this.finishCapture();
      if (!this.wasPlaying && playing && P.capture) this.cap = { notes: [], open: new Map(), cc: {}, b0: T.secToBeat(sec) };
      this.wasPlaying = playing;
      let mi = 0; const relStep = 1 / Math.max(1, (this.state.bank.release || 0.2) * this.sr);
      for (let i = 0; i <= frames; i++) {
        while (mi < midi.length && midi[mi].frame <= i) {
          const [st, d1, d2] = midi[mi++].data, k = st & 0xf0;
          if (k === 0x90 && d2 > 0) { if (!(this.state.mode === 'phrase' && playing && this.render && !this.cap)) this.noteOn(d1, d2); if (this.cap) this.cap.open.set(d1, { beat: T.secToBeat(sec + i / this.sr), pitch: d1, vel: d2 }); }
          else if (k === 0x80 || (k === 0x90 && d2 === 0)) { this.noteOff(d1); if (this.cap) { const o = this.cap.open.get(d1); if (o) { o.len = T.secToBeat(sec + i / this.sr) - o.beat; this.cap.notes.push(o); this.cap.open.delete(d1); } } }
          else if (k === 0xB0 && d1 === 123) { this.voices.forEach(v => v.rel = true); }
          else if (k === 0xB0) { this.ccIn(d1, d2); if (this.cap) (this.cap.cc[d1] = this.cap.cc[d1] || []).push({ beat: T.secToBeat(sec + i / this.sr), v: d2 }); }
        }
        if (i === frames) break;
      }
      // voices (bank or dry)
      const lay = this.layerNow;
      for (const v of this.voices) {
        for (let i = 0; i < frames; i++) {
          if (v.rel) { v.env -= relStep; if (v.env <= 0) { v.dead = true; break; } }
          let sL, sR;
          if (v.src) {
            const nL = v.src.length, x = lay * (nL - 1), a = Math.floor(x), f = x - a, A = v.src[a], B2 = v.src[Math.min(nL - 1, a + 1)];
            const k = v.pos | 0, fr = v.pos - k; if (k + 1 >= A.channels[0].length) { v.dead = true; break; }
            const rd = (buf, c) => { const ch = buf.channels[c]; return ch[k] + (ch[k + 1] - ch[k]) * fr; };
            sL = rd(A, 0) * (1 - f) + rd(B2, 0) * f; sR = rd(A, 1) * (1 - f) + rd(B2, 1) * f; v.pos += v.rate;
          } else { sL = sR = (1 - 2 * v.osc) * 0.6; v.osc += v.f / this.sr; v.osc -= Math.floor(v.osc); }
          const g = v.g * v.env; L[i] += sL * g; R[i] += sR * g;
        }
      }
      this.voices = this.voices.filter(v => !v.dead);
      // rendered phrase playback, locked to the timeline
      if (this.state.mode === 'phrase' && playing && this.render && !this.cap) {
        const st = T.beatToSec(P.startBeat), a = this.render, i0 = Math.round((sec - st) * a.sr), cl = a.channels[0], cr = a.channels[1] || cl;
        for (let i = 0; i < frames; i++) { const k = i0 + i; if (k >= 0 && k < cl.length) { L[i] += cl[k]; R[i] += cr[k]; } }
      }
      this.live.run(L, R, frames, this.state.live);
      for (let i = 0; i < frames; i++) { out[0][i] += L[i]; out[1][i] += R[i]; }
    }
    finishCapture() {
      const c = this.cap; this.cap = null; const T = this.host.time;
      const endB = T.secToBeat(this.host.transport().sec);
      for (const o of c.open.values()) { o.len = endB - o.beat; c.notes.push(o); }
      if (!c.notes.length) { this.setStatus('capture pass had no notes', 'err'); return; }
      const bar = T.timeSig().num * 4 / T.timeSig().den;
      const first = Math.min(...c.notes.map(n => n.beat)), last = Math.max(...c.notes.map(n => n.beat + n.len));
      const sb = Math.floor(first / bar) * bar, lb = Math.max(bar, Math.ceil((last - sb) / bar) * bar);
      const P = this.state.phrase;
      P.notes = c.notes.map(n => ({ beat: +(n.beat - sb).toFixed(4), len: +Math.max(0.05, n.len).toFixed(4), pitch: n.pitch, vel: n.vel }));
      P.cc = {}; for (const k in c.cc) P.cc[k] = c.cc[k].map(e => ({ sec: Math.max(0, T.beatToSec(e.beat) - T.beatToSec(sb)), v: e.v }));
      P.startBeat = sb; P.lenBeats = lb; P.capture = false;
      this.editor && this.editor.refresh(); this.invalidate('captured'); this.dc.changed(this.state.uid, 'synth notes changed');
    }
  }

  root.SpindlePlugin = {
    id: 'spindle', name: 'Spindle', vendor: 'prototype', kinds: ['regionfx', 'instrument'],
    createDocController: api => new DocController(api),
    createInstance(host, { kind, docController, regionId }) { return kind === 'instrument' ? new Instrument(host, docController) : new RegionFx(host, docController, regionId); },
    engine, NOTE,
  };
})(typeof window !== 'undefined' ? window : globalThis);
