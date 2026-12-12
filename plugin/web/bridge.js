/* =====================================================================
 * Spindle VST — editor bridge (runs in the plugin window's WebView)
 *
 * The prototype's editor (ui.js) edits a plugin *instance*. In the VST the
 * real instance lives in the plugin's JS core (QuickJS, another thread), so
 * this file gives ui.js a stand-in, RemoteInstance: it keeps a copy of the
 * clip's state, sends every edit to the plugin, and fills in what the editor
 * draws (waveforms, linked clips, notes, status) from snapshots and events.
 * ===================================================================== */
(function (G) {
  /* ---------------- talking to C++ (JUCE WebBrowserComponent protocol) ---------------- */
  const backend = () => G.__JUCE__ && G.__JUCE__.backend;
  const promises = new Map(); let pid = 0;
  const ready = new Promise(res => {
    const go = () => { backend().addEventListener('__juce__complete', ({ promiseId, result }) => { const p = promises.get(promiseId); if (p) { promises.delete(promiseId); p(result); } }); res(); };
    if (backend()) go(); else addEventListener('DOMContentLoaded', () => { const t = setInterval(() => { if (backend()) { clearInterval(t); go(); } }, 20); });
  });
  async function native(name, ...params) {
    await ready; const id = pid++;
    return new Promise(res => { promises.set(id, res); backend().emitEvent('__juce__invoke', { name, params, resultId: id }); });
  }
  const parse = s => { try { return typeof s === 'string' ? JSON.parse(s) : s; } catch (e) { return null; } };

  /* ---------------- tempo maths (same as Fakewalk / runtime.js) ---------------- */
  function timeFrom(tempo, ts) {
    const beatToSec = b => { let s = 0; for (let i = 0; i < tempo.length; i++) { const t = tempo[i], nb = i + 1 < tempo.length ? tempo[i + 1].beat : Infinity; if (b <= nb) return s + (b - t.beat) * 60 / t.bpm; s += (nb - t.beat) * 60 / t.bpm; } return s; };
    const secToBeat = sec => { let s = 0; for (let i = 0; i < tempo.length; i++) { const t = tempo[i], nb = i + 1 < tempo.length ? tempo[i + 1].beat : Infinity, d = (nb - t.beat) * 60 / t.bpm; if (sec <= s + d) return t.beat + (sec - s) * t.bpm / 60; s += d; } return 0; };
    return { beatToSec, secToBeat, tempoAt: b => { let bpm = tempo[0].bpm; for (const t of tempo) if (t.beat <= b) bpm = t.bpm; return bpm; }, timeSig: () => ts };
  }
  // the core sends compact peaks; the editor's waveform drawer wants audio: make a ± envelope
  function peaksAudio(p, key) {
    if (!p) return null; const c = new Float32Array(p.peaks.length * 2);
    p.peaks.forEach((m, i) => { c[2 * i] = m; c[2 * i + 1] = -m; });
    return { channels: [c], sr: p.rate * 2, key };
  }

  /* ---------------- engine stand-in (the editor only asks what's available) ---------------- */
  let families = [], engineName = 'CDP8';
  const ENGINE = {
    get name() { return engineName; },
    has(k) { const s = SpindleSpecs.specs[k]; if (!s) return false; const f = [s.program.split(' ')[0]].concat(s.domain === 'spectral' ? ['pvoc'] : []); return f.every(x => families.includes(x)); },
    backendFor(k) { return this.has(k) ? 'CDP8 (native programs)' : 'missing: this CDP folder has no ' + SpindleSpecs.specs[k].program.split(' ')[0]; },
  };
  G.SpindlePlugin = { engine: () => ENGINE, NOTE: n => ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][n % 12] + (Math.floor(n / 12) - 1) };

  /* ---------------- the stand-in instance ---------------- */
  class RemoteInstance {
    constructor(snap) {
      this.kind = snap.kind || 'regionfx'; this.regionId = snap.regionId; this.state = snap.state;
      this.renderer = { cache: { clear() {} } }; this.learn = null; this.layerNow = 0;
      const self = this;
      this.host = { redraw() {}, get time() { return self.T; }, sampleRate: snap.sr };
      this.dc = {
        dry: id => id === self.regionId ? self._dry : null,
        noteSources: () => self.snap.noteSources || [],
        notes: (id, startBeat, align) => (align === 'start' ? self.snap.notesFromStart : self.snap.notes)[id] || null,
        sourceInfo: id => (self.snap.sources || []).find(s => s.id === id) || null,
        synth: () => null, synths: () => [],
        changed() {}, dependents: () => (self.snap.dependents || []).map(name => ({ kind: 'regionfx', region: { name } })),
        refreshEditors: () => self.editor && self.editor.refresh(),
      };
      this.apply(snap);
    }
    apply(snap, withState = false) {
      this.snap = snap; this.sr = snap.sr; this.region = snap.region; this.stat = snap.status || this.stat || { text: '', cls: '' };
      if (withState) this.state = snap.state;
      this.T = timeFrom(snap.tempo, snap.ts);
      this._dry = peaksAudio(snap.dry, 'dry'); this.render = peaksAudio(snap.render, 'render');
      this.layerNow = snap.layerNow || 0; this.learn = snap.learn || null;
      // the synth's note bank, as the lane draws it: the middle key's first and last wheel layer
      const B = snap.bank; this.bank = B ? { pitches: B.pitches, layers: [B.first, B.last].filter(Boolean).map((p, k) => new Map([[B.pitches[B.pitches.length >> 1], peaksAudio(p, 'bank' + k)]])) } : null;
      families = snap.families || families; engineName = snap.engine || engineName;
    }
    status() { return this.stat; }
    setStatus(text, cls = '', progress = null) { this.stat = { text, cls, progress }; this.editor && this.editor.status(); }
    lengthBeats() { return this.kind === 'instrument' ? (this.state.mode === 'phrase' ? Math.max(1, this.state.phrase.lenBeats || 4) : this.state.bank.noteBeats) : this.snap.lengthBeats || 4; }
    displayName() { return this.snap.displayName || 'Spindle Synthside'; }
    tempoCtx(startBeat) { const T = this.T, base = T.beatToSec(startBeat); return { beatToSec: b => T.beatToSec(startBeat + b) - base, secToBeat: s => T.secToBeat(base + s) - startBeat, clipStartBeat: startBeat }; }
    regionsForLinking() { return (this.snap.sources || []).filter(s => s.id !== this.regionId); }
    ctx() {
      const r = this.region || { startBeat: 0 }, T = this.T, base = T.beatToSec(r.startBeat);
      return { sr: this.sr, beatToSec: b => T.beatToSec(r.startBeat + b) - base, secToBeat: s => T.secToBeat(base + s) - r.startBeat, clipStartBeat: r.startBeat,
        input: () => this._dry, source: () => null, midiNotes: (id, align) => this.dc.notes(id, r.startBeat, align), engine: ENGINE, cc: () => null, layer: null };
    }
    // every edit: send the whole state (debounced); the core re-renders only if the graph changed
    changed() { clearTimeout(this.deb); this.deb = setTimeout(() => this.sendNow(), 120); }
    sendNow() { clearTimeout(this.deb); return native('setState', this.regionId, JSON.stringify(this.state)); }
    // synth controls the audio side uses directly: send at once (and throttled while dragging)
    liveChanged() { if (this.liveT) { this.livePending = true; return; } this.sendNow(); this.liveT = setTimeout(() => { this.liveT = null; if (this.livePending) { this.livePending = false; this.liveChanged(); } }, 40); }
    captureChanged() { this.sendNow(); }
    learnChanged() { native('command', this.regionId, JSON.stringify({ cmd: 'learn', target: this.learn || '' })); }
    invalidate() { native('command', this.regionId, JSON.stringify({ cmd: 'render' })); }
    async extractMelody(take) { this.setStatus('finding the melody', 'busy'); await native('command', this.regionId, JSON.stringify({ cmd: 'extractMelody', take })); await refresh(true); return this.state.melody && this.state.melody.notes; }
    melodyToClip() { const m = this.state.melody; if (!m || !m.notes.length) return false; native('exportMidi', this.regionId, JSON.stringify(m.notes)); return true; }
    bounce() { if (!this.snap.render) return false; native('exportRender', this.regionId); return true; }
  }

  /* ---------------- boot + live updates ---------------- */
  let inst = null;
  async function refresh(withState = false) {
    const snap = parse(await native('getSnapshot'));
    if (!snap || !snap.regionId) { showEmpty(snap && snap.reason); return; }
    if (!inst || inst.regionId !== snap.regionId) {
      document.getElementById('empty').hidden = true;
      inst = new RemoteInstance(snap); const host = document.getElementById('app'); host.innerHTML = '';
      inst.editor = new SpindleEditor(inst, host);
    } else { inst.apply(snap, withState); if (withState) { inst.editor.refresh(); } else { inst.editor.drawLane(); inst.editor.status(); } }
  }
  function showEmpty(reason) {
    const e = document.getElementById('empty'); e.hidden = false;
    e.querySelector('[data-reason]').textContent = reason || '';
  }

  ready.then(() => {
    backend().addEventListener('spindle', raw => {
      const ev = parse(raw); if (!ev) return;
      if (ev.type === 'status' && inst && ev.regionId === inst.regionId) { inst.stat = { text: ev.text, cls: ev.cls, progress: ev.progress }; inst.editor.status(); }
      if (ev.type === 'rendered' || ev.type === 'doc') refresh(false);
      if (ev.type === 'state' && inst && ev.regionId === inst.regionId) refresh(true);
      if (ev.type === 'live' && inst && ev.regionId === inst.regionId) { Object.assign(inst.state.live, ev.live || {}); inst.layerNow = ev.layer || 0; inst.editor.liveTick(); }
      if (ev.type === 'notify') inst && inst.setStatus(ev.msg, 'ok');
      if (ev.type === 'settings') settingsBar(ev);
    });
    native('getInfo').then(s => settingsBar(parse(s)));
    refresh(true);
  });

  /* ---------------- CDP folder bar ---------------- */
  function settingsBar(info) {
    if (!info) return; const bar = document.getElementById('cdpbar');
    bar.querySelector('[data-cdp]').textContent = info.cdp || '';
    bar.classList.toggle('missing', !info.found);
    if (info.kind === 'instrument') { const e = document.getElementById('empty'); e.querySelector('h2').textContent = 'Spindle Synthside is starting…'; e.querySelectorAll('p:not([data-reason]), ol').forEach(x => x.hidden = true); document.title = 'Spindle Synthside'; }
  }
  addEventListener('click', e => {
    if (e.target.closest('[data-pick-cdp]')) native('chooseCdpFolder').then(s => { settingsBar(parse(s)); refresh(false); });
  });
  G.SpindleBridge = { native, refresh };
})(window);
