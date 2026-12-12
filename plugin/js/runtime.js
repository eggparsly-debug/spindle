/* =====================================================================
 * Spindle VST — the JS runtime glue (runs inside QuickJS, on the core thread)
 *
 * Both plug-ins run the prototype's own JS (specs.js, core.js, engine.js,
 * plugin.js) unchanged. This file gives it what Fakewalk gave it in the
 * browser: a HOST_API host object, timers, and a few browser globals.
 *
 *   Spindle (Region FX, ARA)   one core per project, every Spindle'd clip
 *   Spindle Synthside (VSTi)   one core per instance, one Instrument
 *
 * Links: the two are separate binaries, so clips and synths see each other
 * through the link folder (LinkHub.cpp). Each core publishes its own items
 * (notes + dry/processed audio) and receives everyone else's as "remote"
 * items, which the document controller treats like local ones.
 *
 * C++ → JS : the __spindle object below
 * JS → C++ : SpindleNative.* (registered by JsCore.cpp)
 * ===================================================================== */
(function (G) {
  /* ---------------- browser-ish globals ---------------- */
  const timers = new Map(); let timerSeq = 0, now = 0;
  G.setTimeout = (fn, ms = 0) => { const id = ++timerSeq; timers.set(id, { at: now + Math.max(0, +ms || 0), fn }); return id; };
  G.clearTimeout = id => { timers.delete(id); };
  G.console = { log: (...a) => SpindleNative.log(a.map(String).join(' ')), warn: (...a) => SpindleNative.log('warn: ' + a.map(String).join(' ')), error: (...a) => SpindleNative.log('error: ' + a.map(String).join(' ')) };
  if (typeof G.TextEncoder === 'undefined') G.TextEncoder = class { encode(s) { const u = unescape(encodeURIComponent(String(s))), b = new Uint8Array(u.length); for (let i = 0; i < u.length; i++) b[i] = u.charCodeAt(i); return b; } };
  if (typeof G.TextDecoder === 'undefined') G.TextDecoder = class { decode(b) { let s = ''; const u = b instanceof Uint8Array ? b : new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); try { return decodeURIComponent(escape(s)); } catch (e) { return s; } } };

  /* ---------------- tempo map (same maths as Fakewalk) ---------------- */
  let tempo = [{ beat: 0, bpm: 120 }], ts = { num: 4, den: 4 };
  const beatToSec = b => { let s = 0; for (let i = 0; i < tempo.length; i++) { const t = tempo[i], nb = i + 1 < tempo.length ? tempo[i + 1].beat : Infinity; if (b <= nb) return s + (b - t.beat) * 60 / t.bpm; s += (nb - t.beat) * 60 / t.bpm; } return s; };
  const secToBeat = sec => { let s = 0; for (let i = 0; i < tempo.length; i++) { const t = tempo[i], nb = i + 1 < tempo.length ? tempo[i + 1].beat : Infinity, d = (nb - t.beat) * 60 / t.bpm; if (sec <= s + d) return t.beat + (sec - s) * t.bpm / 60; s += d; } return 0; };
  const tempoAt = b => { let bpm = tempo[0].bpm; for (const t of tempo) if (t.beat <= b) bpm = t.bpm; return bpm; };
  const time = { beatToSec, secToBeat, tempoAt, timeSig: () => ts };

  /* ---------------- the host (HOST_API, see prototype/fakewalk/HOST_API.md) ---------------- */
  let regions = new Map();      // Region FX: id -> {id, name, trackName, sourceId, startSec, durationSec, offsetSec, startBeat}
  let trackName = '', transportSec = 0;   // Synthside: host track name; where the last capture pass stopped
  const listeners = [];
  const emit = ev => listeners.forEach(f => { try { f(ev); } catch (e) { console.error(e && e.stack || e); } });
  let sampleRate = 48000;
  const toF32 = r => r ? { sr: r.sr, channels: r.channels.map(b => b instanceof Float32Array ? b : new Float32Array(b)) } : null;
  const api = {
    regions: () => [...regions.values()],
    region: id => regions.get(id) || null,
    read: (sourceId, offsetSec, durationSec) => toF32(SpindleNative.readAudio(sourceId, offsetSec, durationSec)),
    on: fn => listeners.push(fn),
  };

  let dc = null; const insts = new Map();
  const ensureDc = () => dc || (dc = linkAware(SpindlePlugin.createDocController(api)));
  const mirror = id => { const i = insts.get(id); if (i) SpindleNative.stateChanged(id, JSON.stringify(i.getState())); };
  // the parts of the state the audio thread uses directly (no re-render needed)
  const settingsOf = i => i.kind === 'instrument'
    ? { mode: i.state.mode, capture: !!i.state.phrase.capture, release: i.state.bank.release, amp: i.state.synth.amp, phraseStart: i.state.phrase.startBeat, ccMap: i.state.ccMap, live: i.state.live, learn: i.learn || '' }
    : { tail: i.state.tail, sourceMode: i.state.sourceMode, live: i.state.live };
  const pushSettings = id => { const i = insts.get(id); if (!i) return; const s = settingsOf(i); SpindleNative.publish(id, { live: s.live, tail: s.tail, sourceMode: s.sourceMode, settings: JSON.stringify(s) }); };
  const evt = (type, id) => SpindleNative.event(JSON.stringify({ type, regionId: id }));

  function makeHost(id) {
    return {
      get sampleRate() { return sampleRate; },
      time, ara: api,
      redraw() { const i = insts.get(id); if (i) { const s = i.status(); SpindleNative.status(id, s.text, s.cls || '', s.progress == null ? -1 : s.progress); } },
      transport: () => ({ playing: false, sec: transportSec }),
      channelInfo: () => { const r = regions.get(id); return r ? { name: r.trackName } : trackName ? { name: trackName } : null; },
      ext: { notify: msg => SpindleNative.event(JSON.stringify({ type: 'notify', regionId: id, msg })) },
      published(inst) {
        const a = inst.render; if (!a) return;
        SpindleNative.publish(id, { sr: a.sr, channels: a.channels, key: String(inst.renderKey), tail: inst.state.tail, sourceMode: inst.state.sourceMode, settings: JSON.stringify(settingsOf(inst)) });
        evt('rendered', id); publishLink(inst);
      },
      publishedBank(inst) {   // Synthside: the note bank goes to the voice engine
        const B = inst.bank; if (!B) return;
        SpindleNative.publishBank(id, { sr: inst.sr, pitches: B.pitches, layers: B.layers.map(m => B.pitches.map(p => m.get(p).channels)) });
        evt('rendered', id);
      },
    };
  }
  function peaks(a, n = 1200) {   // compact waveform for the editor
    if (!a) return null; const p = SpindleNative.peaks(a.channels[0], n);
    return { rate: a.sr / p.step, peaks: p.peaks };
  }

  /* ---------------- links: the other Spindle plug-ins in this host ---------------- */
  let remotes = new Map();         // id -> {id, kind, name, detail, notes, notesFrom, noteName, dry:{path,key}, processed:{path,key}, version}
  const remoteAudio = new Map();   // path -> audio (latest version only)
  function readRemote(item, which) {
    const f = item && item[which]; if (!f || !f.path) return null;
    const have = remoteAudio.get(f.path); if (have && have.key === f.path + '|' + f.key) return have;
    const a = toF32(SpindleNative.readWavFile(f.path)); if (!a) return null;
    const v = { ...a, key: f.path + '|' + f.key }; remoteAudio.set(f.path, v); return v;
  }
  function linkAware(D) {
    const o = { sources: D.sources.bind(D), dry: D.dry.bind(D), processed: D.processed.bind(D), noteSources: D.noteSources.bind(D), notes: D.notes.bind(D) };
    D.sources = () => [...o.sources(), ...[...remotes.values()].map(x => ({ id: x.id, kind: x.kind, name: x.name, detail: x.detail, remote: true }))];
    D.dry = id => remotes.has(id) ? readRemote(remotes.get(id), 'dry') : o.dry(id);
    D.processed = id => remotes.has(id) ? (readRemote(remotes.get(id), 'processed') || readRemote(remotes.get(id), 'dry')) : o.processed(id);
    D.noteSources = () => [...o.noteSources(), ...[...remotes.values()].filter(x => x.notes && x.notes.length)
      .map(x => ({ id: x.id, name: (x.kind === 'synth' ? '♪ ' : '♫ ') + x.noteName, kind: x.kind === 'synth' ? 'synth' : 'melody' }))];
    D.notes = (id, startBeat, align = 'timeline') => {
      const r = remotes.get(id); if (!r) return o.notes(id, startBeat, align); if (!r.notes) return null;
      const off = align === 'start' ? 0 : r.notesFrom - startBeat; return r.notes.map(n => ({ ...n, beat: n.beat + off })).filter(n => n.beat + n.len > 0);
    };
    return D;
  }
  // tell the other plug-ins about one of ours (audio files are only rewritten when a key changes)
  function publishLink(i) {
    if (!i) return;
    try {
      if (i.kind === 'instrument') {
        const P = i.state.phrase, dry = i.phraseDry(), proc = i.state.mode === 'phrase' && i.render ? i.render : null, name = i.displayName();
        SpindleNative.linkPublish(i.state.uid, JSON.stringify({ kind: 'synth', name, detail: P.notes.length ? `synth phrase · ${P.notes.length} notes` : 'synth · no phrase captured yet',
          notes: P.notes, notesFrom: P.startBeat, noteName: name }), dry, dry ? String(dry.key) : '', proc, proc ? String(i.renderKey) : '');
      } else {
        const r = i.region; if (!r) return;
        // clip audio is only written out when a Synthside is around to read it (clip-to-clip links stay in this core)
        const audio = [...remotes.values()].some(x => x.kind === 'synth');
        const dry = audio ? dc.dry(i.regionId) : null, proc = audio ? i.render : null, m = i.state.melody;
        SpindleNative.linkPublish(i.regionId, JSON.stringify({ kind: 'clip', name: r.name, detail: r.trackName, notes: m && m.notes.length ? m.notes : null, notesFrom: r.startBeat, noteName: r.name + ' melody' }),
          dry, dry ? String(dry.key) : '', proc, proc ? String(i.renderKey) : '');
      }
    } catch (e) { console.error('link publish: ' + (e && e.message || e)); }
  }

  G.__spindle = {
    init(o) { sampleRate = o.sampleRate || sampleRate; ensureDc(); return SpindlePlugin.engine().name; },
    tick(ms) {   // called by the core loop: fire due timers
      now = ms; const due = [...timers.entries()].filter(([, t]) => t.at <= now).sort((a, b) => a[1].at - b[1].at);
      for (const [id, t] of due) { timers.delete(id); try { t.fn(); } catch (e) { console.error(e && e.stack || e); } }
      return timers.size;
    },
    setTempo(json) {
      const o = JSON.parse(json), before = JSON.stringify([tempo, ts]);
      if (o.map && o.map.length) tempo = o.map; if (o.num) ts = { num: o.num, den: o.den || 4 };
      if (JSON.stringify([tempo, ts]) !== before) emit({ type: 'tempo' });
    },
    setSampleRate(sr) { sr = +sr; if (sr > 0 && Math.abs(sr - sampleRate) > 0.5) { sampleRate = sr; insts.forEach(i => { i.live.sr = sr; i.prepare({ sampleRate: sr }); if (i.kind === 'regionfx') i.invalidate('sample rate'); }); } },
    setTrackName(name) { if (name === trackName) return; trackName = name; insts.forEach(i => publishLink(i)); evt('doc'); },

    /* ---- Region FX: every Spindle'd clip (ARA audio modification + its first playback region) ---- */
    setRegions(json) {
      const list = JSON.parse(json), D = ensureDc();
      for (const r of list) if (r.startBeat == null) r.startBeat = secToBeat(r.startSec);
      const next = new Map(list.map(r => [r.id, r]));
      for (const [id, inst] of insts) if (!next.has(id)) { inst.dispose(); insts.delete(id); SpindleNative.linkRemove(id); }
      const old = regions; regions = next;
      for (const r of list) {
        if (!insts.has(r.id)) {
          const i = SpindlePlugin.createInstance(makeHost(r.id), { kind: 'regionfx', docController: D, regionId: r.id }); insts.set(r.id, i);
          if (r.state) try { Object.assign(i.state, JSON.parse(r.state)); } catch (e) { console.error('bad saved state for ' + r.id); }
          delete r.state;
          i.bindRegion(r); mirror(r.id); pushSettings(r.id); publishLink(i);
        } else {
          const o = old.get(r.id), geo = x => x && JSON.stringify([x.sourceId, x.startSec, x.durationSec, x.offsetSec, x.startBeat].map(v => typeof v === 'number' ? +v.toFixed(6) : v));
          insts.get(r.id).region = r;
          if (geo(o) !== geo(r)) { emit({ type: 'region', regionId: r.id }); publishLink(insts.get(r.id)); }   // moved, trimmed or re-sourced
        }
      }
      emit({ type: 'regions' });
      return insts.size;
    },

    /* ---- Synthside: the one Instrument of this core ---- */
    initSynth(stateJson) {
      let saved = null; if (stateJson) try { saved = JSON.parse(stateJson); } catch (e) { console.error('bad saved synth state'); }
      for (const [id, old] of insts) if (old.kind === 'instrument') { old.dispose(); insts.delete(id); SpindleNative.linkRemove(id); }   // reloading a saved state
      const uid = saved && saved.uid || 'syn-' + Math.random().toString(36).slice(2, 9);
      const i = SpindlePlugin.createInstance(makeHost(uid), { kind: 'instrument', docController: ensureDc() });
      if (saved) Object.assign(i.state, saved); i.state.uid = uid; i.state.phrase.capture = false;
      insts.set(uid, i);
      i.prepare({ sampleRate }); mirror(uid); pushSettings(uid); publishLink(i);
      return uid;
    },
    // a finished capture pass from the audio thread: {notes:[{beat,len,pitch,vel}], open:[{beat,pitch,vel}], cc:{num:[{beat,v}]}, endSec}
    captured(id, json) {
      const i = insts.get(id); if (!i) return; const c = JSON.parse(json);
      transportSec = c.endSec || 0;
      i.cap = { notes: c.notes || [], open: new Map((c.open || []).map(n => [n.pitch, n])), cc: c.cc || {} };
      i.finishCapture(); mirror(id); pushSettings(id); publishLink(i);
      evt('state', id);
    },
    // a controller moved on the audio side: learned CCs, and live-stage values for the editor/state
    learned(id, num, target) { const i = insts.get(id); if (!i) return; i.state.ccMap[num] = target; i.learn = null; mirror(id); pushSettings(id); evt('state', id); },
    liveMoved(id, json) { const i = insts.get(id); if (!i) return; const o = JSON.parse(json); Object.assign(i.state.live, o.live || {}); i.layerNow = o.layer ?? i.layerNow; mirror(id); },
    setLearn(id, target) { const i = insts.get(id); if (!i) return; i.learn = target || null; pushSettings(id); },

    getState(id) { const i = insts.get(id); return i ? JSON.stringify(i.getState()) : ''; },
    // the editor sends its whole state on every edit; only a change to what's rendered re-renders
    setState(id, json) {
      const i = insts.get(id); if (!i) return false; const s = JSON.parse(json);
      const renderPart = i.kind === 'instrument'
        ? o => JSON.stringify([o.graph, o.mode, o.synth, o.bank && { ...o.bank, release: 0 }, o.phrase && [o.phrase.notes, o.phrase.startBeat, o.phrase.lenBeats]])
        : o => JSON.stringify([o.graph, o.melody && o.melody.notes]);
      const needs = renderPart(s) !== renderPart(i.state);
      if (i.kind === 'instrument') s.uid = i.state.uid;   // a synth never changes its link id
      Object.assign(i.state, s);
      if (i.kind === 'instrument' && !i.state.phrase.notes.length && i.render) { i.render = null; i.renderKey = null; SpindleNative.publish(id, { clear: true }); }
      if (needs) { i.invalidate('edit'); dc.changed(id, 'linked ' + (i.kind === 'instrument' ? 'synth' : 'clip') + ' edited'); if (i.kind === 'instrument') publishLink(i); }
      mirror(id); pushSettings(id);
      return needs;
    },
    async command(id, json) {
      const c = JSON.parse(json);
      if (id === '*') { if (c.cmd === 'renderAll') { SpindlePlugin.engine().wasm.monoOnly.clear(); insts.forEach(i => { i.renderer.cache.clear(); i.invalidate('CDP folder changed'); }); } return; }
      const i = insts.get(id); if (!i) return;
      try {
        if (c.cmd === 'render') { i.renderer.cache.clear(); i.invalidate('manual'); }
        if (c.cmd === 'extractMelody') { await i.extractMelody(c.take || 'dry'); publishLink(i); }
        if (c.cmd === 'clearMelody') { i.state.melody = null; dc.changed(id, 'melody cleared'); publishLink(i); }
        if (c.cmd === 'learn' && i.kind === 'instrument') { i.learn = c.target || null; pushSettings(id); return; }
        if (c.cmd === 'clearPhrase' && i.kind === 'instrument') { Object.assign(i.state.phrase, { notes: [], cc: {}, startBeat: 0, lenBeats: 0 }); i.render = null; SpindleNative.publish(id, { clear: true }); i.invalidate('phrase cleared'); dc.changed(id, 'synth notes changed'); publishLink(i); }
      } catch (e) { console.error(e && e.message || e); }
      mirror(id); pushSettings(id);
      evt('state', id);
    },

    /* ---- links from the other plug-ins (LinkHub reads the folder and sends the full list) ---- */
    setLinks(json) {
      const list = JSON.parse(json).filter(x => !insts.has(x.id)), next = new Map(list.map(x => [x.id, x]));
      const hadSynth = [...remotes.values()].some(x => x.kind === 'synth'), hasSynth = list.some(x => x.kind === 'synth');
      const changed = [];
      for (const [id, x] of next) { const o = remotes.get(id); if (!o || o.version !== x.version) changed.push(id); }
      for (const id of remotes.keys()) if (!next.has(id)) { changed.push(id); }
      remotes = next;
      if (hadSynth !== hasSynth) insts.forEach(i => i.kind === 'regionfx' && publishLink(i));   // a synth arrived (or left): share (or drop) clip audio
      for (const p of [...remoteAudio.keys()]) if (![...remotes.values()].some(x => (x.dry && x.dry.path === p) || (x.processed && x.processed.path === p))) remoteAudio.delete(p);
      if (!changed.length || !dc) return 0;
      for (const id of changed) {
        dc.changed(id, remotes.has(id) ? 'linked ' + remotes.get(id).kind + ' changed' : 'linked item removed');
      }
      evt('doc');
      return changed.length;
    },

    /* everything the editor needs to draw one clip's (or the synth's) Spindle */
    snapshot(id) {
      const i = insts.get(id); if (!i) return '';
      const isI = i.kind === 'instrument', start = isI ? (i.state.mode === 'phrase' ? i.state.phrase.startBeat : 0) : i.region ? i.region.startBeat : 0;
      const B = isI && i.bank, mid = B && B.pitches[B.pitches.length >> 1];
      return JSON.stringify({
        kind: i.kind, regionId: id, state: i.state, status: i.status(), region: i.region || null, sr: i.sr, lengthBeats: isI || i.region ? i.lengthBeats() : 4,
        tempo, ts, engine: SpindlePlugin.engine().name, families: SpindleNative.families(), displayName: isI ? i.displayName() : '',
        sources: dc.sources(), noteSources: dc.noteSources(),
        notes: Object.fromEntries(dc.noteSources().map(n => [n.id, dc.notes(n.id, start, 'timeline')])),
        notesFromStart: Object.fromEntries(dc.noteSources().map(n => [n.id, dc.notes(n.id, 0, 'start')])),
        dry: peaks(isI ? (i.state.mode === 'phrase' ? i.phraseDry() : null) : dc.dry(id)), render: peaks(i.render),
        bank: B ? { pitches: B.pitches, layers: B.layers.length, first: peaks(B.layers[0].get(mid)), last: B.layers.length > 1 ? peaks(B.layers[B.layers.length - 1].get(mid)) : null } : null,
        learn: isI ? i.learn || null : null, layerNow: isI ? i.layerNow : 0,
      });
    },
    ids: () => JSON.stringify([...insts.keys()]),
    // tests: what a linked source reads as ({sr, frames, peak} or null)
    probeSource(id, take) { const a = take === 'dry' ? dc.dry(id) : dc.processed(id); if (!a) return 'null'; let pk = 0; for (const x of a.channels[0]) pk = Math.max(pk, Math.abs(x)); return JSON.stringify({ sr: a.sr, frames: a.channels[0].length, peak: pk }); },
    // tests and debugging: evaluate JS in the core and return the result as a string
    evalJs(code) { try { const v = (0, eval)(code); return typeof v === 'string' ? v : JSON.stringify(v); } catch (e) { return 'error: ' + (e && e.message || e); } },
  };
})(globalThis);
