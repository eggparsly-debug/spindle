/* =====================================================================
 * Spindle — JS backend for CDP processes (stage 1 stand-in)
 *
 * Each function here is a port of a CDP8 program, written by reading the
 * CDP8 source (github.com/ComposersDesktop/CDP8, LGPL-2.1). The file and
 * function cited above each port is where the original lives.
 *
 * CONTRACT (identical to what the stage-2 WASM backend must honour):
 *   CDP.run(job) -> { channels: Float32Array[], sr }
 *   job = { program, mode, inputs: [{channels, sr}], params: {name: number | [[t,v],...]}, seed }
 *   - Breakpoint params are [[timeSeconds, value], ...] exactly like CDP .brk files.
 *   - Times are seconds in the INPUT file of that process (CDP semantics).
 *
 * This whole file is one function so it can be turned into a Blob worker
 * (works from file:// on an offline PC) and also loaded in Node for tests.
 * ===================================================================== */
function SpindleCDPJSModule() {
  'use strict';

  /* ---------- shared helpers (CDP: cdp2k/tklib*.c brktable reading) ---------- */
  function val(p, t) {                       // read_value_from_brktable equivalent
    if (typeof p === 'number') return p;
    if (!Array.isArray(p) || !p.length) return 0;
    if (t <= p[0][0]) return p[0][1];
    for (let i = 1; i < p.length; i++) {
      if (t <= p[i][0]) {
        const [t0, v0] = p[i - 1], [t1, v1] = p[i];
        return t1 === t0 ? v1 : v0 + (v1 - v0) * (t - t0) / (t1 - t0);
      }
    }
    return p[p.length - 1][1];
  }
  function rng(seed) {                       // deterministic stand-in for drand48()
    let a = (seed >>> 0) || 0x9e3779b9;
    return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  }
  const perChannel = (input, fn) => ({ sr: input.sr, channels: input.channels.map((c, i) => fn(c, i)) });
  function padEqual(chs) {
    const n = Math.max(...chs.map(c => c.length));
    return chs.map(c => { if (c.length === n) return c; const o = new Float32Array(n); o.set(c); return o; });
  }
  function normaliseIfClipping(chs) {        // granula write_samps_granula / renormalise behaviour
    let pk = 0; for (const c of chs) for (let i = 0; i < c.length; i++) { const a = Math.abs(c[i]); if (a > pk) pk = a; }
    if (pk > 1) { const g = 1 / pk; for (const c of chs) for (let i = 0; i < c.length; i++) c[i] *= g; }
    return chs;
  }

  /* ================= WAVESET ("wavecycle") segmentation =================
   * CDP: distort/distortion.c (initial phase) + distort/distrpt.c (cycle walk)
   * A cycle starting with phase +1 = run of >=0 then run of <=0.          */
  function wavesetBounds(x) {
    let i = 0; while (i < x.length && x[i] === 0) i++;
    if (i >= x.length) return { lead: x.length, bounds: [] };
    const phase = x[i] > 0 ? 1 : -1, bounds = [i];
    while (i < x.length) {
      if (phase === 1) { while (i < x.length && x[i] >= 0) i++; while (i < x.length && x[i] <= 0) i++; }
      else { while (i < x.length && x[i] <= 0) i++; while (i < x.length && x[i] >= 0) i++; }
      bounds.push(i);
    }
    return { lead: bounds[0], bounds };
  }

  /* distort repeat / repeat2 — distort/distrpt.c distort_rpt(), do_repeat() */
  function distortRepeat(x, sr, P, noStretch) {
    const { lead, bounds } = wavesetBounds(x);
    const out = []; let total = 0;
    const push = (a, s, e) => { const seg = a.subarray(s, e); out.push(seg); total += seg.length; };
    push(x, 0, lead);
    let c = 0; const skip = Math.max(0, Math.round(val(P.skipcycles ?? 0, 0)));
    for (let k = 0; k < skip && c < bounds.length - 1; k++, c++) push(x, bounds[c], bounds[c + 1]);
    while (c < bounds.length - 1) {
      const t = bounds[c] / sr;
      const mult = Math.max(1, Math.round(val(P.multiplier, t)));
      const cnt = Math.max(1, Math.round(val(P.cyclecnt ?? 1, t)));
      const end = Math.min(bounds.length - 1, c + cnt);
      for (let r = 0; r < mult; r++) push(x, bounds[c], bounds[end]);
      c = end;
      if (noStretch) c = Math.min(bounds.length - 1, c + (mult - 1) * cnt);   // DISTORT_RPT2 jump_cyclecnt
    }
    const o = new Float32Array(total); let p = 0; for (const s of out) { o.set(s, p); p += s.length; }
    return o;
  }

  /* distort reverse — distort/distortr.c distort_rev(), reverse_cycles() */
  function distortReverse(x, sr, P) {
    const o = Float32Array.from(x); const { bounds } = wavesetBounds(x);
    let c = 0;
    while (c < bounds.length - 1) {
      const cnt = Math.max(1, Math.round(val(P.cyclecnt, bounds[c] / sr)));
      const end = Math.min(bounds.length - 1, c + cnt);
      let s = bounds[c], e = bounds[end] - 1;
      while (s < e) { const d = o[s]; o[s++] = o[e]; o[e--] = d; }
      c = end;
    }
    return o;
  }

  /* ================= modify brassage, mode 6 (BRASSAGE) =================
   * CDP: modify/granula1.c granulate(), set_outstep(), set_instep(),
   *      set_range(), do_scatter(), make_grain(), do_bsplice/do_esplice(),
   *      write_grain(), write_stereo_grain(), dehole()                       */
  const NONLIN = 0.5, DEVIATE = 0.25;
  const dehole = pos => { let c = 1 - Math.abs(pos * 2 - 1); c = Math.pow(c, NONLIN); return c * DEVIATE + (1 - DEVIATE); };
  function brassage(input, P, seed) {
    const sr = input.sr;
    const useSpace = P.space !== undefined && P.space !== null && P.space !== -1;
    // CDP: space flag on stereo input mixes it to mono before acting
    let srcs = input.channels;
    if (useSpace && srcs.length > 1) {
      const m = new Float32Array(srcs[0].length);
      for (const c of srcs) for (let i = 0; i < m.length; i++) m[i] += c[i] / srcs.length;
      srcs = [m];
    }
    const inLen = srcs[0].length, ms = sr / 1000;
    const outLenMax = Math.round(val(P.outlength ?? 0, 0) * sr);
    const outs = useSpace ? [new Float32Array(inLen * 8 + sr), new Float32Array(inLen * 8 + sr)]
                          : srcs.map(() => new Float32Array(inLen * 8 + sr));
    const R = rng(seed);
    let absIn = 0, absOut = 0, maxWrite = 0;
    const grain = new Float32Array(Math.ceil(2000 * ms) + 4);
    for (let guard = 0; guard < 2e6; guard++) {
      const t = absIn / sr;                                           // brktables read at INPUT time
      const gsize = Math.max(4, Math.round(val(P.grainsize, t) * ms));
      if (absIn + gsize >= inLen) break;
      const ostep = Math.max(1, Math.round(gsize / Math.max(1e-4, val(P.density, t))));
      if (outLenMax > 0 && absOut >= outLenMax) break;
      let FF = absOut;
      const jitter = val(P.jitter ?? 0.5, t);
      if (jitter > 0) FF += Math.round(ostep * (jitter * R()));        // do_scatter
      const istep = Math.round(val(P.velocity, t) * ostep);
      if (istep === 0 && outLenMax === 0) throw new Error('brassage: velocity is 0 somewhere, so set outlength');
      let rs = absIn;
      const rangeS = Math.round(val(P.range ?? 0, t) * ms);
      if (rangeS > 0) rs -= Math.round(Math.min(rangeS, absIn) * R()); // set_range
      const transpos = Math.pow(2, val(P.pitchshift ?? 0, t) / 12);
      if (Math.floor(gsize * transpos) + 1 + rs >= inLen) break;       // make_grain end test
      const amp = val(P.amp ?? 1, t);
      let bspl = Math.min(gsize, Math.round(val(P.bsplice ?? 5, t) * ms));
      let espl = Math.min(gsize, Math.round(val(P.esplice ?? 5, t) * ms));
      const pos = useSpace ? Math.min(1, Math.max(0, val(P.space, t))) : 0;
      const adj = dehole(pos), lg = (1 - pos) * adj, rg = pos * adj;
      for (let ch = 0; ch < srcs.length; ch++) {
        const s = srcs[ch];
        let f = rs;
        for (let n = 0; n < gsize; n++) {                              // interp_gval
          const i = f | 0, fr = f - i;
          grain[n] = (s[i] + (s[i + 1] - s[i]) * fr) * amp;
          f += transpos;
        }
        // do_bsplice (linear): first sample 0, ramp up over k samples
        for (let n = 0; n < bspl; n++) grain[n] *= n / bspl;
        // do_esplice (linear): ramp down to 0 over last k samples
        for (let n = 0; n < espl; n++) grain[gsize - 1 - n] *= n / espl;
        if (FF + gsize >= outs[0].length) break;
        if (useSpace) { const L = outs[0], Rr = outs[1]; for (let n = 0; n < gsize; n++) { L[FF + n] += grain[n] * lg; Rr[FF + n] += grain[n] * rg; } }
        else { const o = outs[ch]; for (let n = 0; n < gsize; n++) o[FF + n] += grain[n]; }
      }
      maxWrite = Math.max(maxWrite, FF + gsize);
      absIn += istep; absOut += ostep;
      if (absOut >= outs[0].length - gsize) break;
    }
    return { sr, channels: normaliseIfClipping(outs.map(o => o.slice(0, Math.max(1, maxWrite)))) };
  }

  /* modify speed mode 2 (semitone transposition, changes duration) — modify/strans.c */
  function modifySpeed(x, sr, P) {
    const out = new Float32Array(Math.ceil(x.length * 4) + 8);
    let f = 0, n = 0;
    while (f < x.length - 1 && n < out.length) {
      const i = f | 0, fr = f - i;
      out[n++] = x[i] + (x[i + 1] - x[i]) * fr;
      f += Math.pow(2, val(P.transpos, f / sr) / 12);
    }
    return out.slice(0, n);
  }

  /* ========================= PHASE VOCODER =========================
   * CDP: pv/pvoc.c (Dolson phase vocoder). Defaults from pvoc anal usage:
   * points N=1024, overlap 3 -> window M=N, decimation D=M/8.
   * Each analysis window holds N/2+1 channels of (amplitude, frequency Hz).*/
  function fft(re, im, inv) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = 2 * Math.PI / len * (inv ? 1 : -1), wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let j = 0; j < len / 2; j++) {
          const a = i + j, b = a + len / 2;
          const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
          const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
        }
      }
    }
  }
  const hamming = M => { const w = new Float64Array(M); for (let i = 0; i < M; i++) w[i] = 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (M - 1)); return w; };

  function pvAnal(x, sr, N = 1024) {
    const M = N, D = M / 8, C = N / 2 + 1, win = hamming(M);
    const frames = [], lastPh = new Float64Array(C), re = new Float64Array(N), im = new Float64Array(N);
    const nF = Math.ceil((x.length + M) / D);
    for (let f = 0; f < nF; f++) {
      const start = f * D - M / 2;
      for (let i = 0; i < N; i++) { const k = start + i; re[i] = (k >= 0 && k < x.length ? x[k] : 0) * win[i]; im[i] = 0; }
      fft(re, im, false);
      const fr = new Float32Array(C * 2);
      for (let c = 0; c < C; c++) {
        const a = Math.hypot(re[c], im[c]), ph = Math.atan2(im[c], re[c]);
        let d = ph - lastPh[c] - 2 * Math.PI * c * D / N; lastPh[c] = ph;
        d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
        fr[c * 2] = a; fr[c * 2 + 1] = (c + d * N / (2 * Math.PI * D)) * sr / N;
      }
      frames.push(fr);
    }
    return { N, D, M, C, sr, len: x.length, frames };
  }
  function pvSynth(an, outLen) {
    const { N, D, M, C, sr, frames } = an, win = hamming(M);
    let wsum = 0; for (let i = 0; i < M; i += D) wsum += win[i] * win[i];
    // average energy of overlapped windows per sample
    let ws = 0; for (let i = 0; i < M; i++) ws += win[i] * win[i]; const norm = 1 / (ws / D);
    const L = outLen ?? (frames.length * D);
    const y = new Float64Array(L + M), ph = new Float64Array(C), re = new Float64Array(N), im = new Float64Array(N);
    for (let f = 0; f < frames.length; f++) {
      const fr = frames[f];
      for (let c = 0; c < C; c++) {
        ph[c] += 2 * Math.PI * fr[c * 2 + 1] * D / sr;
        re[c] = fr[c * 2] * Math.cos(ph[c]); im[c] = fr[c * 2] * Math.sin(ph[c]);
        if (c > 0 && c < N / 2) { re[N - c] = re[c]; im[N - c] = -im[c]; }
      }
      fft(re, im, true);
      const start = f * D - M / 2;
      for (let i = 0; i < M; i++) { const k = start + i; if (k >= 0 && k < y.length) y[k] += re[i] / N * win[i] * norm; }
    }
    return Float32Array.from(y.subarray(0, L));
  }
  const spectral = (input, fn, N) => perChannel(input, x => { const a = pvAnal(x, input.sr, N); const b = fn(a); return pvSynth(b, b.outLen); });

  /* blur blur — blur/ap_blur.c spec_blur_and_bltr(), do_the_bltr():
   * keep every Nth window, linearly interpolate amp & freq between them.   */
  function blurBlur(an, P) {
    const F = an.frames, out = F.map(f => Float32Array.from(f)), ft = an.D / an.sr;
    let w = 0;
    while (w < F.length - 1) {
      let b = Math.max(1, Math.round(val(P.blurring, w * ft)));
      if (w + b >= F.length) b = F.length - w - 1;
      const A = F[w], B = F[w + b];
      for (let j = 0; j < b; j++) { const o = out[w + j], r = j / b; for (let v = 0; v < o.length; v++) o[v] = A[v] + (B[v] - A[v]) * r; }
      w += b;
    }
    return { ...an, frames: out, outLen: an.len };
  }

  /* stretch time 1 — stretch/stretch.c do_timestretching():
   * output windows read input at fractional positions, interpolating amp & freq. */
  function stretchTime(an, P) {
    const F = an.frames, ft = an.D / an.sr, out = [];
    let here = 0;
    while (here < F.length - 1) {
      const w = here | 0, fr = here - w, A = F[w], B = F[Math.min(F.length - 1, w + 1)], o = new Float32Array(A.length);
      for (let v = 0; v < o.length; v++) o[v] = A[v] + (B[v] - A[v]) * fr;
      out.push(o);
      here += 1 / Math.max(1e-3, val(P.timestretch, here * ft));
    }
    return { ...an, frames: out, outLen: out.length * an.D };
  }

  /* morph morph — morph/morph.c do_specmorph(), warped_cosin(), time_warp() */
  function morphMorph(a, b, P, mode) {
    const ft = a.D / a.sr, n = Math.max(a.frames.length, b.frames.length);
    const stag = Math.round((P.stagger ?? 0) / ft);
    const W = s => Math.round(s / ft);
    const as = W(P.as), ae = Math.max(as + 1, W(P.ae)), fs = W(P.fs), fe = Math.max(fs + 1, W(P.fe));
    const cos = r => (1 - Math.cos(Math.PI * r)) / 2;               // MPH cosin table
    const warp = (r, e) => { const tw = q => Math.pow(Math.min(q * 2, 1), e) / 2;
      if (r < .5) r = tw(r); else if (r > .5) r = 1 - tw(1 - r); return cos(r); };
    const ratio = (w, s, e, ex) => { const r = (w - s) / (e - s); return mode === 2 ? warp(r, ex) : Math.pow(r, ex); };
    const silent = new Float32Array(a.frames[0].length);
    const out = [];
    for (let w = 0; w < n + stag; w++) {
      const A = a.frames[w] || silent, B = b.frames[w - stag] || silent, o = Float32Array.from(A);
      if (w > as) { const r = w < ae ? ratio(w, as, ae, P.expa ?? 1) : 1; for (let v = 0; v < o.length; v += 2) o[v] = A[v] + (B[v] - A[v]) * r; }
      if (w > fs) { const r = w < fe ? ratio(w, fs, fe, P.expf ?? 1) : 1; for (let v = 1; v < o.length; v += 2) o[v] = A[v] + (B[v] - A[v]) * r; }
      if (!a.frames[w]) for (let v = 1; v < o.length; v += 2) o[v] = B[v];
      out.push(o);
    }
    return { ...a, frames: out, outLen: out.length * a.D };
  }

  /* synth wave — synth/ap_synthesis.c modes 1 sine 2 square 3 saw 4 ramp */
  function synthWave(mode, sr, dur, P) {
    const n = Math.max(1, Math.round(dur * sr)), o = new Float32Array(n); let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr, a = val(P.amp ?? 0.5, t);
      let s; if (mode === 1) s = Math.sin(2 * Math.PI * ph); else if (mode === 2) s = ph < .5 ? 1 : -1;
      else if (mode === 3) s = 1 - 2 * ph; else s = 2 * ph - 1;
      o[i] = s * a; ph += val(P.freq, t) / sr; ph -= Math.floor(ph);
    }
    return o;
  }

  /* ============================ DISPATCH ============================ */
  function mono(input) { return input.channels.length === 1 ? input : input; }
  function run(job) {
    const { program, mode, inputs, params: P = {}, seed = 1 } = job;
    const I = inputs[0], key = program + ' ' + (mode ?? '');
    switch (program) {
      case 'distort repeat':  return { sr: I.sr, channels: padEqual(I.channels.map(c => distortRepeat(c, I.sr, P, false))) };
      case 'distort repeat2': return { sr: I.sr, channels: padEqual(I.channels.map(c => distortRepeat(c, I.sr, P, true))) };
      case 'distort reverse': return perChannel(I, c => distortReverse(c, I.sr, P));
      case 'modify brassage': return brassage(I, P, seed);
      case 'modify speed':    return { sr: I.sr, channels: padEqual(I.channels.map(c => modifySpeed(c, I.sr, P))) };
      case 'modify radical':  return perChannel(I, c => Float32Array.from(c).reverse());
      case 'modify loudness': return perChannel(I, c => { const o = new Float32Array(c.length); for (let i = 0; i < c.length; i++) o[i] = c[i] * val(P.gain, i / I.sr); return o; });
      case 'blur blur':       return spectral(I, a => blurBlur(a, P));
      case 'stretch time':    return spectral(I, a => stretchTime(a, P));
      case 'morph morph': {
        const B = inputs[1]; if (!B) throw new Error('morph needs 2 inputs');
        const nch = Math.max(I.channels.length, B.channels.length), ch = [];
        for (let c = 0; c < nch; c++) {
          const a = pvAnal(I.channels[Math.min(c, I.channels.length - 1)], I.sr), b = pvAnal(B.channels[Math.min(c, B.channels.length - 1)], B.sr);
          const m = morphMorph(a, b, P, mode); ch.push(pvSynth(m, m.outLen));
        }
        return { sr: I.sr, channels: ch };
      }
      case 'submix balance': {
        const B = inputs[1]; if (!B) throw new Error('balance needs 2 inputs');
        const n = Math.max(I.channels[0].length, B.channels[0].length), nch = Math.max(I.channels.length, B.channels.length), ch = [];
        for (let c = 0; c < nch; c++) {
          const a = I.channels[Math.min(c, I.channels.length - 1)], b = B.channels[Math.min(c, B.channels.length - 1)], o = new Float32Array(n);
          for (let i = 0; i < n; i++) { const k = val(P.balance ?? 0.5, i / I.sr); o[i] = (a[i] || 0) * k + (b[i] || 0) * (1 - k); }
          ch.push(o);
        }
        return { sr: I.sr, channels: ch };
      }
      case 'synth wave': { const sr = job.sr || 48000; return { sr, channels: [synthWave(mode, sr, P.dur, P)] }; }
      default: throw new Error('JS backend has no port of "' + key.trim() + '" yet');
    }
  }
  const ported = ['distort repeat', 'distort repeat2', 'distort reverse', 'modify brassage', 'modify speed', 'modify radical',
    'modify loudness', 'blur blur', 'stretch time', 'morph morph', 'submix balance', 'synth wave'];
  return { run, ported, val, pvAnal, pvSynth };
}
if (typeof module !== 'undefined') module.exports = SpindleCDPJSModule;
