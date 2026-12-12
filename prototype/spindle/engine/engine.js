/* =====================================================================
 * Spindle — engine front end (THE CDP SLOT)
 *
 * Everything above this file talks only to:
 *     engine.run(job) -> Promise<{channels: Float32Array[], sr}>
 *     engine.has(key) / engine.backendFor(key) / engine.name
 * job = { key, program, mode, params, inputs: [{channels, sr}], seed }
 *
 * Backends:
 *   WasmBackend — the real CDP8 programs (spindle/cdp/*.js, built by tools/).
 *                 Runs the exact command lines from SpindleSpecs.commandLines
 *                 in a Web Worker, one fresh instance per command (CDP keeps
 *                 globals). Mono-only programs get split per channel, as
 *                 SoundThread does.
 *   JSBackend   — the stage-1 hand ports (cdp-js.js), used only for programs
 *                 the WASM build doesn't ship.
 * ===================================================================== */
(function (root) {
  const isNode = typeof process !== 'undefined' && process.versions && process.versions.node && typeof document === 'undefined';
  const BASE = (() => { try { const s = document.currentScript && document.currentScript.src; return s ? s.replace(/engine\/engine\.js(\?.*)?$/, '') : 'spindle/'; } catch (e) { return 'spindle/'; } })();

  /* ---------- the CDP runner: same code in the worker and in-thread ---------- */
  function cdpRunner() {
    const factories = {};
    const clean = log => log.split('\n').map(l => l.replace(/\d+ min\s+[\d.]+ sec/g, '').trim()).filter(l => l && !/^CDP Release/.test(l) && !/^INFO:/.test(l)).slice(-4).join(' · ');
    async function run(steps, files) {
      files = new Map(files); let log = '';
      for (const st of steps) {
        const F = factories[st.family]; if (!F) throw new Error('CDP family not loaded: ' + st.family);
        log = '';
        const M = await F({ print: s => { log += s + '\n'; }, printErr: s => { log += s + '\n'; } });
        for (const [n, d] of files) M.FS.writeFile(n, d);
        let code;
        try { code = M.callMain(st.argv.slice(1)); } catch (x) { code = x && x.status != null ? x.status : -999; if (code === -999) log += String((x && x.message) || x) + '\n'; }
        if (code !== 0) throw new Error((clean(log) || 'CDP exited with ' + code) + '  [' + st.argv.join(' ') + ']');
        for (const f of M.FS.readdir('.')) { if (f === '.' || f === '..') continue; try { const s = M.FS.stat(f); if (M.FS.isFile(s.mode)) files.set(f, M.FS.readFile(f)); } catch (e) {} }
      }
      return files;
    }
    return { factories, run, load(family, src) { factories[family] = (new Function('return (' + src + ')'))()(); } };
  }

  /* ---------------- WASM backend ---------------- */
  class WasmBackend {
    constructor() {
      this.name = 'CDP8'; this.loading = new Map(); this.sent = new Set(); this.monoOnly = new Set(); this.pending = new Map(); this.seq = 0;
      // inside the VST: the host injects SpindleNative, which runs the real CDP8 programs as native processes
      this.native = root.SpindleNative || null;
      if (this.native) { this.name = 'CDP8 (native)'; this.local = { run: async (steps, files) => new Map(await (this.native.runAsync || this.native.run)(steps.map(s => s.argv), [...files])) }; return; }
      if (!isNode && typeof Worker !== 'undefined') {
        try {
          const src = `const R=(${cdpRunner.toString()})();onmessage=async e=>{const m=e.data;
            if(m.type==='load'){try{R.load(m.family,m.src);postMessage({type:'loaded',family:m.family});}catch(err){postMessage({type:'loaded',family:m.family,error:String(err)});}return;}
            try{const files=await R.run(m.steps,m.files);const out=files.get(m.want)||files.get(m.want.replace('.wav','0.wav'));if(!out)throw new Error('CDP wrote no '+m.want);postMessage({id:m.id,out},[out.buffer]);}
            catch(err){postMessage({id:m.id,error:String(err.message||err)});}};`;
          this.worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
          this.worker.onmessage = e => {
            const d = e.data; if (d.type === 'loaded') { const w = this.loadWait && this.loadWait.get(d.family); if (w) { this.loadWait.delete(d.family); d.error ? w.reject(new Error(d.error)) : w.resolve(); } return; }
            const p = this.pending.get(d.id); if (!p) return; this.pending.delete(d.id); d.error ? p.reject(new Error(d.error)) : p.resolve(d.out);
          };
          this.loadWait = new Map();
        } catch (e) { this.worker = null; }
      }
      if (!this.worker) this.local = cdpRunner();
    }
    manifest() { return this.native ? this.native.families() : root.CDPWasmManifest || []; }
    available() { return this.manifest().length > 0; }
    has(key) { const s = root.SpindleSpecs.specs[key]; if (!s) return false; const fams = this.familiesFor(s); return fams.every(f => this.manifest().includes(f)); }
    familiesFor(spec) { const f = [spec.program.split(' ')[0]]; if (spec.domain === 'spectral') f.push('pvoc'); return f; }
    loadScript(family) {   // the family's source registers itself on CDPWasmSrc
      if (root.CDPWasmSrc && root.CDPWasmSrc[family]) return Promise.resolve();
      if (isNode) { require(require('path').join(root.SPINDLE_CDP_DIR || __dirname + '/../cdp', family + '.js')); return Promise.resolve(); }
      return new Promise((res, rej) => { const s = document.createElement('script'); s.src = BASE + 'cdp/' + family + '.js'; s.onload = res; s.onerror = () => rej(new Error('could not load cdp/' + family + '.js')); document.head.append(s); });
    }
    load(family) {
      if (this.native) return Promise.resolve();
      if (!this.loading.has(family)) this.loading.set(family, (async () => {
        await this.loadScript(family);
        const fn = root.CDPWasmSrc[family];
        if (this.worker) { await new Promise((resolve, reject) => { this.loadWait.set(family, { resolve, reject }); this.worker.postMessage({ type: 'load', family, src: fn.toString() }); }); }
        else this.local.factories[family] = fn();
      })());
      return this.loading.get(family);
    }
    // raw access: run command lines over named files, get one named file back (bytes)
    async cdp(lines, files, want) {
      const steps = lines.map(l => { const argv = l.split(/\s+/).filter(Boolean); return { family: argv[0], argv }; });
      await Promise.all([...new Set(steps.map(s => s.family))].map(f => this.load(f)));
      if (this.worker) { const id = ++this.seq; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.worker.postMessage({ type: 'run', id, steps, files, want }); }); }
      const m = await this.local.run(steps, files), out = m.get(want); if (!out) throw new Error('CDP wrote no ' + want); return out;
    }
    async exec(job) {
      const { lines, brks } = root.SpindleSpecs.commandLines(job);
      const steps = lines.map(l => { const argv = l.split(/\s+/).filter(Boolean); return { family: argv[0], argv }; });
      await Promise.all([...new Set(steps.map(s => s.family))].map(f => this.load(f)));
      const files = [];
      job.inputs.forEach((inp, i) => files.push([i ? 'in2.wav' : 'in.wav', wavEncode(inp)]));
      brks.forEach(b => files.push([b.file, new TextEncoder().encode(b.text)]));
      let out;
      if (this.worker) { const id = ++this.seq; out = await new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.worker.postMessage({ type: 'run', id, steps, files, want: 'out.wav' }); }); }
      else { const m = await this.local.run(steps, files); out = m.get('out.wav') || m.get('out0.wav'); if (!out) throw new Error('CDP wrote no out.wav'); }   // some programs number their outputs
      return wavDecode(out);
    }
    async run(job) {
      job = { ...job, inputs: conform(job) };
      const multi = job.inputs.some(i => i.channels.length > 1);
      if (multi && this.monoOnly.has(job.key)) return this.split(job);
      try { return await this.exec(job); }
      catch (e) {
        if (multi && /doesn.t work with this type of infile|mono/i.test(e.message)) { this.monoOnly.add(job.key); return this.split(job); }
        throw e;
      }
    }
    async split(job) {   // mono-only CDP programs: run each channel, then recombine
      const nch = Math.max(...job.inputs.map(i => i.channels.length)), outs = [];
      for (let c = 0; c < nch; c++) {
        const ins = job.inputs.map(i => ({ sr: i.sr, channels: [i.channels[Math.min(c, i.channels.length - 1)]] }));
        outs.push((await this.exec({ ...job, inputs: ins })).channels[0]);
      }
      const n = Math.max(...outs.map(o => o.length));
      return { sr: job.inputs[0].sr, channels: outs.map(o => { if (o.length === n) return o; const p = new Float32Array(n); p.set(o); return p; }) };
    }
  }

  /* inputs shaped the way a program insists on: channel count (spec.inChans) and, for two-input programs, B matched to A (spec.match) */
  function conform(job) {
    const spec = root.SpindleSpecs.specs[job.key] || {}, mode = job.mode ?? spec.mode;
    const want = typeof spec.inChans === 'object' ? spec.inChans[mode] : spec.inChans;
    const chans = (a, n) => { if (a.channels.length === n) return a;
      if (n === 1) { const L = a.channels[0].length, m = new Float32Array(L); for (const c of a.channels) for (let i = 0; i < L; i++) m[i] += c[i] / a.channels.length; return { sr: a.sr, channels: [m] }; }
      return { sr: a.sr, channels: Array.from({ length: n }, (_, k) => a.channels[Math.min(k, a.channels.length - 1)]) }; };
    let ins = job.inputs.map(a => want ? chans(a, want) : a);
    const cap = (a, sec) => sec && a.channels[0].length > sec * a.sr ? { sr: a.sr, channels: a.channels.map(c => c.slice(0, Math.round(sec * a.sr))) } : a;
    if (spec.padEnd) ins[0] = { sr: ins[0].sr, channels: ins[0].channels.map(c => { const o = new Float32Array(c.length + Math.round(spec.padEnd * ins[0].sr)); o.set(c); for (let i = c.length; i < o.length; i++) o[i] = (Math.random() - 0.5) * 1e-6; return o; }) };   // works round a CDP edge case at end-of-file
    if (spec.maxA) ins[0] = cap(ins[0], spec.maxA); if (spec.maxB && ins[1]) ins[1] = cap(ins[1], spec.maxB);
    if (spec.match && ins.length > 1) {
      ins[1] = chans(ins[1], ins[0].channels.length);
      if (spec.match === true && ins[1].channels[0].length > ins[0].channels[0].length) ins[1] = { sr: ins[1].sr, channels: ins[1].channels.map(c => c.slice(0, ins[0].channels[0].length)) };
    }
    return ins;
  }

  /* ---------------- stage-1 JS ports (fallback) ---------------- */
  class JSBackend {
    constructor() {
      this.name = 'JS ports'; this.mod = SpindleCDPJSModule(); this.pending = new Map(); this.seq = 0;
      if (!isNode && typeof Worker !== 'undefined') try {
        const src = `const CDP=(${SpindleCDPJSModule.toString()})();onmessage=e=>{const {id,job}=e.data;try{const r=CDP.run(job);postMessage({id,r},r.channels.map(c=>c.buffer));}catch(err){postMessage({id,error:String(err.message||err)});}};`;
        this.worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
        this.worker.onmessage = e => { const p = this.pending.get(e.data.id); if (!p) return; this.pending.delete(e.data.id); e.data.error ? p.reject(new Error(e.data.error)) : p.resolve(e.data.r); };
      } catch (e) { this.worker = null; }
    }
    has(key) { return this.mod.ported.includes(key); }
    run(job) {
      const j = { ...job, program: job.key || job.program };   // the ports are keyed by spec key
      if (!this.worker) return Promise.resolve().then(() => this.mod.run(j));
      const id = ++this.seq; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.worker.postMessage({ id, job: j }); });
    }
  }

  /* ---------------- WAV codec (float32 out, PCM/float/extensible in) ---------------- */
  function wavEncode({ channels, sr }) {
    if (root.SpindleNative && root.SpindleNative.wavEncode) return root.SpindleNative.wavEncode({ channels, sr });   // the VST does this in C++
    const n = channels[0].length, c = channels.length, buf = new ArrayBuffer(44 + n * c * 4), v = new DataView(buf);
    const w = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + n * c * 4, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true);
    v.setUint16(20, 3, true); v.setUint16(22, c, true); v.setUint32(24, sr, true); v.setUint32(28, sr * c * 4, true);
    v.setUint16(32, c * 4, true); v.setUint16(34, 32, true); w(36, 'data'); v.setUint32(40, n * c * 4, true);
    for (let i = 0, o = 44; i < n; i++) for (let k = 0; k < c; k++, o += 4) v.setFloat32(o, channels[k][i], true);
    return new Uint8Array(buf);
  }
  function wavDecode(bytes) {
    if (root.SpindleNative && root.SpindleNative.wavDecode) return root.SpindleNative.wavDecode(bytes);   // (also zeroes garbage samples)
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let o = 12, fmt = null;
    while (o + 8 <= v.byteLength) {
      const id = String.fromCharCode(...bytes.subarray(o, o + 4)); let sz = v.getUint32(o + 4, true);
      if (id === 'fmt ') { fmt = { tag: v.getUint16(o + 8, true), ch: v.getUint16(o + 10, true), sr: v.getUint32(o + 12, true), bits: v.getUint16(o + 22, true) };
        if (fmt.tag === 0xFFFE && sz >= 40) fmt.tag = v.getUint16(o + 8 + 24, true); }   // WAVE_FORMAT_EXTENSIBLE: real format is in the subformat GUID
      if (id === 'data') {
        if (sz > v.byteLength - o - 8 || sz === 0xFFFFFFFF) sz = v.byteLength - o - 8;
        const bps = fmt.bits / 8, n = Math.floor(sz / (bps * fmt.ch)), chs = Array.from({ length: fmt.ch }, () => new Float32Array(n));
        for (let i = 0, p = o + 8; i < n; i++) for (let k = 0; k < fmt.ch; k++, p += bps)
          chs[k][i] = fmt.tag === 3 ? (bps === 8 ? v.getFloat64(p, true) : v.getFloat32(p, true)) : bps === 2 ? v.getInt16(p, true) / 32768
            : bps === 3 ? ((v.getUint8(p) | v.getUint8(p + 1) << 8 | v.getInt8(p + 2) << 16) / 8388608) : bps === 1 ? (v.getUint8(p) - 128) / 128 : v.getInt32(p, true) / 2147483648;
        return { sr: fmt.sr, channels: chs };
      }
      o += 8 + sz + (sz & 1);
    }
    throw new Error('no data chunk in WAV');
  }

  // CDP's messages, with a plain-language hint where the fix is about the input rather than the settings
  function friendly(m) {
    if (/No valid pitch found/i.test(m)) return 'needs a pitched sound: CDP found no pitch in this input (try a voice, synth or pad) · ' + m;
    if (/Gate amplitude not exceeded|None of signal is above/i.test(m)) return 'the input never gets that loud: lower the gate or level · ' + m;
    if (/Cannot shrink/i.test(m)) return 'that spot is already very high-pitched: move the target to a lower, tonal part, or use modes 3/4 · ' + m;
    if (/No grains found/i.test(m)) return 'needs a grainy sound: separate attacks with gaps between them (drums, plucks, speech). Try lowering “gate” · ' + m;
    if (/shorter .* than 2 splices/i.test(m)) return 'segments too short: try the beat grid for heads/tails, or a longer clip · ' + m;
    return m;
  }
  /* ---------------- engine: real CDP first, JS ports only where needed ---------------- */
  function create({ prefer = 'wasm' } = {}) {
    const js = new JSBackend(), wasm = new WasmBackend();
    const useWasm = key => prefer === 'wasm' && wasm.has(key);
    return {
      get name() { return wasm.available() && prefer === 'wasm' ? `CDP8 · ${wasm.manifest().length} families` : 'JS ports'; },
      has: key => wasm.has(key) || js.has(key),
      backendFor: key => useWasm(key) ? 'CDP8 (WebAssembly)' : js.has(key) ? 'JS port (no CDP8 build shipped)' : 'unavailable',
      run(job) {
        const key = job.key || job.program, j = { ...job, key };
        const clean = r => { if (root.SpindleNative) return r; for (const c of r.channels) for (let i = 0; i < c.length; i++) if (!(Math.abs(c[i]) < 64)) c[i] = 0; return r; };   // some CDP modes emit NaN or garbage (e.g. 1e34) samples
        if (useWasm(key)) return wasm.run(j).then(clean).catch(e => { throw new Error(friendly(e.message)); });
        if (js.has(key)) return js.run(j).then(clean);
        return Promise.reject(new Error(`${key}: needs the CDP8 WASM build (spindle/cdp/${(root.SpindleSpecs.specs[key] || { program: key }).program.split(' ')[0]}.js)`));
      },
      wasm, js,
      cdp: (lines, files, want) => wasm.cdp(lines, files, want),
      // CDP's own pitch tracker (repitch getpitch, text out) over a mono mix: [[sec, hz]], hz < 0 = no pitch / silence
      async extractPitch(audio, { lo = 40, hi = 2000 } = {}) {
        if (!wasm.manifest().includes('repitch')) throw new Error('melody extraction needs cdp/repitch.js');
        const n = audio.channels[0].length, m = new Float32Array(n); for (const c of audio.channels) for (let i = 0; i < n; i++) m[i] += c[i] / audio.channels.length;
        const bytes = await wasm.cdp(['pvoc anal 1 in.wav in.ana', `repitch getpitch 2 in.ana tone.ana pitch.brk -l${lo} -h${hi}`], [['in.wav', wavEncode({ channels: [m], sr: audio.sr })]], 'pitch.brk')
          .catch(e => { throw new Error(friendly(e.message)); });
        return new TextDecoder().decode(bytes).split('\n').map(l => l.trim().split(/\s+/).map(Number)).filter(r => r.length >= 2 && isFinite(r[0]) && isFinite(r[1]));
      },
    };
  }
  root.SpindleEngine = { create, wavEncode, wavDecode };
})(typeof window !== 'undefined' ? window : globalThis);
