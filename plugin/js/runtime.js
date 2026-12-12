/* =====================================================================
 * Spindle VST — the JS runtime glue (runs inside QuickJS, on the core thread)
 *
 * The plugin runs the prototype's own JS (specs.js, core.js, engine.js,
 * plugin.js) unchanged. This file gives it what Fakewalk gave it in the
 * browser: a HOST_API host object, timers, and a few browser globals.
 *
 * C++ → JS : the __spindle object below (setTempo, setRegions, setState…)
 * JS → C++ : SpindleNative.* (registered by JsCore.cpp)
 *     run(argvList, files) -> files     families() -> [names]
 *     readAudio(sourceId, offsetSec, durSec) -> {sr, channels:[ArrayBuffer]}
 *     publish(regionId, {sr, channels:[Float32Array], key, live})
 *     status(regionId, text, cls, progress)      log(text)      event(json)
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

  /* ---------------- the host (HOST_API, see prototype/fakewalk/HOST_API.md) ---------------- */
  let regions = new Map();      // id -> {id, name, trackName, sourceId, startSec, durationSec, offsetSec, startBeat}
  const listeners = [];
  const emit = ev => listeners.forEach(f => { try { f(ev); } catch (e) { console.error(e && e.stack || e); } });
  let sampleRate = 48000;
  const api = {
    regions: () => [...regions.values()],
    region: id => regions.get(id) || null,
    read(sourceId, offsetSec, durationSec) {
      const r = SpindleNative.readAudio(sourceId, offsetSec, durationSec); if (!r) return null;
      return { sr: r.sr, channels: r.channels.map(b => new Float32Array(b)) };
    },
    on: fn => listeners.push(fn),
  };
  const time = { beatToSec, secToBeat, tempoAt, timeSig: () => ts };
  function makeHost(regionId) {
    return {
      get sampleRate() { return sampleRate; },
      time, ara: api,
      redraw() { const i = insts.get(regionId); if (i) { const s = i.status(); SpindleNative.status(regionId, s.text, s.cls || '', s.progress == null ? -1 : s.progress); } },
      transport: () => ({ playing: false, sec: 0 }),
      channelInfo: () => { const r = regions.get(regionId); return r ? { name: r.trackName } : null; },
      ext: { notify: msg => SpindleNative.event(JSON.stringify({ type: 'notify', regionId, msg })) },
      published(inst) {
        const a = inst.render; if (!a) return;
        SpindleNative.publish(regionId, { sr: a.sr, channels: a.channels, key: String(inst.renderKey), tail: inst.state.tail, sourceMode: inst.state.sourceMode });
        SpindleNative.event(JSON.stringify({ type: 'rendered', regionId }));
      },
    };
  }

  let dc = null; const insts = new Map();
  const mirror = id => { const i = insts.get(id); if (i) SpindleNative.stateChanged(id, JSON.stringify(i.getState())); };
  const ensureDc = () => dc || (dc = SpindlePlugin.createDocController(api));
  const live = i => ({ tail: i.state.tail, sourceMode: i.state.sourceMode, live: i.state.live });
  function peaks(a, n = 1200) {   // compact waveform for the editor
    if (!a) return null; const c = a.channels[0], step = Math.max(1, Math.floor(c.length / n)), out = [];
    for (let i = 0; i < c.length; i += step) { let m = 0; for (let k = i; k < Math.min(c.length, i + step); k++) m = Math.max(m, Math.abs(c[k])); out.push(+m.toFixed(3)); }
    return { rate: a.sr / step, peaks: out };
  }

  G.__spindle = {
    init(o) { sampleRate = o.sampleRate || sampleRate; ensureDc(); return SpindlePlugin.engine().name; },
    tick(ms) {   // called by the core loop: fire due timers
      now = ms; const due = [...timers.entries()].filter(([, t]) => t.at <= now).sort((a, b) => a[1].at - b[1].at);
      for (const [id, t] of due) { timers.delete(id); try { t.fn(); } catch (e) { console.error(e && e.stack || e); } }
      return timers.size;
    },
    setTempo(json) {
      const o = JSON.parse(json); if (o.map && o.map.length) tempo = o.map; if (o.num) ts = { num: o.num, den: o.den || 4 };
      emit({ type: 'tempo' });
    },
    /* every Spindle'd clip (ARA audio modification + its first playback region) */
    setRegions(json) {
      const list = JSON.parse(json), D = ensureDc();
      for (const r of list) if (r.startBeat == null) r.startBeat = secToBeat(r.startSec);
      const next = new Map(list.map(r => [r.id, r]));
      for (const [id, inst] of insts) if (!next.has(id)) { inst.dispose(); insts.delete(id); }
      const old = regions; regions = next;
      for (const r of list) {
        if (!insts.has(r.id)) { const i = SpindlePlugin.createInstance(makeHost(r.id), { kind: 'regionfx', docController: D, regionId: r.id }); insts.set(r.id, i);
          if (r.state) try { Object.assign(i.state, JSON.parse(r.state)); } catch (e) { console.error('bad saved state for ' + r.id); }
          delete r.state;
          i.bindRegion(r); mirror(r.id); }
        else {
          const o = old.get(r.id), geo = x => x && JSON.stringify([x.sourceId, x.startSec, x.durationSec, x.offsetSec, x.startBeat].map(v => typeof v === 'number' ? +v.toFixed(6) : v));
          insts.get(r.id).region = r;
          if (geo(o) !== geo(r)) emit({ type: 'region', regionId: r.id });   // moved, trimmed or re-sourced: re-render it and whatever links to it
        }
      }
      emit({ type: 'regions' });
      return insts.size;
    },
    getState(id) { const i = insts.get(id); return i ? JSON.stringify(i.getState()) : ''; },
    // the editor sends its whole state on every edit; only a change to the graph or render settings re-renders
    setState(id, json) {
      const i = insts.get(id); if (!i) return false; const s = JSON.parse(json);
      const renderPart = o => JSON.stringify([o.graph, o.melody && o.melody.notes]);
      const needs = renderPart(s) !== renderPart(i.state);
      Object.assign(i.state, s);
      if (needs) { i.invalidate('edit'); dc.changed(id, 'linked clip edited'); }
      mirror(id);
      SpindleNative.publish(id, { live: live(i).live, tail: i.state.tail, sourceMode: i.state.sourceMode });
      return needs;
    },
    async command(id, json) {
      const c = JSON.parse(json);
      if (id === '*') { if (c.cmd === 'renderAll') { SpindlePlugin.engine().wasm.monoOnly.clear(); insts.forEach(i => { i.renderer.cache.clear(); i.invalidate('CDP folder changed'); }); } return; }
      const i = insts.get(id); if (!i) return;
      try {
        if (c.cmd === 'render') { i.renderer.cache.clear(); i.invalidate('manual'); }
        if (c.cmd === 'extractMelody') await i.extractMelody(c.take || 'dry');
        if (c.cmd === 'clearMelody') { i.state.melody = null; dc.changed(id, 'melody cleared'); }
      } catch (e) { console.error(e && e.message || e); }
      mirror(id);
      SpindleNative.event(JSON.stringify({ type: 'state', regionId: id }));
    },
    /* everything the editor needs to draw one clip's Spindle */
    snapshot(id) {
      const i = insts.get(id); if (!i) return '';
      return JSON.stringify({
        regionId: id, state: i.state, status: i.status(), region: i.region, sr: i.sr, lengthBeats: i.region ? i.lengthBeats() : 4,
        tempo, ts, engine: SpindlePlugin.engine().name, families: SpindleNative.families(),
        sources: dc.sources(), noteSources: dc.noteSources(),
        notes: Object.fromEntries(dc.noteSources().map(n => [n.id, dc.notes(n.id, i.region ? i.region.startBeat : 0, 'timeline')])),
        notesFromStart: Object.fromEntries(dc.noteSources().map(n => [n.id, dc.notes(n.id, 0, 'start')])),
        dry: peaks(dc.dry(id)), render: peaks(i.render),
      });
    },
    ids: () => JSON.stringify([...insts.keys()]),
    // tests and debugging: evaluate JS in the core and return the result as a string
    evalJs(code) { try { const v = (0, eval)(code); return typeof v === 'string' ? v : JSON.stringify(v); } catch (e) { return 'error: ' + (e && e.message || e); } },
  };
})(globalThis);
