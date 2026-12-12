/* =====================================================================
 * Fakewalk — a fake DAW for testing plugin prototypes in the browser.
 *
 * Reusable: drop fakewalk.js + fakewalk.css into any browser project,
 * register a plugin with Fakewalk.registerPlugin(descriptor), call
 * Fakewalk.mount(document.body). Plugins only ever see the `host`
 * object documented in HOST_API.md, which mirrors what a real VST3/ARA
 * host gives them, so the plugin code can be severed cleanly later.
 *
 * Simulates: transport, tempo map, time signature, loop, audio tracks
 * with clips, ARA Region FX (one plugin instance per clip, sharing a
 * per-project document controller), instrument tracks with MIDI clips,
 * live MIDI (Web MIDI, QWERTY, on-screen keys, mod wheel, CC knobs),
 * MIDI recording, audio import, a plugin dock, and touch controls
 * (mobile-first: gestures, bottom sheets, full-screen plugin view).
 * ===================================================================== */
(function (root) {
  'use strict';
  const plugins = new Map();
  const $ = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let uid = 1; const nid = p => p + (uid++);
  const COLORS = ['#4fb3a9', '#d9825b', '#8f7ad9', '#c9b04a', '#5b9bd9', '#d9658f', '#7fbf5a'];
  const dbToLin = db => db <= -60 ? 0 : Math.pow(10, db / 20);

  class App {
    constructor(el, opts = {}) {
      this.el = el;
      this.ac = new (root.AudioContext || root.webkitAudioContext)({ latencyHint: 'interactive' });
      this.sr = this.ac.sampleRate;
      this.p = { tempo: [{ beat: 0, bpm: 120 }], tsNum: 4, tsDen: 4, tracks: [], sources: new Map(), loop: { on: false, start: 0, end: 16 }, snap: 1 };
      this.playing = false; this.recording = false; this.posSec = 0; this.recBuf = [];
      this.live = []; this.docs = new Map(); this.peaks = new Map();
      this.view = { ppb: 30, scrollBeat: 0, scrollY: 0, th: 86, rh: 26 };
      this.sel = { track: null, clip: null }; this.dockView = null; this.octave = 4; this.heldKeys = new Map();
      this.title = opts.title || 'Fakewalk';
      this.buildUI(); this.startAudio(); this.initMidi(); this.frame();
    }

    /* ---------------- musical time ---------------- */
    barLen() { return this.p.tsNum * 4 / this.p.tsDen; }
    beatToSec(b) {
      const T = this.p.tempo; let s = 0;
      for (let i = 0; i < T.length; i++) { const a = T[i], nb = T[i + 1] ? T[i + 1].beat : Infinity;
        if (b <= nb || i === T.length - 1) return s + (b - a.beat) * 60 / a.bpm; s += (nb - a.beat) * 60 / a.bpm; }
      return s;
    }
    secToBeat(sec) {
      const T = this.p.tempo; let s = 0;
      for (let i = 0; i < T.length; i++) { const a = T[i], nb = T[i + 1] ? T[i + 1].beat : Infinity, segS = (nb - a.beat) * 60 / a.bpm;
        if (sec <= s + segS || i === T.length - 1) return a.beat + (sec - s) * a.bpm / 60; s += segS; }
      return 0;
    }
    tempoAt(b) { let bpm = this.p.tempo[0].bpm; for (const t of this.p.tempo) if (t.beat <= b) bpm = t.bpm; return bpm; }
    fmtPos(sec) { const b = this.secToBeat(sec), L = this.barLen(), bar = Math.floor(b / L) + 1, bt = Math.floor(b % L) + 1, tk = Math.floor((b % 1) * 960);
      return `${bar}:${String(bt).padStart(2, '0')}:${String(tk).padStart(3, '0')}`; }
    setTempoMap(text) {   // "1:120, 9:96" = bar:bpm
      const map = text.split(',').map(s => s.trim()).filter(Boolean).map(s => { const [bar, bpm] = s.split(':').map(Number); return { beat: (bar - 1) * this.barLen(), bpm }; })
        .filter(t => isFinite(t.beat) && t.bpm >= 20 && t.bpm <= 400).sort((a, b) => a.beat - b.beat);
      if (!map.length) return false; map[0].beat = 0; this.p.tempo = map; this.broadcast({ type: 'tempo' }); this.dirty = true; return true;
    }
    tempoText() { return this.p.tempo.map(t => `${Math.round(t.beat / this.barLen()) + 1}:${t.bpm}`).join(', '); }

    /* ---------------- ARA-style document per plugin ---------------- */
    regionOf(c, t) {
      return { id: c.id, name: c.name, trackName: t.name, color: t.color, sourceId: c.sourceId, offsetSec: c.offsetSec,
        durationSec: c.lenSec, startSec: this.beatToSec(c.startBeat), startBeat: c.startBeat, hasPlugin: !!c.fx };
    }
    doc(pluginId) {
      if (this.docs.has(pluginId)) return this.docs.get(pluginId);
      const app = this, listeners = new Set();
      const api = {
        regions: () => { const r = []; for (const t of app.p.tracks) for (const c of t.clips) if (c.kind === 'audio' && c.fx && c.fx.pluginId === pluginId) r.push(app.regionOf(c, t)); return r; },
        region: id => { for (const t of app.p.tracks) for (const c of t.clips) if (c.id === id) return app.regionOf(c, t); return null; },
        source: id => { const s = app.p.sources.get(id); return s && { id, name: s.name, sampleRate: s.sr, channelCount: s.channels.length, durationSec: s.channels[0].length / s.sr }; },
        read: (sourceId, startSec, durSec) => {  // copy of audio content, like ARA content readers
          const s = app.p.sources.get(sourceId); if (!s) return null;
          const a = Math.max(0, Math.round(startSec * s.sr)), b = Math.min(s.channels[0].length, a + Math.round(durSec * s.sr));
          return { sr: s.sr, channels: s.channels.map(c => c.slice(a, b)) };
        },
        on: fn => { listeners.add(fn); return () => listeners.delete(fn); },
      };
      const d = { api, listeners }; this.docs.set(pluginId, d);
      const desc = plugins.get(pluginId); d.dc = desc && desc.createDocController ? desc.createDocController(api) : null;
      return d;
    }
    broadcast(ev, pluginId) { for (const [id, d] of this.docs) if (!pluginId || id === pluginId) for (const fn of d.listeners) try { fn(ev); } catch (e) { console.error(e); } }
    makeHost(pluginId, where = {}) {
      const app = this, d = this.doc(pluginId);
      return {
        sampleRate: this.sr,
        time: { beatToSec: b => app.beatToSec(b), secToBeat: s => app.secToBeat(s), tempoAt: b => app.tempoAt(b), timeSig: () => ({ num: app.p.tsNum, den: app.p.tsDen }) },
        // like VST3 IInfoListener: the name and colour of the track this instance sits on
        channelInfo: () => { const t = where.trackId ? app.p.tracks.find(x => x.id === where.trackId) : app.p.tracks.find(x => x.clips.some(c => c.id === where.regionId)); return t ? { name: t.name, color: t.color } : null; },
        transport: () => ({ playing: app.playing, recording: app.recording, sec: app.posSec, beat: app.secToBeat(app.posSec) }),
        ara: d.api, docController: d.dc,
        redraw: () => { app.dirty = true; },
        // ---- non-standard helpers: exist only in Fakewalk, plugin must cope without them ----
        ext: {
          bounceToClip: (regionId, audio, name) => app.bounceToClip(regionId, audio, name),
          notify: msg => app.note(msg),
          createMidiClip: (regionId, notes, name) => app.createMidiClipFor(regionId, notes, name),
        },
      };
    }
    createInstance(pluginId, kind, extra = {}) {
      const desc = plugins.get(pluginId); if (!desc) throw new Error('no plugin ' + pluginId);
      const d = this.doc(pluginId), inst = desc.createInstance(this.makeHost(pluginId, extra), { kind, docController: d.dc, ...extra });
      inst.prepare && inst.prepare({ sampleRate: this.sr, maxBlock: 4096 });
      return inst;
    }

    /* ---------------- project editing API (also used by demos) ---------------- */
    addSource(name, channels, sr = this.sr) { const id = nid('src'); this.p.sources.set(id, { name, channels, sr }); return id; }
    addTrack({ name, kind = 'audio' }) {
      const t = { id: nid('trk'), name: name || (kind === 'audio' ? 'Audio ' : 'Instrument ') + (this.p.tracks.length + 1), kind, clips: [], vol: 0, pan: 0, mute: false, solo: false, arm: false,
        color: COLORS[this.p.tracks.length % COLORS.length], inst: null, peak: 0 };
      this.p.tracks.push(t); this.sel.track = t; this.renderHeads(); this.dirty = true; return t;
    }
    addAudioClip(t, sourceId, startBeat, o = {}) {
      const s = this.p.sources.get(sourceId), dur = s.channels[0].length / s.sr;
      const c = { id: nid('clip'), kind: 'audio', sourceId, startBeat, offsetSec: o.offsetSec || 0, lenSec: Math.min(o.lenSec || dur, dur), name: o.name || s.name, fx: null };
      t.clips.push(c); this.dirty = true; return c;
    }
    addMidiClip(t, startBeat, lenBeats, notes = [], cc = []) {
      const c = { id: nid('clip'), kind: 'midi', startBeat, lenBeats, notes, cc, name: 'MIDI' };
      t.clips.push(c); this.dirty = true; return c;
    }
    setRegionFx(c, pluginId, state) {
      if (c.fx) this.removeRegionFx(c);
      const inst = this.createInstance(pluginId, 'regionfx', { regionId: c.id });
      c.fx = { pluginId, inst };
      if (state && inst.setState) inst.setState(state);
      inst.bindRegion && inst.bindRegion(this.doc(pluginId).api.region(c.id));
      this.broadcast({ type: 'regions' }, pluginId); this.dirty = true; return inst;
    }
    removeRegionFx(c) {
      if (!c.fx) return; const pid = c.fx.pluginId;
      if (this.dockView && this.dockView.inst === c.fx.inst) this.closeDock();
      c.fx.inst.dispose && c.fx.inst.dispose(); c.fx = null; this.broadcast({ type: 'regions' }, pid); this.dirty = true;
    }
    setInstrument(t, pluginId, state) {
      if (t.inst) { if (this.dockView && this.dockView.inst === t.inst.inst) this.closeDock(); t.inst.inst.dispose && t.inst.inst.dispose(); }
      const inst = this.createInstance(pluginId, 'instrument', { trackId: t.id });
      t.inst = { pluginId, inst }; if (state && inst.setState) inst.setState(state); this.renderHeads(); return inst;
    }
    clipChanged(c) { if (c.fx) this.broadcast({ type: 'region', regionId: c.id }, c.fx.pluginId); this.dirty = true; }
    bounceToClip(regionId, audio, name) {
      for (const t of this.p.tracks) for (const c of t.clips) if (c.id === regionId) {
        const nt = this.addTrack({ name: (name || c.name) + ' (bounce)' });
        const sid = this.addSource((name || c.name) + ' bounce', audio.channels.map(x => Float32Array.from(x)), audio.sr);
        this.addAudioClip(nt, sid, c.startBeat); this.note('Bounced to a new track.'); return true;
      }
      return false;
    }

    createMidiClipFor(regionId, notes, name) {   // e.g. an extracted melody: a new instrument track, MIDI clip lined up with the source clip
      for (const t of this.p.tracks) for (const c of t.clips) if (c.id === regionId) {
        this.snapshot && this.snapshot();
        const nt = this.addTrack({ name: name || c.name + ' MIDI', kind: 'instrument' }), len = Math.max(1, Math.ceil(Math.max(this.clipBeats(c), ...notes.map(n => n.beat + n.len))));
        const mc = this.addMidiClip(nt, c.startBeat, len, notes.map(n => ({ ...n }))); mc.name = name || 'MIDI';
        this.note('Melody placed on a new instrument track. Give it a synth from its track sheet.'); this.dirty = true; return true;
      }
      return false;
    }

    /* ---------------- audio engine ---------------- */
    startAudio() {
      const n = 1024;
      this.sp = this.ac.createScriptProcessor(n, 0, 2);   // simple & file:// friendly; swap for AudioWorklet if needed
      this.tl = new Float32Array(n); this.tr = new Float32Array(n);
      this.sp.onaudioprocess = e => { const L = e.outputBuffer.getChannelData(0), R = e.outputBuffer.getChannelData(1); L.fill(0); R.fill(0);
        try { this.renderBlock(L, R, L.length); } catch (err) { console.error(err); } };
      this.sp.connect(this.ac.destination);
    }
    resume() { if (this.ac.state !== 'running') this.ac.resume(); }
    renderBlock(L, R, n) {
      const sr = this.sr;
      if (this.playing && this.p.loop.on) { const le = this.beatToSec(this.p.loop.end); if (this.posSec >= le) { this.posSec = this.beatToSec(this.p.loop.start); this.pendingOff = true; } }
      const sec0 = this.posSec, sec1 = sec0 + n / sr, b0 = this.secToBeat(sec0), b1 = this.secToBeat(sec1);
      const solo = this.p.tracks.some(t => t.solo);
      const live = this.live; this.live = [];
      if (this.tl.length !== n) { this.tl = new Float32Array(n); this.tr = new Float32Array(n); }
      for (const t of this.p.tracks) {
        const tl = this.tl, tr = this.tr; tl.fill(0); tr.fill(0);
        if (t.kind === 'audio' && this.playing) {
          for (const c of t.clips) {
            const st = this.beatToSec(c.startBeat), en = st + c.lenSec;
            if (c.fx) { const tail = c.fx.inst.tailSec ? c.fx.inst.tailSec() : 0;
              if (sec1 > st && sec0 < en + tail) c.fx.inst.process({ out: [tl, tr], frames: n, sec: sec0, playing: true }); continue; }
            if (sec1 <= st || sec0 >= en) continue;
            const s = this.p.sources.get(c.sourceId), base = Math.floor((sec0 - st + c.offsetSec) * s.sr), last = Math.floor((c.offsetSec + c.lenSec) * s.sr);
            const cL = s.channels[0], cR = s.channels[1] || cL;
            for (let i = 0; i < n; i++) { const k = base + i; if (k < 0 || k >= last || k >= cL.length) continue; if (k < Math.floor(c.offsetSec * s.sr)) continue; tl[i] += cL[k]; tr[i] += cR[k]; }
          }
        }
        if (t.kind === 'instrument' && t.inst) {
          const midi = [];
          if (this.pendingOff) midi.push({ frame: 0, data: [0xB0, 123, 0] });
          if (this.playing) for (const c of t.clips) {
            if (c.kind !== 'midi') continue; const cs = c.startBeat, ce = cs + c.lenBeats;
            const fr = b => Math.max(0, Math.min(n - 1, Math.round((this.beatToSec(b) - sec0) * sr)));
            for (const nt of c.notes) {
              const on = cs + nt.beat, off = Math.min(ce, on + nt.len);
              if (on >= b0 && on < b1 && on < ce) midi.push({ frame: fr(on), data: [0x90, nt.pitch, nt.vel || 100] });
              if (off >= b0 && off < b1 && on < ce) midi.push({ frame: fr(off), data: [0x80, nt.pitch, 0] });
            }
            for (const e of c.cc || []) { const at = cs + e.beat; if (at >= b0 && at < b1 && at < ce) midi.push({ frame: fr(at), data: [0xB0, e.cc, e.value] }); }
          }
          for (const ev of live) if (ev.track === t) midi.push({ frame: 0, data: ev.data });
          midi.sort((a, b) => a.frame - b.frame);
          t.inst.inst.process({ out: [tl, tr], frames: n, sec: sec0, playing: this.playing, midi });
        }
        const audible = !t.mute && (!solo || t.solo), g = dbToLin(t.vol), pl = Math.cos((t.pan + 1) * Math.PI / 4) * Math.SQRT2, pr = Math.sin((t.pan + 1) * Math.PI / 4) * Math.SQRT2;
        let pk = 0;
        for (let i = 0; i < n; i++) { const a = tl[i] * g * pl, b = tr[i] * g * pr; pk = Math.max(pk, Math.abs(a), Math.abs(b)); if (audible) { L[i] += a; R[i] += b; } }
        t.peak = Math.max(pk, t.peak * 0.85);
      }
      this.pendingOff = false;
      let mp = 0; for (let i = 0; i < n; i++) mp = Math.max(mp, Math.abs(L[i]), Math.abs(R[i]));
      this.masterPeak = Math.max(mp, (this.masterPeak || 0) * 0.85);
      if (this.recording && this.playing) for (const ev of live) if (ev.track === this.recTrack) this.recBuf.push({ beat: b0, data: ev.data });
      if (this.playing) this.posSec = sec1;
    }
    finishRecording() {
      this.recording = false; const t = this.recTrack, buf = this.recBuf; this.recBuf = [];
      if (!t || !buf.length) return;
      const L = this.barLen(), start = Math.floor(buf[0].beat / L) * L, end = Math.ceil((buf[buf.length - 1].beat + 0.01) / L) * L;
      const open = new Map(), notes = [], cc = [];
      for (const e of buf) { const [st, d1, d2] = e.data, k = st & 0xf0;
        if (k === 0x90 && d2 > 0) open.set(d1, { beat: e.beat - start, pitch: d1, vel: d2 });
        else if (k === 0x80 || (k === 0x90 && d2 === 0)) { const o = open.get(d1); if (o) { o.len = Math.max(0.05, e.beat - start - o.beat); notes.push(o); open.delete(d1); } }
        else if (k === 0xB0 && d1 < 120) cc.push({ beat: e.beat - start, cc: d1, value: d2 }); }
      for (const o of open.values()) { o.len = Math.max(0.05, end - start - o.beat); notes.push(o); }
      this.addMidiClip(t, start, end - start, notes, cc); this.note(`Recorded ${notes.length} notes.`);
    }
    sendLive(data, track) {
      const t = track || this.midiTarget(); if (!t) { this.note('Arm or select an instrument track to play it.'); return; }
      this.resume(); this.live.push({ data, track: t });
      if ((data[0] & 0xf0) === 0x90) this.flashKey(data[1], data[2] > 0); if ((data[0] & 0xf0) === 0x80) this.flashKey(data[1], false);
    }
    midiTarget() { return this.p.tracks.find(t => t.arm && t.kind === 'instrument') || (this.sel.track && this.sel.track.kind === 'instrument' ? this.sel.track : this.p.tracks.find(t => t.kind === 'instrument')); }

    /* ---------------- MIDI input ---------------- */
    initMidi() {
      if (!navigator.requestMIDIAccess) { this.midiStatus('No Web MIDI here'); return; }
      navigator.requestMIDIAccess().then(acc => {
        const bind = () => { const names = []; for (const inp of acc.inputs.values()) { names.push(inp.name); inp.onmidimessage = m => { const d = [...m.data]; if ((d[0] & 0xf0) >= 0x80 && (d[0] & 0xf0) <= 0xE0) this.sendLive(d); }; }
          this.midiStatus(names.length ? 'MIDI: ' + names.join(', ') : 'MIDI: no devices'); };
        bind(); acc.onstatechange = bind;
      }).catch(() => this.midiStatus('MIDI blocked here (works from a local file in Chrome)'));
    }
    midiStatus(s) { if (this.ui) this.ui.midi.textContent = s; }

    /* =====================================================================
     * UI — mobile first. The page scrolls vertically:
     *   sticky transport bar
     *   Arrange (resizable height)  ─ grip ─
     *   Dock: plugin editor / piano roll, at least one full screen tall
     *   Keyboard drawer (sticky bottom, toggled)
     * Gestures on the arrange canvas:
     *   tap = select · double-tap = manage sheet (effects, clip, track)
     *   drag empty or unselected clip = scroll · pinch = zoom
     *   long-press a clip (or drag a selected one) = move it · drag the grip on its right edge = resize
     *   ruler: drag = scrub · long-press then drag = set loop
     * ===================================================================== */
    note(msg) { if (this.ui) { this.ui.note.textContent = msg; this.ui.note.classList.remove('flash'); void this.ui.note.offsetWidth; this.ui.note.classList.add('flash'); } }
    isPhone() { return Math.min(innerWidth, innerHeight) < 640; }
    buildUI() {
      const el = this.el; el.classList.add('fw'); el.innerHTML = '';
      const phone = this.isPhone(); this.view.th = phone ? 66 : 86; this.view.rh = phone ? 30 : 26; this.headW = phone ? 104 : 200;
      el.style.setProperty('--headW', this.headW + 'px');
      el.innerHTML = `
        <header class="fw-bar">
          <button data-a="menu" class="ic" aria-label="Menu">☰</button>
          <div class="fw-tp"><button data-a="home" class="ic" aria-label="Go to start">⏮</button><button data-a="play" class="ic play" aria-label="Play">▶</button><button data-a="stop" class="ic" aria-label="Stop">■</button><button data-a="rec" class="ic rec" aria-label="Record MIDI">●</button><button data-a="loop" class="ic" aria-label="Loop">⟳</button></div>
          <button class="fw-pos" data-a="posmode" data-r="pos" aria-label="Position, tap to switch bars or time">1:01:000</button>
          <span class="fw-spacer"></span>
          <button data-a="keys" class="ic" aria-label="Show keyboard" title="Keyboard">♪</button>
          <button data-a="view" data-r="viewbtn" aria-label="Switch between arrange and plugin">Plugin</button>
        </header>
        <div class="fw-note" data-r="note">Double-tap a clip to manage its effects. Long-press a clip to move it.</div>
        <section class="fw-arr" data-r="arr">
          <div class="fw-tools">
            <button data-a="undo" class="ic" aria-label="Undo" title="Undo">↶</button><button data-a="addtrack">＋ Track</button><button data-a="zout" class="ic" aria-label="Zoom out">−</button><button data-a="zin" class="ic" aria-label="Zoom in">＋</button><button data-a="fit">Fit</button><button data-a="snap" data-r="snapbtn">Snap: beat</button>
            <span class="fw-selbar" data-r="selbar"><button data-a="cfx">Effects</button><button data-a="csplit">Split</button><button data-a="cdup">Duplicate</button><button data-a="cdel" class="danger">Delete</button></span>
          </div>
          <div class="fw-main"><div class="fw-heads" data-r="heads"></div><div class="fw-tl" data-r="tl"><canvas data-r="cv"></canvas></div></div>
        </section>
        <div class="fw-grip" data-r="grip" aria-label="Drag to resize the arrange view"><i></i></div>
        <section class="fw-dock" data-r="dock" hidden>
          <div class="fw-dockhead"><span class="t" data-r="dtitle">Plugin</span><span class="fw-lbl" data-r="dsub"></span><span class="fw-spacer"></span>
            <button data-a="dfull" data-r="dfull">Full screen</button><button data-a="dclose" class="ic" aria-label="Close plugin">✕</button></div>
          <div class="fw-dockbody" data-r="dbody"></div>
        </section>
        <div class="fw-pad"></div>
        <section class="fw-kb" data-r="kb" hidden>
          <div class="fw-kbtop"><button data-k="od" class="ic" aria-label="Octave down">−</button><span data-r="oct">C4</span><button data-k="ou" class="ic" aria-label="Octave up">＋</button>
            <button data-k="span">2 oct</button><span class="fw-lbl" data-r="target"></span><span class="fw-spacer"></span><span class="fw-lbl" data-r="midi">MIDI…</span><span class="fw-lbl" data-r="meter"></span></div>
          <div class="fw-kbrow"><div class="fw-modw" data-r="modw" aria-label="Mod wheel"><i></i><span>Mod</span></div><div class="fw-keys" data-r="keys"></div></div>
          <div class="fw-knobs">${[[74, 'Cutoff'], [71, 'Reso'], [73, 'Knob 3'], [72, 'Knob 4']].map(([c, l]) => `<label><span>${l}<small>CC${c}</small></span><input type="range" min="0" max="127" value="0" data-cc="${c}"></label>`).join('')}</div>
        </section>
        <div class="fw-scrim" data-r="scrim" hidden></div><div class="fw-sheet" data-r="sheet" hidden></div>
        <div class="fw-drop" data-r="drop">Drop audio files to import</div>
        <input type="file" accept="audio/*" multiple hidden data-r="file">`;
      const q = s => el.querySelector(`[data-r="${s}"]`);
      this.ui = {}; for (const k of ['pos', 'viewbtn', 'note', 'arr', 'snapbtn', 'selbar', 'heads', 'tl', 'cv', 'grip', 'dock', 'dtitle', 'dsub', 'dfull', 'dbody', 'kb', 'oct', 'target', 'midi', 'meter', 'modw', 'keys', 'scrim', 'sheet', 'drop', 'file']) this.ui[k] = q(k);
      this.ui.bar = el.querySelector('.fw-bar');
      this.arrH = Math.round(Math.min(innerHeight * (phone ? 0.5 : 0.48), 520)); el.style.setProperty('--arrH', this.arrH + 'px');
      el.addEventListener('click', e => { const a = e.target.closest('[data-a]')?.dataset.a; if (a) this.action(a, e); });
      this.ui.file.addEventListener('change', () => { this.importFiles([...this.ui.file.files]); this.ui.file.value = ''; });
      this.ui.scrim.addEventListener('click', () => { if (performance.now() - (this.sheetAt || 0) > 450) this.closeSheet(); });   // ignore the ghost click from the tap that opened it
      // first touch anywhere unlocks audio on mobile
      el.addEventListener('pointerdown', () => this.resume(), { capture: true });
      this.bindGrip(); this.bindTimeline(); this.bindKeyboard(); this.updSnap();
      addEventListener('keydown', e => this.onKey(e, true)); addEventListener('keyup', e => this.onKey(e, false));
      addEventListener('dragover', e => { e.preventDefault(); this.ui.drop.classList.add('on'); });
      addEventListener('dragleave', e => { if (e.target === this.ui.drop) this.ui.drop.classList.remove('on'); });
      addEventListener('drop', e => { e.preventDefault(); this.ui.drop.classList.remove('on'); this.importFiles([...e.dataTransfer.files].filter(f => f.type.startsWith('audio') || /\.(wav|mp3|ogg|flac|aif+|m4a)$/i.test(f.name))); });
      new ResizeObserver(() => { this.dirty = true; }).observe(this.ui.tl);
      new ResizeObserver(() => { el.style.setProperty('--barH', this.ui.bar.offsetHeight + 'px'); el.style.setProperty('--kbH', this.ui.kb.hidden ? '0px' : this.ui.kb.offsetHeight + 'px'); }).observe(el);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && this.playing) this.lockScreen(true); });
      this.updTransport(); this.updSel();
    }
    action(a, e) {
      this.resume();
      const c = this.sel.clip, t = this.trackOf(c);
      switch (a) {
        case 'play': this.playing ? this.stop() : this.play(); break;
        case 'stop': this.stop(); break;
        case 'home': this.posSec = 0; this.dirty = true; break;
        case 'rec': if (this.recording) { this.recording = false; this.finishRecording(); } else { this.recTrack = this.midiTarget(); if (!this.recTrack) { this.note('Add an instrument track first.'); break; } this.recording = true; this.recBuf = []; if (!this.playing) this.play(); } this.updTransport(); break;
        case 'loop': this.p.loop.on = !this.p.loop.on; this.updTransport(); this.dirty = true; break;
        case 'posmode': this.posTime = !this.posTime; this.dirty = true; break;
        case 'undo': this.undo(); break;
        case 'keys': this.ui.kb.hidden = !this.ui.kb.hidden; this.updTransport(); this.el.style.setProperty('--kbH', this.ui.kb.hidden ? '0px' : this.ui.kb.offsetHeight + 'px'); break;
        case 'view': this.toggleFocus(); break;
        case 'menu': this.menuSheet(); break;
        case 'addtrack': this.addTrackSheet(); break;
        case 'zin': this.zoom(1.35); break;
        case 'zout': this.zoom(1 / 1.35); break;
        case 'fit': this.fitView(); break;
        case 'snap': { const S = [4, 1, 0.5, 0.25, 0]; this.p.snap = S[(S.indexOf(this.p.snap) + 1) % S.length]; this.updSnap(); break; }
        case 'cfx': if (c) this.clipSheet(t, c); break;
        case 'csplit': if (c) this.splitClip(t, c); break;
        case 'cdup': if (c) this.duplicateClip(t, c); break;
        case 'cdel': if (c) { this.snapshot(); this.deleteClip(t, c); this.updSel(); this.note('Clip deleted. Undo with ↶.'); } break;
        case 'dclose': this.closeDock(); break;
        case 'dfull': this.toggleFocus(); break;
      }
    }
    updTransport() {
      const tb = s => this.el.querySelector(`[data-a=${s}]`);
      tb('play').classList.toggle('on', this.playing); tb('rec').classList.toggle('on', this.recording); tb('loop').classList.toggle('on', this.p.loop.on);
      tb('play').textContent = this.playing ? '❚❚' : '▶'; tb('keys').classList.toggle('on', !this.ui.kb.hidden);
      tb('undo').disabled = !(this.undoStack && this.undoStack.length);
      const focus = this.el.classList.contains('focus');
      this.ui.viewbtn.textContent = focus ? 'Arrange' : 'Plugin'; this.ui.viewbtn.disabled = !this.dockView && !focus;
      this.ui.dfull.textContent = focus ? 'Show arrange' : 'Full screen';
    }
    updSnap() { const L = { 4: 'bar', 1: 'beat', 0.5: '1/8', 0.25: '1/16', 0: 'off' }; this.ui.snapbtn.textContent = 'Snap: ' + L[this.p.snap]; }
    updSel() { this.ui.selbar.classList.toggle('on', !!this.sel.clip); const c = this.sel.clip; if (c) this.ui.selbar.querySelector('[data-a=cfx]').textContent = c.kind === 'midi' ? 'Notes & FX' : c.fx ? 'Effects ◆' : 'Effects'; }
    trackOf(c) { return c ? this.p.tracks.find(t => t.clips.includes(c)) : null; }
    zoom(f, anchorX) { const W = this.ui.cv.clientWidth, ax = anchorX ?? W / 2, b = this.bOf(ax); this.view.ppb = Math.max(3, Math.min(240, this.view.ppb * f)); this.view.scrollBeat = Math.max(0, b - ax / this.view.ppb); this.dirty = true; }
    fitView() { let end = this.barLen() * 4; for (const t of this.p.tracks) for (const c of t.clips) end = Math.max(end, c.startBeat + this.clipBeats(c)); this.view.ppb = Math.max(3, (this.ui.cv.clientWidth - 16) / end); this.view.scrollBeat = 0; this.dirty = true; }
    lockScreen(on) { try { if (on && navigator.wakeLock && !this.wl) navigator.wakeLock.request('screen').then(l => { this.wl = l; l.addEventListener('release', () => { this.wl = null; }); }).catch(() => {}); if (!on && this.wl) { this.wl.release(); this.wl = null; } } catch (e) {} }
    async importFiles(files) {
      for (const f of files) {
        try {
          const buf = await this.ac.decodeAudioData(await f.arrayBuffer());
          const chs = []; for (let i = 0; i < Math.min(2, buf.numberOfChannels); i++) chs.push(Float32Array.from(buf.getChannelData(i)));
          const sid = this.addSource(f.name.replace(/\.[^.]+$/, ''), chs, buf.sampleRate);
          const t = this.sel.track && this.sel.track.kind === 'audio' ? this.sel.track : this.addTrack({ name: f.name.replace(/\.[^.]+$/, '') });
          const snap = this.p.snap || 1; this.snapshot(); const c = this.addAudioClip(t, sid, Math.round(this.secToBeat(this.posSec) / snap) * snap);
          this.sel.clip = c; this.updSel(); this.note(`Imported ${f.name}.`);
        } catch (e) { this.note(`Couldn't decode ${f.name}.`); }
      }
    }

    /* ---------------- undo (clip-level edits, track order) ---------------- */
    snapshot() {
      (this.undoStack = this.undoStack || []).push({
        order: [...this.p.tracks],
        tracks: this.p.tracks.map(t => ({ t, clips: t.clips.map(c => ({ c, s: { startBeat: c.startBeat, lenSec: c.lenSec, offsetSec: c.offsetSec, lenBeats: c.lenBeats, name: c.name, notes: c.notes && c.notes.map(n => ({ ...n })) } })) })),
      });
      if (this.undoStack.length > 60) this.undoStack.shift(); this.updTransport();
    }
    undo() {
      const s = this.undoStack && this.undoStack.pop(); if (!s) { this.note('Nothing to undo.'); return; }
      const keep = new Set(); s.tracks.forEach(({ clips }) => clips.forEach(({ c }) => keep.add(c)));
      for (const t of this.p.tracks) for (const c of t.clips) if (!keep.has(c) && c.fx) this.removeRegionFx(c);   // clips that were added after the snapshot
      this.p.tracks = s.order.filter(t => this.p.tracks.includes(t));
      for (const { t, clips } of s.tracks) {
        if (!this.p.tracks.includes(t)) continue;
        t.clips = clips.map(({ c, s: v }) => { Object.assign(c, v); return c; });
        for (const c of t.clips) {
          if (c._fxSaved && !c.fx) { const sv = c._fxSaved; c._fxSaved = null; this.setRegionFx(c, sv.pluginId, sv.state); }
          else this.clipChanged(c);
        }
      }
      if (this.sel.clip && !this.trackOf(this.sel.clip)) this.sel.clip = null;
      this.renderHeads(); this.updSel(); this.updTransport(); this.dirty = true; this.note('Undone.');
    }
    deleteClip(t, c) {
      if (c.fx) c._fxSaved = { pluginId: c.fx.pluginId, state: c.fx.inst.getState ? c.fx.inst.getState() : null };
      this.removeRegionFx(c); t.clips = t.clips.filter(x => x !== c); if (this.sel.clip === c) this.sel.clip = null; this.dirty = true;
    }
    duplicateClip(t, c) {
      this.snapshot();
      const n = c.kind === 'midi' ? this.addMidiClip(t, c.startBeat + c.lenBeats, c.lenBeats, c.notes.map(x => ({ ...x })), (c.cc || []).map(x => ({ ...x })))
        : this.addAudioClip(t, c.sourceId, c.startBeat + this.clipBeats(c), { offsetSec: c.offsetSec, lenSec: c.lenSec, name: c.name });
      if (c.fx) this.setRegionFx(n, c.fx.pluginId, c.fx.inst.getState ? c.fx.inst.getState() : null);
      this.sel.clip = n; this.updSel(); this.note('Duplicated after the clip' + (c.fx ? ', with its effects.' : '.'));
    }
    splitClip(t, c) {
      const at = this.secToBeat(this.posSec), end = c.startBeat + this.clipBeats(c);
      if (at <= c.startBeat + 0.01 || at >= end - 0.01) { this.note('Move the playhead inside the clip to split it there.'); return; }
      this.snapshot();
      let n;
      if (c.kind === 'midi') {
        const cut = at - c.startBeat;
        n = this.addMidiClip(t, at, c.lenBeats - cut, c.notes.filter(x => x.beat >= cut).map(x => ({ ...x, beat: x.beat - cut })), (c.cc || []).filter(x => x.beat >= cut).map(x => ({ ...x, beat: x.beat - cut })));
        c.notes = c.notes.filter(x => x.beat < cut).map(x => ({ ...x, len: Math.min(x.len, cut - x.beat) })); c.lenBeats = cut;
      } else {
        const cutSec = this.beatToSec(at) - this.beatToSec(c.startBeat);
        n = this.addAudioClip(t, c.sourceId, at, { offsetSec: c.offsetSec + cutSec, lenSec: c.lenSec - cutSec, name: c.name });
        c.lenSec = cutSec;
        if (c.fx) this.setRegionFx(n, c.fx.pluginId, c.fx.inst.getState ? c.fx.inst.getState() : null);
      }
      this.clipChanged(c); this.sel.clip = n; this.updSel(); this.note('Split at the playhead.');
    }

    /* ---------------- sheets (bottom panels) ---------------- */
    openSheet(title, build) {
      const S = this.ui.sheet; S.innerHTML = `<div class="fw-sheethead"><i class="fw-handle"></i><b>${esc(title)}</b><button class="ic" data-close aria-label="Close">✕</button></div><div class="fw-sheetbody"></div>`;
      S.querySelector('[data-close]').onclick = () => this.closeSheet();
      build(S.querySelector('.fw-sheetbody')); S.hidden = false; this.ui.scrim.hidden = false; this.sheetAt = performance.now();
      requestAnimationFrame(() => S.classList.add('in'));
      // swipe down on the header to close
      const h = S.querySelector('.fw-sheethead'); let y0 = null;
      h.onpointerdown = e => { if (e.target.closest('button')) return; y0 = e.clientY; h.setPointerCapture(e.pointerId); };
      h.onpointermove = e => { if (y0 != null) S.style.transform = `translateY(${Math.max(0, e.clientY - y0)}px)`; };
      h.onpointerup = e => { if (y0 != null && e.clientY - y0 > 70) this.closeSheet(); S.style.transform = ''; y0 = null; };
    }
    closeSheet() { const S = this.ui.sheet; S.classList.remove('in'); S.hidden = true; this.ui.scrim.hidden = true; S.innerHTML = ''; }
    sheetGroup(body, title) { const g = $('div', 'fw-sg'); if (title) g.append($('div', 'fw-sgt', esc(title))); body.append(g); return g; }
    sheetBtn(g, label, fn, cls = '', sub = '') { const b = $('button', 'fw-row ' + cls, `<span>${esc(label)}</span>${sub ? `<small>${esc(sub)}</small>` : ''}`); b.onclick = () => fn(b); g.append(b); return b; }
    clipSheet(t, c) {
      this.sel.clip = c; this.sel.track = t; this.updSel(); this.renderHeads(); this.dirty = true;
      this.openSheet(c.name, body => {
        const fx = this.sheetGroup(body, c.kind === 'midi' ? 'Instrument' : 'Region effects');
        if (c.kind === 'audio') {
          const list = [...plugins.values()].filter(p => (p.kinds || []).includes('regionfx'));
          if (!list.length) fx.append($('div', 'fw-lbl', 'No Region FX plugins registered.'));
          for (const p of list) {
            if (c.fx && c.fx.pluginId === p.id) {
              const st = c.fx.inst.status ? c.fx.inst.status() : null;
              this.sheetBtn(fx, `Open ${p.name}`, () => { this.closeSheet(); this.openDock(c.fx.inst, `${c.name} · ${p.name}`, t); }, 'acc', st ? st.text : '');
              this.sheetBtn(fx, `Open ${p.name} full screen`, () => { this.closeSheet(); this.openDock(c.fx.inst, `${c.name} · ${p.name}`, t); this.toggleFocus(true); });
              this.sheetBtn(fx, `Remove ${p.name}`, () => { this.closeSheet(); this.removeRegionFx(c); this.updSel(); this.note(`${p.name} removed.`); }, 'danger');
            } else this.sheetBtn(fx, `Add ${p.name}`, () => { this.closeSheet(); const inst = this.setRegionFx(c, p.id); this.updSel(); this.openDock(inst, `${c.name} · ${p.name}`, t); }, 'acc', 'as Region FX on this clip');
          }
        } else {
          if (t.inst) { const nm = plugins.get(t.inst.pluginId)?.name; this.sheetBtn(fx, `Open ${nm}`, () => { this.closeSheet(); this.openDock(t.inst.inst, `${t.name} · ${nm}`, t); }, 'acc'); this.sheetBtn(fx, `Open ${nm} full screen`, () => { this.closeSheet(); this.openDock(t.inst.inst, `${t.name} · ${nm}`, t); this.toggleFocus(true); }); }
          else this.sheetBtn(fx, 'Choose an instrument', () => { this.closeSheet(); this.pickInstrument(t); }, 'acc');
          this.sheetBtn(fx, 'Edit notes', () => { this.closeSheet(); this.openRoll(t, c); });
        }
        const cl = this.sheetGroup(body, 'Clip');
        const nm = $('label', 'fw-field', `<span>Name</span><input type="text" value="${esc(c.name)}">`); nm.querySelector('input').onchange = e => { c.name = e.target.value || c.name; this.dirty = true; }; cl.append(nm);
        if (c.kind === 'midi') {
          const ln = $('label', 'fw-field', `<span>Length</span><select>${[1, 2, 4, 8, 16, 32].map(b => `<option value="${b * this.barLen()}" ${Math.abs(b * this.barLen() - c.lenBeats) < 1e-6 ? 'selected' : ''}>${b} bar${b > 1 ? 's' : ''}</option>`).join('')}</select>`);
          ln.querySelector('select').onchange = e => { this.snapshot(); c.lenBeats = +e.target.value; this.dirty = true; }; cl.append(ln);
        }
        const row = $('div', 'fw-rowgrid'); cl.append(row);
        this.sheetBtn(row, 'Split at playhead', () => { this.closeSheet(); this.splitClip(t, c); });
        this.sheetBtn(row, 'Duplicate', () => { this.closeSheet(); this.duplicateClip(t, c); });
        this.sheetBtn(row, 'Loop this clip', () => { this.closeSheet(); this.p.loop = { on: true, start: c.startBeat, end: c.startBeat + this.clipBeats(c) }; this.posSec = this.beatToSec(c.startBeat); this.updTransport(); this.dirty = true; });
        this.sheetBtn(row, 'Delete', () => { this.closeSheet(); this.snapshot(); this.deleteClip(t, c); this.updSel(); this.note('Clip deleted. Undo with ↶.'); }, 'danger');
      });
    }
    trackSheet(t) {
      this.sel.track = t; this.renderHeads();
      this.openSheet(t.name, body => {
        const g = this.sheetGroup(body);
        const nm = $('label', 'fw-field', `<span>Name</span><input type="text" value="${esc(t.name)}">`); nm.querySelector('input').onchange = e => { t.name = e.target.value || t.name; this.renderHeads(); }; g.append(nm);
        const vol = $('label', 'fw-field', `<span>Volume <b>${t.vol} dB</b></span><input type="range" min="-40" max="6" step="0.5" value="${t.vol}">`);
        vol.querySelector('input').oninput = e => { t.vol = +e.target.value; vol.querySelector('b').textContent = t.vol + ' dB'; this.renderHeads(); }; g.append(vol);
        const pan = $('label', 'fw-field', `<span>Pan <b>${Math.round(t.pan * 100)}</b></span><input type="range" min="-1" max="1" step="0.01" value="${t.pan}">`);
        pan.querySelector('input').oninput = e => { t.pan = +e.target.value; pan.querySelector('b').textContent = Math.round(t.pan * 100); }; g.append(pan);
        const tg = $('div', 'fw-rowgrid'); g.append(tg);
        const tog = (k, l) => { const b = this.sheetBtn(tg, l, () => { if (k === 'arm') { const v = !t.arm; this.p.tracks.forEach(x => x.arm = false); t.arm = v; } else t[k] = !t[k]; b.classList.toggle('on', !!t[k]); this.renderHeads(); }); b.classList.toggle('on', !!t[k]); };
        tog('mute', 'Mute'); tog('solo', 'Solo'); if (t.kind === 'instrument') tog('arm', 'Arm for MIDI');
        if (t.kind === 'instrument') {
          const ig = this.sheetGroup(body, 'Instrument');
          if (t.inst) { const n = plugins.get(t.inst.pluginId)?.name; this.sheetBtn(ig, `Open ${n}`, () => { this.closeSheet(); this.openDock(t.inst.inst, `${t.name} · ${n}`, t); }, 'acc');
            this.sheetBtn(ig, `Open ${n} full screen`, () => { this.closeSheet(); this.openDock(t.inst.inst, `${t.name} · ${n}`, t); this.toggleFocus(true); }); }
          this.sheetBtn(ig, t.inst ? 'Replace instrument' : 'Choose an instrument', () => { this.closeSheet(); this.pickInstrument(t); });
          this.sheetBtn(ig, 'New MIDI clip at playhead', () => { this.closeSheet(); const L = this.barLen(); this.snapshot(); const c = this.addMidiClip(t, Math.floor(this.secToBeat(this.posSec) / L) * L, L); this.openRoll(t, c); });
        }
        const cg = this.sheetGroup(body, 'Colour'), sw = $('div', 'fw-swatches'); cg.append(sw);
        COLORS.forEach(col => { const b = $('button', col === t.color ? 'on' : ''); b.style.background = col; b.setAttribute('aria-label', 'Colour ' + col); b.onclick = () => { t.color = col; sw.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); this.renderHeads(); this.dirty = true; }; sw.append(b); });
        const og = this.sheetGroup(body, 'Track'), orow = $('div', 'fw-rowgrid'); og.append(orow);
        const i = this.p.tracks.indexOf(t);
        this.sheetBtn(orow, 'Move up', () => { if (i > 0) { this.snapshot(); this.p.tracks.splice(i, 1); this.p.tracks.splice(i - 1, 0, t); this.renderHeads(); this.dirty = true; } this.closeSheet(); });
        this.sheetBtn(orow, 'Move down', () => { if (i < this.p.tracks.length - 1) { this.snapshot(); this.p.tracks.splice(i, 1); this.p.tracks.splice(i + 1, 0, t); this.renderHeads(); this.dirty = true; } this.closeSheet(); });
        const del = this.sheetBtn(og, 'Delete track', () => { if (!del.dataset.sure) { del.dataset.sure = 1; del.querySelector('span').textContent = 'Tap again to delete (can’t be undone)'; return; } this.closeSheet(); this.deleteTrack(t); }, 'danger');
      });
    }
    deleteTrack(t) {
      if (this.dockView && this.dockView.track === t) this.closeDock();
      [...t.clips].forEach(c => this.removeRegionFx(c)); if (t.inst) t.inst.inst.dispose && t.inst.inst.dispose();
      this.p.tracks = this.p.tracks.filter(x => x !== t); if (this.sel.track === t) this.sel.track = null; if (this.sel.clip && !this.trackOf(this.sel.clip)) this.sel.clip = null;
      (this.undoStack || []).length = 0; this.renderHeads(); this.updSel(); this.updTransport(); this.dirty = true; this.note('Track deleted.');
    }
    addTrackSheet() {
      this.openSheet('Add', body => {
        const g = this.sheetGroup(body);
        this.sheetBtn(g, 'Audio track', () => { this.closeSheet(); this.addTrack({ kind: 'audio' }); this.scrollToTrack(this.p.tracks.length - 1); });
        this.sheetBtn(g, 'Instrument track', () => { this.closeSheet(); const t = this.addTrack({ kind: 'instrument' }); this.scrollToTrack(this.p.tracks.length - 1); this.pickInstrument(t); });
        this.sheetBtn(g, 'Import audio file…', () => { this.closeSheet(); this.ui.file.click(); }, '', 'onto the selected audio track, at the playhead');
      });
    }
    menuSheet() {
      this.openSheet(this.title, body => {
        const g = this.sheetGroup(body, 'Project');
        const tm = $('label', 'fw-field', `<span>Tempo map <small>bar:bpm, e.g. 1:120, 9:96</small></span><input type="text" value="${esc(this.tempoText())}" inputmode="text">`);
        tm.querySelector('input').onchange = e => { if (!this.setTempoMap(e.target.value)) { e.target.value = this.tempoText(); this.note('Tempo map not understood.'); } else this.note('Tempo map set.'); }; g.append(tm);
        const bpm = $('div', 'fw-rowgrid'); g.append(bpm);
        [-5, -1, 1, 5].forEach(d => this.sheetBtn(bpm, (d > 0 ? '+' : '') + d + ' bpm', () => { this.p.tempo.forEach(x => x.bpm = Math.max(20, Math.min(400, x.bpm + d))); this.broadcast({ type: 'tempo' }); tm.querySelector('input').value = this.tempoText(); this.dirty = true; }));
        const ts = $('label', 'fw-field', `<span>Time signature</span><select>${['4/4', '3/4', '5/4', '6/8', '7/8'].map(s => `<option ${s === this.p.tsNum + '/' + this.p.tsDen ? 'selected' : ''}>${s}</option>`).join('')}</select>`);
        ts.querySelector('select').onchange = e => { const [a, b] = e.target.value.split('/').map(Number); this.p.tsNum = a; this.p.tsDen = b; this.broadcast({ type: 'tempo' }); this.dirty = true; }; g.append(ts);
        const ag = this.sheetGroup(body, 'Tracks'); const ar = $('div', 'fw-rowgrid'); ag.append(ar);
        this.sheetBtn(ar, 'Audio track', () => { this.closeSheet(); this.addTrack({ kind: 'audio' }); });
        this.sheetBtn(ar, 'Instrument track', () => { this.closeSheet(); const t = this.addTrack({ kind: 'instrument' }); this.pickInstrument(t); });
        this.sheetBtn(ag, 'Import audio file…', () => { this.closeSheet(); this.ui.file.click(); });
        const vg = this.sheetGroup(body, 'View'), vr = $('div', 'fw-rowgrid'); vg.append(vr);
        this.sheetBtn(vr, 'Fit project', () => { this.closeSheet(); this.fitView(); });
        this.sheetBtn(vr, this.ui.kb.hidden ? 'Show keyboard' : 'Hide keyboard', () => { this.closeSheet(); this.action('keys'); });
        this.sheetBtn(vr, 'Taller tracks', () => { this.view.th = Math.min(140, this.view.th + 14); this.renderHeads(); this.dirty = true; });
        this.sheetBtn(vr, 'Shorter tracks', () => { this.view.th = Math.max(46, this.view.th - 14); this.renderHeads(); this.dirty = true; });
        const hg = this.sheetGroup(body, 'Gestures');
        hg.append($('div', 'fw-help', `<p><b>Tap</b> selects. <b>Double-tap</b> a clip for its effects, or a track name for volume, pan, instrument and colour.</p>
          <p><b>Drag</b> empty space to scroll. <b>Pinch</b> to zoom. <b>Long-press</b> a clip to pick it up, then drag; a selected clip drags straight away. Drag the bar on its right edge to resize.</p>
          <p><b>Ruler:</b> drag to scrub; long-press then drag to set the loop. <b>Track names:</b> drag the ≡ grip to reorder.</p>
          <p>Desktop: Space plays, keys A–L play notes, Z/X change octave, Ctrl+wheel zooms.</p>`));
        const mg = this.sheetGroup(body, 'MIDI'); mg.append($('div', 'fw-lbl', esc(this.ui.midi.textContent)));
      });
    }
    pickInstrument(t) {
      const list = [...plugins.values()].filter(p => (p.kinds || []).includes('instrument'));
      const go = p => { const inst = this.setInstrument(t, p.id); this.openDock(inst, `${t.name} · ${p.name}`, t); };
      if (list.length === 1) { go(list[0]); return; }
      this.openSheet('Choose an instrument', body => { const g = this.sheetGroup(body); list.forEach(p => this.sheetBtn(g, p.name, () => { this.closeSheet(); go(p); })); });
    }

    /* ---------------- track headers (DOM) ---------------- */
    renderHeads() {
      const H = this.ui.heads; if (!H) return; H.innerHTML = '';
      this.p.tracks.forEach((t, i) => {
        const d = $('div', 'fw-head' + (this.sel.track === t ? ' sel' : '') + (this.dragTrack === t ? ' lift' : ''));
        d.style.top = (this.view.rh + i * this.view.th - this.view.scrollY) + 'px'; d.style.height = this.view.th + 'px'; d.style.setProperty('--c', t.color);
        const instName = t.inst ? plugins.get(t.inst.pluginId)?.name : '';
        d.innerHTML = `<div class="r1"><span class="grip" aria-label="Drag to reorder">≡</span><span class="nm">${esc(t.name)}</span></div>
          <div class="r2"><button data-h="m" class="${t.mute ? 'on' : ''}" aria-label="Mute">M</button><button data-h="s" class="${t.solo ? 'on' : ''}" aria-label="Solo">S</button>${t.kind === 'instrument' ? `<button data-h="arm" class="${t.arm ? 'on rec' : ''}" aria-label="Arm">●</button><button data-h="inst" class="slot" aria-label="Open instrument">${t.inst ? '◆' : '+'}</button>` : ''}</div>
          <div class="vu"><i style="width:${Math.min(100, t.peak * 100)}%"></i></div>`;
        d.title = t.kind === 'instrument' ? `${t.name} · ${instName || 'no instrument'}` : t.name;
        d.addEventListener('click', e => {
          const h = e.target.closest('[data-h]')?.dataset.h;
          if (h === 'm') t.mute = !t.mute; else if (h === 's') t.solo = !t.solo; else if (h === 'arm') { const v = !t.arm; this.p.tracks.forEach(x => x.arm = false); t.arm = v; }
          else if (h === 'inst') { if (t.inst) this.openDock(t.inst.inst, `${t.name} · ${instName}`, t); else this.pickInstrument(t); return; }
          else return;
          this.renderHeads();
        });
        // tap / double-tap / drag-to-reorder on the head
        d.addEventListener('pointerdown', e => {
          if (e.target.closest('button')) return;
          const now = performance.now(), grip = e.target.closest('.grip');
          if (!grip && this.lastHeadTap && this.lastHeadTap.t === t && now - this.lastHeadTap.at < 330) { this.lastHeadTap = null; this.trackSheet(t); return; }
          this.lastHeadTap = { t, at: now }; this.sel.track = t; H.querySelectorAll('.fw-head').forEach(x => x.classList.toggle('sel', x === d));
          if (!grip) return;
          e.preventDefault(); this.snapshot(); this.dragTrack = t; d.classList.add('lift'); navigator.vibrate && navigator.vibrate(8);
          const top = H.getBoundingClientRect().top;
          const mv = ev => { const idx = Math.max(0, Math.min(this.p.tracks.length - 1, Math.floor((ev.clientY - top - this.view.rh + this.view.scrollY) / this.view.th)));
            const cur = this.p.tracks.indexOf(t); if (idx !== cur) { this.p.tracks.splice(cur, 1); this.p.tracks.splice(idx, 0, t); this.layoutHeads(); this.dirty = true; } };
          const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); this.dragTrack = null; this.renderHeads(); };
          addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
        });
        d._t = t; H.append(d);
      });
      this.updTransport();
    }
    layoutHeads() { this.ui.heads.querySelectorAll('.fw-head').forEach(d => { const i = this.p.tracks.indexOf(d._t); d.style.top = (this.view.rh + i * this.view.th - this.view.scrollY) + 'px'; }); }
    scrollToTrack(i) { const H = this.ui.cv.clientHeight - this.view.rh; const y = i * this.view.th; if (y < this.view.scrollY || y + this.view.th > this.view.scrollY + H) this.view.scrollY = Math.max(0, y - H + this.view.th); this.layoutHeads(); this.dirty = true; }
    bindGrip() {
      const g = this.ui.grip;
      g.addEventListener('pointerdown', e => { e.preventDefault(); g.setPointerCapture(e.pointerId); const y0 = e.clientY, h0 = this.arrH;
        g.onpointermove = ev => { this.arrH = Math.max(140, Math.min(innerHeight * 0.9, h0 + ev.clientY - y0)); this.el.style.setProperty('--arrH', this.arrH + 'px'); this.dirty = true; };
        g.onpointerup = () => { g.onpointermove = null; }; });
    }

    /* ---------------- dock: plugin editor or piano roll, full page width ---------------- */
    openDock(inst, title, track) {
      this.closeDock(true); const D = this.ui.dock; D.hidden = false;
      this.ui.dtitle.textContent = title; this.ui.dsub.textContent = '';
      this.dockView = { inst, track }; if (inst && inst.openEditor) inst.openEditor(this.ui.dbody);
      this.updTransport(); this.dirty = true;
      requestAnimationFrame(() => D.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
    closeDock(keep) {
      if (this.dockView) { if (this.dockView.inst && this.dockView.inst.closeEditor) this.dockView.inst.closeEditor(); if (this.dockView.roll) this.dockView.roll.destroy(); }
      this.dockView = null; this.ui.dbody.innerHTML = '';
      if (!keep) { this.ui.dock.hidden = true; this.toggleFocus(false); scrollTo({ top: 0, behavior: 'smooth' }); }
      this.updTransport(); this.dirty = true;
    }
    toggleFocus(on) {
      const f = on ?? !this.el.classList.contains('focus');
      if (f && !this.dockView) return;
      this.el.classList.toggle('focus', f); this.updTransport(); this.dirty = true;
      requestAnimationFrame(() => { if (f) scrollTo({ top: 0 }); else if (this.dockView) this.ui.arr.scrollIntoView({ block: 'start' }); });
    }
    openRoll(t, c) {
      this.closeDock(true); this.ui.dock.hidden = false; this.ui.dtitle.textContent = `Notes · ${t.name}`; this.ui.dsub.textContent = '';
      this.dockView = { roll: new PianoRoll(this, t, c, this.ui.dbody), track: t }; this.updTransport();
      requestAnimationFrame(() => this.ui.dock.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }

    /* ---------------- arrange canvas ---------------- */
    xOf(b) { return (b - this.view.scrollBeat) * this.view.ppb; }
    bOf(x) { return x / this.view.ppb + this.view.scrollBeat; }
    snapB(b) { const s = this.p.snap; return s ? Math.round(b / s) * s : b; }
    clipBeats(c) { return c.kind === 'midi' ? c.lenBeats : this.secToBeat(this.beatToSec(c.startBeat) + c.lenSec) - c.startBeat; }
    maxScrollY() { return Math.max(0, this.p.tracks.length * this.view.th - (this.ui.cv.clientHeight - this.view.rh) + 24); }
    hit(x, y, touch) {
      const ti = Math.floor((y - this.view.rh + this.view.scrollY) / this.view.th), t = this.p.tracks[ti]; if (!t || y < this.view.rh) return { t: null };
      const ty = this.view.rh + ti * this.view.th - this.view.scrollY;
      for (const c of [...t.clips].reverse()) {
        const x0 = this.xOf(c.startBeat), x1 = this.xOf(c.startBeat + this.clipBeats(c)), edge = c === this.sel.clip ? (touch ? 26 : 9) : 7;
        if (x >= x0 && x <= x1 + (c === this.sel.clip ? edge * 0.6 : 0)) return { t, c, edge: x > x1 - edge, ty };
      }
      return { t, ty };
    }
    bindTimeline() {
      const cv = this.ui.cv, pts = new Map(); let g = null, lp = null;
      const loc = e => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
      const clearLP = () => { if (lp) { clearTimeout(lp); lp = null; } };
      cv.addEventListener('pointerdown', e => {
        if (e.button === 2) return;
        cv.setPointerCapture(e.pointerId); const p = loc(e); pts.set(e.pointerId, p);
        if (pts.size === 2) {   // pinch / two-finger pan
          clearLP(); if (g && (g.type === 'move' || g.type === 'resize') && g.moved) this.clipChanged(g.c);
          const [a, b] = [...pts.values()]; g = { type: 'pinch', d0: Math.max(20, Math.abs(a.x - b.x)), ppb0: this.view.ppb, mb: this.bOf((a.x + b.x) / 2), my0: (a.y + b.y) / 2, sy0: this.view.scrollY }; return;
        }
        if (pts.size > 2) return;
        const touch = e.pointerType !== 'mouse', now = performance.now();
        const dbl = this.lastTap && now - this.lastTap.at < 330 && Math.hypot(p.x - this.lastTap.x, p.y - this.lastTap.y) < 30;
        if (dbl) { this.lastTap = null; g = null; this.onDoubleTap(p.x, p.y); return; }
        if (p.y < this.view.rh) {
          g = { type: 'seek' }; this.posSec = this.beatToSec(this.snapB(Math.max(0, this.bOf(p.x)))); this.dirty = true;
          lp = setTimeout(() => { lp = null; const b = this.snapB(Math.max(0, this.bOf(p.x))); g = { type: 'loop', b0: b }; this.p.loop = { on: true, start: b, end: b + (this.p.snap || 1) }; this.updTransport(); navigator.vibrate && navigator.vibrate(12); this.note('Drag to set the loop.'); this.dirty = true; }, 450);
          return;
        }
        const h = this.hit(p.x, p.y, touch);
        g = { type: 'pending', x0: p.x, y0: p.y, h, sb: this.view.scrollBeat, sy: this.view.scrollY, touch, at: now };
        if (h.c && h.c === this.sel.clip) { g.selPress = true; if (h.edge) this.beginEdit(g, 'resize'); }
        else if (h.c) lp = setTimeout(() => { lp = null; if (g && g.type === 'pending') { this.sel.clip = h.c; this.sel.track = h.t; this.updSel(); this.renderHeads(); this.beginEdit(g, 'move'); navigator.vibrate && navigator.vibrate(12); this.dirty = true; } }, 380);
        if (!touch && h.c) { this.sel.clip = h.c; this.sel.track = h.t; this.updSel(); this.renderHeads(); g.selPress = true; if (h.edge) this.beginEdit(g, 'resize'); this.dirty = true; }  // mouse: select on press
      });
      cv.addEventListener('pointermove', e => {
        const p = loc(e);
        if (!pts.has(e.pointerId)) { if (e.pointerType === 'mouse') { const h = this.hit(p.x, p.y); cv.style.cursor = h.c ? (h.edge && h.c === this.sel.clip ? 'ew-resize' : 'grab') : p.y < this.view.rh ? 'text' : 'default'; } return; }
        pts.set(e.pointerId, p); if (!g) return;
        if (g.type === 'pinch') { const [a, b] = [...pts.values()]; if (!b) return; const d = Math.max(20, Math.abs(a.x - b.x)), mx = (a.x + b.x) / 2;
          this.view.ppb = Math.max(3, Math.min(240, g.ppb0 * d / g.d0)); this.view.scrollBeat = Math.max(0, g.mb - mx / this.view.ppb);
          this.view.scrollY = Math.max(0, Math.min(this.maxScrollY(), g.sy0 - ((a.y + b.y) / 2 - g.my0))); this.layoutHeads(); this.dirty = true; return; }
        if (g.type === 'seek') { if (Math.abs(p.x - (g.lx ?? p.x)) > 4) clearLP(); g.lx = g.lx ?? p.x; this.posSec = this.beatToSec(this.snapB(Math.max(0, this.bOf(p.x)))); this.dirty = true; return; }
        if (g.type === 'loop') { const b = this.snapB(Math.max(0, this.bOf(p.x))); this.p.loop.start = Math.min(g.b0, b); this.p.loop.end = Math.max(g.b0 + (this.p.snap || 0.25), b); this.dirty = true; return; }
        const dx = p.x - g.x0, dy = p.y - g.y0;
        if (g.type === 'pending' && Math.hypot(dx, dy) > 8) { clearLP(); if (g.selPress) this.beginEdit(g, 'move'); else g.type = 'pan'; }
        if (g.type === 'pan') { this.view.scrollBeat = Math.max(0, g.sb - dx / this.view.ppb); this.view.scrollY = Math.max(0, Math.min(this.maxScrollY(), g.sy - dy)); this.layoutHeads(); this.dirty = true; return; }
        if (g.type === 'move' || g.type === 'resize') {
          const c = g.c, db = dx / this.view.ppb; g.moved = true;
          if (g.type === 'resize') {
            if (c.kind === 'midi') c.lenBeats = Math.max(this.p.snap || 0.25, this.snapB(g.len + db));
            else { const s = this.p.sources.get(c.sourceId), maxL = s.channels[0].length / s.sr - c.offsetSec, endB = this.snapB(c.startBeat + g.lenB + db);
              c.lenSec = Math.max(0.05, Math.min(maxL, this.beatToSec(endB) - this.beatToSec(c.startBeat))); }
          } else {
            c.startBeat = Math.max(0, this.snapB(g.start + db));
            const h = this.hit(p.x, p.y); if (h.t && h.t !== g.t && h.t.kind === g.t.kind) { g.t.clips = g.t.clips.filter(x => x !== c); h.t.clips.push(c); g.t = h.t; this.sel.track = h.t; }
            // auto-scroll near the edges while dragging
            const W = cv.clientWidth; if (p.x > W - 30) { this.view.scrollBeat += 0.25; g.start += 0.25; } else if (p.x < 30 && this.view.scrollBeat > 0) { this.view.scrollBeat = Math.max(0, this.view.scrollBeat - 0.25); g.start -= 0.25; }
          }
          this.dirty = true;
        }
      });
      const end = e => {
        pts.delete(e.pointerId); clearLP();
        if (!g) return;
        if (g.type === 'pinch') { if (pts.size === 0) g = null; return; }
        if (g.type === 'pending') {   // a tap
          const h = g.h; this.sel.clip = h.c || null; if (h.t) this.sel.track = h.t; this.updSel(); this.renderHeads(); this.dirty = true;
          const p = loc(e); this.lastTap = { at: performance.now(), x: p.x, y: p.y };
        }
        if ((g.type === 'move' || g.type === 'resize') && g.moved) { this.clipChanged(g.c); this.renderHeads(); }
        else if ((g.type === 'move' || g.type === 'resize') && !g.moved) this.undoStack && this.undoStack.pop();
        if (g.type === 'seek') { const p = loc(e); this.lastTap = { at: performance.now(), x: p.x, y: p.y }; }
        g = null; this.updTransport();
      };
      cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
      cv.addEventListener('contextmenu', e => { e.preventDefault(); const r = cv.getBoundingClientRect(), h = this.hit(e.clientX - r.left, e.clientY - r.top); if (h.c) this.clipSheet(h.t, h.c); else if (h.t) this.trackSheet(h.t); });
      cv.addEventListener('wheel', e => {
        e.preventDefault(); const r = cv.getBoundingClientRect();
        if (e.ctrlKey) this.zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left);
        else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) this.view.scrollBeat = Math.max(0, this.view.scrollBeat + (e.deltaX || e.deltaY) / this.view.ppb);
        else { this.view.scrollY = Math.max(0, Math.min(this.maxScrollY(), this.view.scrollY + e.deltaY)); this.layoutHeads(); }
        this.dirty = true;
      }, { passive: false });
    }
    beginEdit(g, type) {
      const c = g.h.c; this.snapshot();
      Object.assign(g, { type, c, t: g.h.t, start: c.startBeat, len: c.kind === 'midi' ? c.lenBeats : c.lenSec, lenB: this.clipBeats(c), moved: false });
    }
    onDoubleTap(x, y) {
      if (y < this.view.rh) { this.p.loop.on = !this.p.loop.on; this.updTransport(); this.dirty = true; this.note(this.p.loop.on ? 'Loop on.' : 'Loop off.'); return; }
      const h = this.hit(x, y, true);
      if (h.c) { this.clipSheet(h.t, h.c); return; }
      if (h.t && h.t.kind === 'instrument') { const L = this.barLen(); this.snapshot(); const c = this.addMidiClip(h.t, Math.max(0, Math.floor(this.bOf(x) / L) * L), L); this.sel.clip = c; this.updSel(); this.openRoll(h.t, c); return; }
      if (h.t) this.trackSheet(h.t);
    }
    sourcePeaks(id) {
      if (this.peaks.has(id)) return this.peaks.get(id);
      const s = this.p.sources.get(id), step = 256, c = s.channels[0], n = Math.ceil(c.length / step), mn = new Float32Array(n), mx = new Float32Array(n);
      for (let i = 0; i < n; i++) { let a = 0, b = 0; for (let k = i * step; k < Math.min(c.length, (i + 1) * step); k++) { const v = c[k]; if (v < a) a = v; if (v > b) b = v; } mn[i] = a; mx[i] = b; }
      const p = { step, mn, mx }; this.peaks.set(id, p); return p;
    }
    draw() {
      const cv = this.ui.cv, W = cv.clientWidth, H = cv.clientHeight, dpr = devicePixelRatio || 1; if (!W || !H) return;
      if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
      const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
      const v = this.view, L = this.barLen(), small = this.isPhone();
      this.p.tracks.forEach((t, i) => { const y = v.rh + i * v.th - v.scrollY; g.fillStyle = this.sel.track === t ? '#1f2328' : i % 2 ? '#1a1c20' : '#17191c'; g.fillRect(0, y, W, v.th); g.fillStyle = '#2a2e35'; g.fillRect(0, y + v.th - 1, W, 1); });
      const bEnd = this.bOf(W);
      const step = v.ppb < 6 ? L * 4 : v.ppb < 14 ? L : 1;
      for (let b = Math.floor(v.scrollBeat / step) * step; b <= bEnd; b += step) { const x = Math.round(this.xOf(b)) + .5; g.fillStyle = b % L === 0 ? '#2f343c' : '#212429'; g.fillRect(x, v.rh, 1, H); }
      if (this.p.loop.on) { const x0 = this.xOf(this.p.loop.start), x1 = this.xOf(this.p.loop.end); g.fillStyle = '#4fb3a914'; g.fillRect(x0, v.rh, x1 - x0, H); }
      this.p.tracks.forEach((t, i) => {
        const y = v.rh + i * v.th - v.scrollY + 3, h = v.th - 7; if (y > H || y + h < v.rh) return;
        for (const c of t.clips) {
          const x0 = this.xOf(c.startBeat), x1 = this.xOf(c.startBeat + this.clipBeats(c)); if (x1 < 0 || x0 > W) continue;
          const sel = this.sel.clip === c;
          g.fillStyle = t.color + (sel ? '55' : c.kind === 'midi' ? '30' : '3c'); g.strokeStyle = sel ? '#f2c14e' : t.color; g.lineWidth = sel ? 2 : 1;
          g.beginPath(); g.roundRect(x0, y, Math.max(2, x1 - x0), h, 5); g.fill(); g.stroke();
          g.save(); g.beginPath(); g.rect(x0, y, x1 - x0, h); g.clip();
          const top = c.fx ? 34 : 18;
          if (c.kind === 'audio') {
            const pk = this.sourcePeaks(c.sourceId), s = this.p.sources.get(c.sourceId), mid = y + (h + top) / 2, amp = Math.max(4, (h - top - 4) / 2);
            g.fillStyle = t.color + 'cc';
            for (let x = Math.max(0, Math.floor(x0)); x < Math.min(W, x1); x++) {
              const sec = this.beatToSec(this.bOf(x)) - this.beatToSec(c.startBeat) + c.offsetSec, k = Math.floor(sec * s.sr / pk.step);
              if (k < 0 || k >= pk.mn.length) continue; g.fillRect(x, mid + pk.mn[k] * amp, 1, Math.max(1, (pk.mx[k] - pk.mn[k]) * amp));
            }
          } else {
            g.fillStyle = t.color; const ps = c.notes.map(n => n.pitch), lo = Math.min(...ps, 60), hi = Math.max(...ps, 72), ny = p => y + top + (h - top - 6) * (1 - (p - lo) / Math.max(1, hi - lo));
            for (const n of c.notes) { if (n.beat >= c.lenBeats) continue; g.fillRect(this.xOf(c.startBeat + n.beat), ny(n.pitch) - 1.5, Math.max(2, Math.min(n.len, c.lenBeats - n.beat) * v.ppb - 1), 3); }
          }
          g.font = `600 ${small ? 11 : 11}px system-ui`;
          if (c.fx) {
            const st = c.fx.inst.status ? c.fx.inst.status() : null, txt = '◆ ' + (plugins.get(c.fx.pluginId)?.name || 'FX') + (st && st.text && !small ? ' · ' + st.text : st && st.cls === 'busy' ? ' …' : st && st.cls === 'err' ? ' ⚠' : '');
            const tw = Math.min(g.measureText(txt).width + 12, x1 - x0 - 2); g.fillStyle = '#0d0f12dd'; g.fillRect(x0 + 1, y + 1, tw, 16);
            if (st && st.progress != null && st.progress < 1) { g.fillStyle = '#f2c14e88'; g.fillRect(x0 + 1, y + 15, tw * st.progress, 2); }
            g.fillStyle = st && st.cls === 'err' ? '#ff8f8f' : '#f2c14e'; g.fillText(txt, x0 + 7, y + 13);
          }
          g.fillStyle = '#e8ebef'; g.fillText(c.name, x0 + 6, c.fx ? y + 29 : y + 13);
          g.restore();
          if (sel) { g.fillStyle = '#f2c14e'; g.beginPath(); g.roundRect(x1 - 5, y + h / 2 - 14, 8, 28, 4); g.fill(); g.fillStyle = '#1a1c20'; g.fillRect(x1 - 2, y + h / 2 - 7, 2, 14); }
        }
      });
      g.fillStyle = '#23262c'; g.fillRect(0, 0, W, v.rh); g.fillStyle = '#111'; g.fillRect(0, v.rh - 1, W, 1);
      g.font = '11px system-ui'; const lstep = v.ppb * L < 22 ? 4 : v.ppb * L < 40 ? 2 : 1;
      for (let b = Math.floor(v.scrollBeat / L) * L; b <= bEnd; b += L) { const x = this.xOf(b), bar = b / L + 1; g.fillStyle = '#9aa1ab'; g.fillRect(x, 14, 1, v.rh - 14); if ((bar - 1) % lstep === 0) g.fillText(String(bar), x + 3, 12); }
      for (const t of this.p.tempo) { const x = this.xOf(t.beat); if (x < -40 || x > W) continue; g.fillStyle = '#d9825b'; g.fillText(`♩${t.bpm}`, x + 3, v.rh - 4); }
      if (this.p.loop.on) { const x0 = this.xOf(this.p.loop.start), x1 = this.xOf(this.p.loop.end); g.fillStyle = '#4fb3a9'; g.fillRect(x0, v.rh - 5, x1 - x0, 4); }
      const px = this.xOf(this.secToBeat(this.posSec)); g.fillStyle = this.recording ? '#e5484d' : '#ffffff'; g.fillRect(Math.round(px), 0, 1.5, H);
      g.beginPath(); g.moveTo(px - 6, 0); g.lineTo(px + 7, 0); g.lineTo(px + .5, 8); g.fill();
      if (!this.p.tracks.length) { g.fillStyle = '#8b929c'; g.font = '14px system-ui'; g.fillText('No tracks yet. Tap ＋ Track.', 16, v.rh + 36); }
    }
    frame() {
      let n = 0;
      const step = () => {
        if (this.playing) { this.dirty = true; const px = this.xOf(this.secToBeat(this.posSec)), W = this.ui.cv.clientWidth; if (px > W * 0.88 || px < 0) this.view.scrollBeat = Math.max(0, this.secToBeat(this.posSec) - (W * 0.1) / this.view.ppb); }
        for (const t of this.p.tracks) for (const c of t.clips) if (c.fx && c.fx.inst.status) { const s = c.fx.inst.status(); if (s && s.progress != null && s.progress < 1) this.dirty = true; }
        if (this.dirty) { this.dirty = false; this.draw(); const s = this.posSec; this.ui.pos.textContent = this.posTime ? `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}` : this.fmtPos(s); }
        if (++n % 4 === 0) {   // meters at 15 fps
          this.ui.heads.querySelectorAll('.fw-head').forEach(d => { const i = d.querySelector('.vu i'); if (i && d._t) i.style.width = Math.min(100, d._t.peak * 100) + '%'; });
          const mp = this.masterPeak || 0; this.ui.meter.textContent = `Out ${mp > 0.0001 ? (20 * Math.log10(mp)).toFixed(1) : '−∞'} dB`; this.ui.meter.style.color = mp > 0.99 ? '#e5484d' : '';
          const tg = this.midiTarget(); this.ui.target.textContent = tg ? '→ ' + tg.name : 'no instrument track';
        }
        requestAnimationFrame(step);
      };
      this.dirty = true; requestAnimationFrame(step);
    }
    play() { this.resume(); this.playing = true; this.lockScreen(true); this.updTransport(); }
    stop() {
      if (!this.playing) { this.posSec = this.p.loop.on ? this.beatToSec(this.p.loop.start) : 0; this.dirty = true; return; }
      this.playing = false; this.pendingOff = true; this.lockScreen(false);
      for (const t of this.p.tracks) if (t.inst) t.inst.inst.process({ out: [new Float32Array(1), new Float32Array(1)], frames: 1, sec: this.posSec, playing: false, midi: [{ frame: 0, data: [0xB0, 123, 0] }] });
      if (this.recording) this.finishRecording();
      this.updTransport();
    }

    /* ---------------- touch keyboard drawer ---------------- */
    bindKeyboard() {
      this.span = this.isPhone() && innerWidth < innerHeight ? 1 : 2;
      const kb = this.ui.kb;
      kb.addEventListener('click', e => { const k = e.target.closest('[data-k]')?.dataset.k; if (!k) return;
        if (k === 'od') this.octave = Math.max(1, this.octave - 1); if (k === 'ou') this.octave = Math.min(7, this.octave + 1);
        if (k === 'span') { this.span = this.span === 1 ? 2 : 1; e.target.textContent = this.span + ' oct'; } this.buildKeys(); });
      kb.querySelector('[data-k=span]').textContent = this.span + ' oct';
      kb.querySelectorAll('[data-cc]').forEach(k => k.addEventListener('input', () => this.sendLive([0xB0, +k.dataset.cc, +k.value])));
      // mod wheel: a vertical touch strip that stays where you leave it
      const mw = this.ui.modw, fill = mw.querySelector('i');
      const setW = e => { const r = mw.getBoundingClientRect(), v = Math.round(Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height)) * 127); fill.style.height = (v / 1.27) + '%'; if (v !== this.modVal) { this.modVal = v; this.sendLive([0xB0, 1, v]); } };
      mw.addEventListener('pointerdown', e => { mw.setPointerCapture(e.pointerId); setW(e); mw.onpointermove = setW; });
      mw.addEventListener('pointerup', () => { mw.onpointermove = null; });
      this.buildKeys();
    }
    buildKeys() {
      const K = this.ui.keys; K.innerHTML = ''; this.keyEls = new Map();
      const base = (this.octave + 1) * 12, oct = this.span, whites = [0, 2, 4, 5, 7, 9, 11], blacks = { 1: 0, 3: 1, 6: 3, 8: 4, 10: 5 }, nW = oct * 7 + 1;
      for (let o = 0; o <= oct; o++) whites.forEach(s => { if (o === oct && s > 0) return; const n = base + o * 12 + s, d = $('div', 'w'); d.dataset.n = n; if (s === 0) d.innerHTML = `<span>C${this.octave + o}</span>`; K.append(d); this.keyEls.set(n, d); });
      for (let o = 0; o < oct; o++) for (const [s, wi] of Object.entries(blacks)) { const n = base + o * 12 + +s, d = $('div', 'b'); d.dataset.n = n; d.style.left = `calc(${((o * 7 + wi + 1) / nW) * 100}% - ${100 / nW * 0.32}%)`; d.style.width = `${100 / nW * 0.64}%`; K.append(d); this.keyEls.set(n, d); }
      this.ui.oct.textContent = 'C' + this.octave;
      // multi-touch with glissando
      const held = new Map(), noteAt = (x, y) => { const el = document.elementFromPoint(x, y); return el && el.closest && el.closest('.fw-keys [data-n]') ? +el.closest('[data-n]').dataset.n : null; };
      const vel = (e, n) => { const el = this.keyEls.get(n); if (!el) return 100; const r = el.getBoundingClientRect(); return Math.round(50 + 77 * Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))); };
      K.onpointerdown = e => { e.preventDefault(); K.setPointerCapture(e.pointerId); const n = noteAt(e.clientX, e.clientY); if (n == null) return; held.set(e.pointerId, n); this.sendLive([0x90, n, vel(e, n)]); };
      K.onpointermove = e => { if (!held.has(e.pointerId)) return; const n = noteAt(e.clientX, e.clientY), o = held.get(e.pointerId); if (n == null || n === o) return; this.sendLive([0x80, o, 0]); this.sendLive([0x90, n, vel(e, n)]); held.set(e.pointerId, n); };
      const up = e => { const o = held.get(e.pointerId); if (o != null) this.sendLive([0x80, o, 0]); held.delete(e.pointerId); };
      K.onpointerup = up; K.onpointercancel = up;
    }
    flashKey(n, on) { const d = this.keyEls && this.keyEls.get(n); if (d) d.classList.toggle('on', on); }
    onKey(e, down) {
      if (e.target.closest && e.target.closest('input,select,textarea,[contenteditable]')) return;
      if (down && e.code === 'Space') { e.preventDefault(); this.action('play'); return; }
      if (down && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); this.undo(); return; }
      if (e.ctrlKey || e.metaKey) return;
      const map = 'awsedftgyhujkolp;'.split(''), i = map.indexOf(e.key.toLowerCase());
      if (down && e.key.toLowerCase() === 'z') { this.octave = Math.max(1, this.octave - 1); this.buildKeys(); return; }
      if (down && e.key.toLowerCase() === 'x') { this.octave = Math.min(7, this.octave + 1); this.buildKeys(); return; }
      if (i < 0) return;
      const n = (this.octave + 1) * 12 + i;
      if (down) { if (this.heldKeys.has(e.code)) return; this.heldKeys.set(e.code, n); this.sendLive([0x90, n, 100]); }
      else { const h = this.heldKeys.get(e.code); if (h != null) { this.sendLive([0x80, h, 0]); this.heldKeys.delete(e.code); } }
    }
  }

  /* ---------------- Piano roll: touch-first, scrolls in both directions ---------------- */
  class PianoRoll {
    constructor(app, track, clip, el) {
      this.app = app; this.t = track; this.c = clip; this.lo = 24; this.hi = 108; this.rowH = app.isPhone() ? 24 : 16; this.kw = 46; this.len = 1;
      const pitches = clip.notes.map(n => n.pitch), mid = pitches.length ? (Math.min(...pitches) + Math.max(...pitches)) / 2 : 62;
      this.sx = 0; this.sy = (this.hi - mid) * this.rowH - 200;
      const wrap = $('div', 'fw-roll'); el.append(wrap);
      wrap.innerHTML = `<div class="fw-rolltools"><button data-r="zo" class="ic" aria-label="Zoom out">−</button><button data-r="zi" class="ic" aria-label="Zoom in">＋</button>
        <button data-r="len">New note: 1/4</button><button data-r="aud" class="on">Hear notes</button><span class="fw-lbl">tap: add · drag note: move · drag its right end: length · double-tap: delete · drag empty: scroll</span></div><canvas></canvas>`;
      this.cv = wrap.querySelector('canvas'); this.ppbV = null;
      const LEN = [[0.25, '1/16'], [0.5, '1/8'], [1, '1/4'], [2, '1/2'], [4, '1 bar']];
      wrap.querySelector('.fw-rolltools').onclick = e => { const r = e.target.closest('[data-r]')?.dataset.r;
        if (r === 'zi') this.ppbV = this.ppb() * 1.3; if (r === 'zo') this.ppbV = Math.max(12, this.ppb() / 1.3);
        if (r === 'len') { const i = (LEN.findIndex(l => l[0] === this.len) + 1) % LEN.length; this.len = LEN[i][0]; e.target.textContent = 'New note: ' + LEN[i][1]; }
        if (r === 'aud') { this.mute = !this.mute; e.target.classList.toggle('on', !this.mute); } this.draw(); };
      this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(wrap);
      const cv = this.cv; let g = null;
      const at = e => { const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; return { x, y, beat: (x - this.kw + this.sx) / this.ppb(), pitch: this.hi - Math.floor((y + this.sy) / this.rowH) }; };
      const find = p => this.c.notes.find(n => n.pitch === p.pitch && p.beat >= n.beat - 0.02 && p.beat <= n.beat + n.len + 0.02);
      const hear = p => { if (this.mute) return; app.sendLive([0x90, p, 90], track); setTimeout(() => app.sendLive([0x80, p, 0], track), 200); };
      cv.addEventListener('pointerdown', e => {
        cv.setPointerCapture(e.pointerId); const p = at(e), now = performance.now(); if (p.x < this.kw) { hear(p.pitch); return; }
        const n = find(p);
        if (n && this.lastTap && this.lastTap.n === n && now - this.lastTap.at < 330) { app.snapshot && app.snapshot(); this.c.notes = this.c.notes.filter(x => x !== n); this.lastTap = null; g = null; this.changed(); return; }
        const endZone = Math.max(14, Math.min(26, n ? n.len * this.ppb() * 0.35 : 0));
        if (n) g = { type: (n.beat + n.len) * this.ppb() - (p.beat * this.ppb()) < endZone ? 'len' : 'move', n, b0: p.beat, p0: p.pitch, ob: n.beat, op: n.pitch, ol: n.len, x0: p.x, y0: p.y, moved: false };
        else g = { type: 'pending', x0: p.x, y0: p.y, sx: this.sx, sy: this.sy, p };
        this.lastTap = n ? { n, at: now } : null;
      });
      cv.addEventListener('pointermove', e => { if (!g) return; const p = at(e), snap = app.p.snap || 0.0625;
        if (g.type === 'pending' && Math.hypot(p.x - g.x0, p.y - g.y0) > 8) g.type = 'pan';
        if (g.type === 'pan') { this.sx = Math.max(0, g.sx - (p.x - g.x0)); this.sy = Math.max(0, Math.min((this.hi - this.lo + 1) * this.rowH - cv.clientHeight, g.sy - (p.y - g.y0))); this.draw(); return; }
        if (g.type === 'len') { g.n.len = Math.max(snap, Math.round((g.ol + p.beat - g.b0) / snap) * snap); g.moved = true; }
        if (g.type === 'move') { if (Math.hypot(p.x - g.x0, p.y - g.y0) < 6 && !g.moved) return; g.moved = true; g.n.beat = Math.max(0, Math.round((g.ob + p.beat - g.b0) / snap) * snap); const np = Math.max(this.lo, Math.min(this.hi, g.op + (p.pitch - g.p0))); if (np !== g.n.pitch) { g.n.pitch = np; hear(np); } }
        this.draw(); });
      const end = () => {
        if (g && g.type === 'pending') { const p = g.p, s = this.len, nn = { beat: Math.max(0, Math.floor(p.beat / s) * s), len: s, pitch: p.pitch, vel: 100 };
          if (nn.beat < this.c.lenBeats) { this.c.notes.push(nn); hear(nn.pitch); this.lastTap = { n: nn, at: performance.now() }; } }
        if (g) this.changed(); g = null; };
      cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
      cv.addEventListener('wheel', e => { e.preventDefault(); this.sx = Math.max(0, this.sx + (e.shiftKey ? e.deltaY : e.deltaX)); if (!e.shiftKey) this.sy = Math.max(0, Math.min((this.hi - this.lo + 1) * this.rowH - cv.clientHeight, this.sy + e.deltaY)); this.draw(); }, { passive: false });
    }
    ppb() { return this.ppbV || Math.max(this.app.isPhone() ? 44 : 30, (this.cv.clientWidth - this.kw) / Math.max(1, this.c.lenBeats)); }
    changed() { this.app.dirty = true; this.draw(); }
    destroy() { this.ro.disconnect(); }
    draw() {
      const cv = this.cv, dpr = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight; if (!W || !H) return;
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const rh = this.rowH, ppb = this.ppb(), L = this.app.barLen(), kw = this.kw, X = b => kw + b * ppb - this.sx, Y = p => (this.hi - p) * rh - this.sy;
      for (let p = this.lo; p <= this.hi; p++) { const y = Y(p); if (y < -rh || y > H) continue; const blk = [1, 3, 6, 8, 10].includes(p % 12);
        g.fillStyle = blk ? '#1a1c20' : '#212429'; g.fillRect(kw, y, W, rh); if (p % 12 === 0) { g.fillStyle = '#3a3f48'; g.fillRect(kw, y + rh - 1, W, 1); } }
      for (let b = 0; b <= this.c.lenBeats; b += 0.25) { const x = Math.round(X(b)); if (x < kw || x > W) continue; g.fillStyle = b % L === 0 ? '#58606c' : b % 1 === 0 ? '#30353d' : '#25292f'; g.fillRect(x, 0, 1, H); }
      const xe = X(this.c.lenBeats); if (xe < W) { g.fillStyle = '#0b0c0e99'; g.fillRect(Math.max(kw, xe), 0, W, H); }
      for (const n of this.c.notes) { const x = X(n.beat), y = Y(n.pitch), w = Math.max(4, n.len * ppb - 2); if (x + w < kw || x > W || y < -rh || y > H) continue;
        g.fillStyle = this.t.color; g.beginPath(); g.roundRect(Math.max(kw, x + 1), y + 1, w, rh - 2, 3); g.fill(); g.fillStyle = '#0006'; g.fillRect(x + w - 5, y + 4, 2, rh - 8); }
      const ph = this.app.secToBeat(this.app.posSec) - this.c.startBeat; if (ph >= 0 && ph <= this.c.lenBeats) { g.fillStyle = '#fff'; g.fillRect(X(ph), 0, 1.5, H); }
      for (let p = this.lo; p <= this.hi; p++) { const y = Y(p); if (y < -rh || y > H) continue; const blk = [1, 3, 6, 8, 10].includes(p % 12);
        g.fillStyle = blk ? '#26282c' : '#e9e9e9'; g.fillRect(0, y, kw, rh - .5); if (p % 12 === 0) { g.fillStyle = '#333'; g.font = '11px system-ui'; g.fillText('C' + (p / 12 - 1), 5, y + rh - 5); } }
    }
  }
  root.Fakewalk = {
    registerPlugin(desc) { plugins.set(desc.id, desc); },
    mount(el, opts) { return new App(el, opts); },
    plugins,
  };
})(window);
